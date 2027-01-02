//! Artwork requests use a separate, unauthenticated pool. Never share the radio
//! mutex or the account's headers with the image CDN.
use super::{
    client,
    diagnostics::{mark, status},
    stored,
};
use reqwest::{Client, Url};
use std::{sync::OnceLock, time::Duration};
use tokio::sync::Semaphore;

static CLIENT: OnceLock<Client> = OnceLock::new();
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
    if CLIENT.get().is_none() {
        let Ok(http) = Client::builder()
            .https_only(true)
            .tls_built_in_native_certs(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(9))
            .pool_max_idle_per_host(4)
            .build()
        else {
            mark("cdn.client_error");
            return None;
        };
        let _ = CLIENT.set(http);
    }
    let http = CLIENT.get()?;
    for _ in 0..3 {
        let mut response = http
            .get(&url)
            .header("Accept", "image/jpeg,image/png,image/webp")
            .send()
            .await
            .map_err(|e| {
                // Classify locally. Never send or persist the error (contains URL).
                let reason = format!("{e:?}").to_ascii_lowercase();
                mark(if e.is_timeout() {
                    "cdn.timeout"
                } else if reason.contains("certificate") || reason.contains("tls") {
                    "cdn.tls"
                } else if reason.contains("dns") {
                    "cdn.dns"
                } else if e.is_connect() {
                    "cdn.connect"
                } else {
                    "cdn.transport"
                });
            })
            .ok()?;
        status("cdn.http", response.status().as_u16());
        if response.status().is_redirection() {
            let next = response
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| response.url().join(v).ok())
                .filter(|u| u.scheme() == "https")
                .and_then(|u| safe_cover(u.as_str()));
            let Some(next) = next else {
                mark("cdn.redirect_rejected");
                return None;
            };
            url = next;
            continue;
        }
        if response.status() != reqwest::StatusCode::OK {
            return None;
        }
        if response.content_length().is_some_and(|n| n > LIMIT as u64) {
            mark("cdn.too_large");
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(part) = response.chunk().await.map_err(|_| mark("cdn.read")).ok()? {
            if part.len() > LIMIT - bytes.len() {
                mark("cdn.too_large");
                return None;
            }
            bytes.extend_from_slice(&part);
        }
        mark(match image::guess_format(&bytes) {
            Ok(image::ImageFormat::Jpeg) => "cdn.jpeg",
            Ok(image::ImageFormat::Png) => "cdn.png",
            Ok(image::ImageFormat::WebP) => "cdn.webp",
            _ => "cdn.unknown",
        });
        return match tauri::async_runtime::spawn_blocking(move || {
            crate::appearance::cdn_image(&bytes)
        })
        .await
        {
            Ok(Ok(data)) => {
                mark("native.jpeg_ready");
                Some(data)
            }
            Ok(Err(_)) => {
                mark("native.decode_error");
                None
            }
            Err(_) => {
                mark("native.worker_error");
                None
            }
        };
    }
    mark("cdn.redirect_limit");
    None
}

async fn metadata<T>(
    request: impl std::future::Future<Output = Result<T, ya_music::Error>>,
) -> Option<T> {
    match tokio::time::timeout(Duration::from_secs(12), request).await {
        Ok(Ok(v)) => Some(v),
        Ok(Err(ya_music::Error::Status(s))) => {
            status("api.http", s.as_u16());
            None
        }
        Ok(Err(ya_music::Error::InvalidCredentials | ya_music::Error::SessionExpired)) => {
            mark("api.auth");
            None
        }
        Ok(Err(ya_music::Error::Network(_))) => {
            mark("api.network");
            None
        }
        Ok(Err(_)) => {
            mark("api.error");
            None
        }
        Err(_) => {
            mark("api.timeout");
            None
        }
    }
}
#[tauri::command]
pub async fn yandex_cover(
    track_id: Option<String>,
    album_id: Option<String>,
    hint: Option<String>,
) -> Result<Option<String>, String> {
    mark("ipc.request");
    let _slot = SLOTS
        .acquire()
        .await
        .map_err(|_| "Сервис обложек остановлен")?;
    let hint = hint.as_deref().and_then(safe_cover);
    if let Some(ref url) = hint {
        mark("ipc.hint");
        if let Some(data) = download(url).await {
            return Ok(Some(data));
        }
    }
    let Some(id) = track_id else {
        mark("ipc.no_track");
        return Ok(None);
    };
    let key = super::stations::track_key(&id).map_err(|e| {
        mark("ipc.bad_id");
        e
    })?;
    let known = album_id
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|id| *id != 0);
    let Some(token) = stored().await.map_err(|e| {
        mark("api.vault_error");
        e
    })?
    else {
        mark("api.no_account");
        return Ok(None);
    };
    let c = client(&token).map_err(|e| {
        mark("api.client_error");
        e
    })?;
    // The radio DTO already contains the first album id. A second track
    // request failing must not discard this independent recovery path.
    mark("api.track");
    let track = metadata(c.track(key)).await;
    let uri = track
        .as_ref()
        .and_then(|t| t.cover_uri.as_deref())
        .and_then(safe_cover);
    if let Some(ref url) = uri {
        mark("api.track_uri");
        if hint.as_ref() != Some(url) {
            if let Some(data) = download(url).await {
                return Ok(Some(data));
            }
        }
    }
    let mut ids = Vec::new();
    for album in [
        known,
        track.and_then(|t| t.album_id),
        id.split_once(':').and_then(|(_, s)| s.parse().ok()),
    ]
    .into_iter()
    .flatten()
    {
        if !ids.contains(&album) {
            ids.push(album)
        }
    }
    if ids.is_empty() {
        mark("api.no_album");
        return Ok(None);
    }
    mark("api.album");
    if let Some(albums) = metadata(c.albums(&ids)).await {
        for album in albums {
            if let Some(url) = album.cover_uri.as_deref().and_then(safe_cover) {
                mark("api.album_uri");
                if let Some(data) = download(&url).await {
                    return Ok(Some(data));
                }
            }
        }
    }
    mark("native.no_image");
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
