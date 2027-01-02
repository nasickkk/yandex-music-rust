use serde::{Deserialize, Serialize};
use std::time::Duration;
use zeroize::Zeroizing;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoStatus {
    embeddable: Option<bool>,
    made_for_kids: Option<bool>,
}
#[derive(Deserialize)]
struct Video {
    id: String,
    status: VideoStatus,
}
#[derive(Deserialize)]
struct VideosResponse {
    items: Vec<Video>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Eligibility {
    pub eligible: bool,
    pub reason: &'static str,
}

fn valid_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn eligibility(status: Option<&VideoStatus>) -> Eligibility {
    let reason = match status {
        None => "video_unavailable",
        Some(s) if s.embeddable != Some(true) => "embedding_not_allowed",
        Some(s) if s.made_for_kids == Some(true) => "made_for_kids_not_supported",
        Some(s) if s.made_for_kids.is_none() => "made_for_kids_unknown",
        Some(_) => "eligible",
    };
    Eligibility { eligible: reason == "eligible", reason }
}

// No automatic deployment or implicit trust of a user-supplied URL.
pub(crate) fn configured_player() -> Option<String> {
    if !cfg!(windows) { return None; }
    let raw = option_env!("YMPP_YOUTUBE_PLAYER_URL")?;
    let url = reqwest::Url::parse(raw).ok()?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty()
        || url.password().is_some() || url.query().is_some() || url.fragment().is_some()
        || url.port_or_known_default() != Some(443) || url.host_str() == Some("tauri.localhost") {
        return None;
    }
    Some(url.to_string())
}

#[tauri::command]
pub async fn youtube_check(video_id: String) -> Result<Eligibility, String> {
    if !valid_id(&video_id) { return Err("Некорректный ID видео YouTube".into()); }
    let key = Zeroizing::new(std::env::var("YOUTUBE_DATA_API_KEY")
        .map_err(|_| "YouTube Data API ещё не настроен")?);
    if key.trim().is_empty() { return Err("YouTube Data API ещё не настроен".into()); }
    let http = reqwest::Client::builder().tls_built_in_native_certs(false)
        .https_only(true).redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(15))
        .build().map_err(|_| "Не удалось создать клиент YouTube")?;
    let response = http.get("https://www.googleapis.com/youtube/v3/videos")
        .query(&[("part", "status"), ("id", video_id.as_str()), ("key", key.as_str()),
            ("fields", "items(id,status(embeddable,madeForKids))")])
        .send().await.map_err(|_| "Ошибка запроса к YouTube Data API")?;
    if !response.status().is_success() {
        return Err("YouTube Data API отклонил запрос. Проверьте конфигурацию и квоту.".into());
    }
    let result: VideosResponse = response.json().await
        .map_err(|_| "Некорректный ответ YouTube Data API")?;
    let status = result.items.iter().find(|v| v.id == video_id).map(|v| &v.status);
    Ok(eligibility(status))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unknown_or_restricted_video_status() {
        assert!(!eligibility(None).eligible);
        for (embed, kids) in [(None, Some(false)), (Some(false), Some(false)),
            (Some(true), None), (Some(true), Some(true))] {
            assert!(!eligibility(Some(&VideoStatus { embeddable: embed, made_for_kids: kids })).eligible);
        }
        assert!(eligibility(Some(&VideoStatus { embeddable: Some(true), made_for_kids: Some(false) })).eligible);
    }
    #[test]
    fn validates_video_identifier() {
        assert!(valid_id("aBcd_1234-x"));
        assert!(!valid_id("https://youtube.com/watch?v=x"));
        assert!(!valid_id("abcdefghij/"));
    }
    #[test]
    fn parses_official_status_fields() {
        let response: VideosResponse = serde_json::from_str(r#"{"items":[{"id":"abcdefghijk","status":{"embeddable":true,"madeForKids":false}}]}"#).unwrap();
        assert!(eligibility(Some(&response.items[0].status)).eligible);
    }
}
