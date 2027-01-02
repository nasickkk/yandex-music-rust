//! Artwork requests use a separate, unauthenticated pool. Never share the radio
//! mutex or the account's headers with the image CDN.
use super::{client, library_request, stored};
use reqwest::{Client, Url};
use std::{sync::OnceLock, time::Duration};
use tokio::sync::Semaphore;

static CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
static SLOTS: Semaphore = Semaphore::const_new(4);
const LIMIT: usize = 1024 * 1024;

pub(super) fn safe_cover(uri: &str) -> Option<String> {
    let value = uri.trim();
    if value.len() > 2048 || value.contains('\\') {
        return None;
    }
    let path = value
        .strip_prefix("http://")
        .or_else(|| value.strip_prefix("//"))
        .unwrap_or(value);
    let path = path.replace("%25%25", "%%");
    let raw = ya_music::cover_url(&path, ya_music::CoverSize::Large)?;
    let url = Url::parse(&raw).ok()?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(
            url.host_str(),
            Some(
                "avatars.yandex.net"
                    | "avatars.mds.yandex.net"
                    | "avatars.mds.yandex.ru"
                    | "avatars.yandex.ru"
            )
        )
        || !url.path().starts_with("/get-music-")
        || url.fragment().is_some()
    {
        return None;
    }
    Some(url.to_string())
}

async fn download(address: &str) -> Option<String> {
    let mut url = safe_cover(address)?;
    let http = CLIENT
        .get_or_init(|| {
            Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(4)
                .build()
                .map_err(|_| "CDN client".to_owned())
        })
        .as_ref()
        .ok()?;
    for _ in 0..3 {
        let mut response = http.get(&url).send().await.ok()?;
        if response.status().is_redirection() {
            let next = response
                .url()
                .join(response.headers().get("location")?.to_str().ok()?)
                .ok()?;
            if next.scheme() != "https" {
                return None;
            }
            url = safe_cover(next.as_str())?;
            continue;
        }
        if response.status() != reqwest::StatusCode::OK
            || response.content_length().is_some_and(|n| n > LIMIT as u64)
        {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(part) = response.chunk().await.ok()? {
            if part.len() > LIMIT - bytes.len() {
                return None;
            }
            bytes.extend_from_slice(&part);
        }
        return tauri::async_runtime::spawn_blocking(move || crate::appearance::cdn_image(&bytes))
            .await
            .ok()?
            .ok();
    }
    None
}

#[tauri::command]
pub async fn yandex_cover(
    track_id: Option<String>,
    hint: Option<String>,
) -> Result<Option<String>, String> {
    let _slot = SLOTS
        .acquire()
        .await
        .map_err(|_| "Сервис обложек остановлен")?;
    let hint = hint.as_deref().and_then(safe_cover);
    if let Some(ref url) = hint {
        if let Some(data) = download(url).await {
            return Ok(Some(data));
        }
    }
    let Some(id) = track_id else { return Ok(None) };
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_digit() || b == b':') {
        return Err("Некорректный ID трека".into());
    }
    let Some(token) = stored().await? else {
        return Ok(None);
    };
    let c = client(&token)?;
    let track = library_request(c.track(&id)).await?;
    if let Some(uri) = track.cover_uri.as_deref().and_then(safe_cover) {
        if Some(&uri) != hint.as_ref() {
            if let Some(data) = download(&uri).await {
                return Ok(Some(data));
            }
        }
    }
    if let Some(album) = track.album_id {
        let albums = library_request(c.albums(&[album])).await?;
        if let Some(uri) = albums.first().and_then(|a| a.cover_uri.as_deref()) {
            return Ok(download(uri).await);
        }
    }
    Ok(None)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_before_and_after_resolution() {
        let expected = "https://avatars.yandex.net/get-music-content/a/b/400x400";
        for prefix in ["", "//", "https://", "http://"] {
            for template in ["%%", "%25%25"] {
                let input = format!("{prefix}avatars.yandex.net/get-music-content/a/b/{template}");
                assert_eq!(safe_cover(&input).as_deref(), Some(expected));
            }
        }
        for uri in [
            "https://user@avatars.yandex.net/get-music-content/%%",
            "//avatars.yandex.net:444/get-music-foo/a",
            "https://avatars.yandex.net/other/path",
            "https://avatars.yandex.net.evil.example/get-music-content/1",
        ] {
            assert!(safe_cover(uri).is_none());
        }
    }
}
