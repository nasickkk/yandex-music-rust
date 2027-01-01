use serde::Serialize;
use crate::audio::{AudioState, AudioStatus};
use tauri::State;
use tokio::sync::Mutex;
use ya_music::{AccessToken, Client, SearchScope, Track, Account};
use zeroize::Zeroizing;

#[derive(Default)]
pub struct YandexState(Mutex<RadioState>);

#[derive(Default)]
struct RadioState {
    cursor: Option<RadioCursor>,
    generation: u64,
}

struct RadioCursor {
    client: Client,
    session_id: String,
    seen: std::collections::VecDeque<String>,
}

const MAX_SEEN: usize = 1000;

fn remember(seen: &mut std::collections::VecDeque<String>, id: &str) -> bool {
    if id.is_empty() || seen.iter().any(|old| old == id) { return false; }
    seen.push_back(id.to_owned());
    if seen.len() > MAX_SEEN { seen.pop_front(); }
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    display_name: Option<String>,
    login: Option<String>,
    has_plus: bool,
    service_available: bool,
}

impl From<Account> for Profile {
    fn from(a: Account) -> Self {
        Self { display_name: a.display_name, login: a.login,
            has_plus: a.has_plus, service_available: a.service_available }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTrack {
    id: String,
    title: String,
    artists: String,
    album_title: Option<String>,
    duration_ms: Option<u64>,
}

impl From<Track> for CatalogTrack {
    fn from(t: Track) -> Self {
        Self { id: t.id, title: t.title, artists: t.artists, album_title: t.album_title,
            duration_ms: t.duration.map(|d| d.as_millis().min(u64::MAX as u128) as u64) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPage {
    tracks: Vec<CatalogTrack>,
    page: u32,
    last_page: u32,
}

// No mock or plaintext fallback on unsupported platforms.
#[cfg(windows)]
fn vault() -> Result<keyring::Entry, String> {
    keyring::Entry::new("com.ymusicplusplus.desktop", "yandex-music-oauth")
        .map_err(|_| "Не удалось открыть хранилище учётных данных Windows".into())
}

#[cfg(windows)]
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    match vault()?.get_password() {
        Ok(value) => Ok(Some(Zeroizing::new(value))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Не удалось прочитать учётные данные Windows".into()),
    }
}

#[cfg(windows)]
fn write_token(value: &str) -> Result<(), String> {
    vault()?.set_password(value).map_err(|_| "Не удалось сохранить токен в Windows".into())
}

#[cfg(windows)]
fn delete_token() -> Result<(), String> {
    match vault()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Не удалось удалить токен из Windows".into()),
    }
}

#[cfg(not(windows))]
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    Err("Авторизация поддерживается только в Windows".into())
}
#[cfg(not(windows))]
fn write_token(_: &str) -> Result<(), String> { Err("Требуется Windows".into()) }
#[cfg(not(windows))]
fn delete_token() -> Result<(), String> { Err("Требуется Windows".into()) }

fn validate_token(token: &str) -> Result<(), String> {
    if token.is_empty() || token.len() > 2048 ||
        !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Некорректный формат OAuth-токена".into());
    }
    Ok(())
}

fn client(token: &str) -> Result<Client, String> {
    validate_token(token)?;
    Client::authenticated(&AccessToken::new(token))
        .map_err(|_| "Не удалось создать клиент Яндекс Музыки".into())
}

fn api_error(e: ya_music::Error) -> String {
    // Do not expose transport details, URLs or token-containing response bodies.
    match e {
        ya_music::Error::InvalidCredentials => "Токен отклонён. Проверьте авторизацию.".into(),
        _ => "Запрос к Яндекс Музыке не выполнен. Проверьте сеть и доступность сервиса.".into(),
    }
}

async fn profile(c: &Client) -> Result<Profile, String> {
    tokio::time::timeout(std::time::Duration::from_secs(20), c.account())
        .await.map_err(|_| "Истекло время ожидания Яндекс Музыки".to_string())?
        .map(Profile::from).map_err(api_error)
}

async fn stored() -> Result<Option<Zeroizing<String>>, String> {
    tauri::async_runtime::spawn_blocking(read_token)
        .await.map_err(|_| "Ошибка хранилища".to_string())?
}

#[tauri::command]
pub async fn yandex_login(token: String, state: State<'_, YandexState>, audio: State<'_, AudioState>) -> Result<Profile, String> {
    let token = Zeroizing::new(token);
    let mut guard = state.0.lock().await;
    let c = client(token.trim())?;
    let result = profile(&c).await?;
    stop_remote(audio.inner()).await?;
    // Only overwrite existing credentials after verification.
    tauri::async_runtime::spawn_blocking(move || write_token(token.trim()))
        .await.map_err(|_| "Ошибка хранилища".to_string())??;
    guard.cursor = None;
    Ok(result)
}

#[tauri::command]
pub async fn yandex_profile(state: State<'_, YandexState>) -> Result<Option<Profile>, String> {
    let _guard = state.0.lock().await;
    let Some(token) = stored().await? else { return Ok(None); };
    profile(&client(&token)?).await.map(Some)
}

#[tauri::command]
pub async fn yandex_logout(state: State<'_, YandexState>, audio: State<'_, AudioState>) -> Result<(), String> {
    let mut guard = state.0.lock().await;
    stop_remote(audio.inner()).await?;
    tauri::async_runtime::spawn_blocking(delete_token)
        .await.map_err(|_| "Ошибка хранилища".to_string())??;
    guard.cursor = None;
    Ok(())
}

#[tauri::command]
pub async fn yandex_search(query: String, page: u32, state: State<'_, YandexState>) -> Result<CatalogPage, String> {
    let q = query.trim();
    if q.is_empty() || q.chars().count() > 200 || page > ya_music::LAST_SEARCH_PAGE {
        return Err("Некорректный поисковый запрос или номер страницы".into());
    }
    let _guard = state.0.lock().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c = client(&token)?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.search(q, SearchScope::Tracks, page))
        .await.map_err(|_| "Истекло время ожидания поиска".to_string())?
        .map_err(api_error)?;
    Ok(CatalogPage { tracks: result.tracks.into_iter().map(Into::into).collect(),
        page: result.page, last_page: ya_music::LAST_SEARCH_PAGE })
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioPage {
    generation: u64,
    batch_id: String,
    tracks: Vec<CatalogTrack>,
}

fn radio_page(cursor: &mut RadioCursor, generation: u64, batch: ya_music::WaveBatch) -> RadioPage {
    let tracks = batch.tracks.into_iter()
        .filter(|t| remember(&mut cursor.seen, &t.id))
        .map(Into::into).collect();
    RadioPage { generation, batch_id: batch.batch_id, tracks }
}

#[tauri::command]
pub async fn yandex_wave_start(state: State<'_, YandexState>) -> Result<RadioPage, String> {
    let mut guard = state.0.lock().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c = client(&token)?;
    profile(&c).await?;
    let session = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.start_radio(&[ya_music::StationId::my_wave()]))
        .await.map_err(|_| "Истекло время запуска Моей волны".to_string())?
        .map_err(api_error)?;
    let generation = guard.generation.checked_add(1).ok_or("Перезапустите приложение")?;
    let mut cursor = RadioCursor { client: c, session_id: session.id, seen: Default::default() };
    let page = radio_page(&mut cursor, generation, session.batch);
    guard.generation = generation;
    guard.cursor = Some(cursor);
    Ok(page)
}

#[tauri::command]
pub async fn yandex_wave_more(generation: u64, state: State<'_, YandexState>) -> Result<RadioPage, String> {
    let mut guard = state.0.lock().await;
    if generation != guard.generation { return Err("Радиосессия изменилась".into()); }
    let cursor = guard.cursor.as_mut().ok_or("Запустите Мою волну заново")?;
    // The list contains delivered original IDs, not fabricated listening history.
    let delivered: Vec<String> = cursor.seen.iter().cloned().collect();
    let result = tokio::time::timeout(std::time::Duration::from_secs(20),
        cursor.client.radio_batch(&cursor.session_id, &delivered))
        .await.map_err(|_| "Истекло время загрузки рекомендаций".to_string())?;
    match result {
        Ok(batch) => Ok(radio_page(cursor, generation, batch)),
        Err(ya_music::Error::NotFound(_)) => {
            guard.cursor = None;
            Err("Радиосессия завершена. Запустите Мою волну заново.".into())
        }
        Err(e) => Err(api_error(e)),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessStatus {
    access: &'static str,
    preview_ms: Option<u64>,
    stream_ready: bool,
}

fn access_status(access: ya_music::PlaybackAccess, stream: Option<&ya_music::StreamSource>) -> AccessStatus {
    let (label, preview_ms) = match access {
        ya_music::PlaybackAccess::Full => ("full", None),
        ya_music::PlaybackAccess::Preview { duration } =>
            ("preview", Some(duration.as_millis().min(u64::MAX as u128) as u64)),
        ya_music::PlaybackAccess::Unavailable => ("unavailable", None),
    };
    let stream_ready = label == "full" && stream.is_some_and(|s|
        s.key.is_none() && s.is_preview != Some(true) && s.url.starts_with("https://"));
    AccessStatus { access: label, preview_ms, stream_ready }
}

#[tauri::command]
pub async fn yandex_playback_check(track_id: String, state: State<'_, YandexState>) -> Result<AccessStatus, String> {
    if track_id.is_empty() || track_id.len() > 128 ||
        !track_id.bytes().all(|b| b.is_ascii_digit() || b == b':') {
        return Err("Некорректный ID трека".into());
    }
    let _guard = state.0.lock().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c = client(&token)?;
    let p = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.playback(&track_id, ya_music::StreamQuality::Standard))
        .await.map_err(|_| "Истекло время проверки доступа".to_string())?
        .map_err(api_error)?;
    // Signed URLs and encryption keys never cross the frontend IPC boundary.
    Ok(access_status(p.access, p.stream.as_ref()))
}

async fn stop_remote(audio: &AudioState) -> Result<(), String> {
    let audio = std::sync::Arc::clone(audio);
    tauri::async_runtime::spawn_blocking(move || {
        audio.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?.stop_remote()
    }).await.map_err(|_| "Ошибка аудиодвижка".to_string())?
}

#[tauri::command]
pub async fn yandex_play_track(track_id: String, state: State<'_, YandexState>, audio: State<'_, AudioState>) -> Result<AudioStatus, String> {
    if track_id.is_empty() || track_id.len() > 128 ||
        !track_id.bytes().all(|b| b.is_ascii_digit() || b == b':') {
        return Err("Некорректный ID трека".into());
    }
    // Serialize account changes and playback authorization. Never accept a URL from IPC.
    let _guard = state.0.lock().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c = client(&token)?;
    let playback = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.playback(&track_id, ya_music::StreamQuality::Standard))
        .await.map_err(|_| "Истекло время проверки доступа".to_string())?
        .map_err(api_error)?;
    let status = access_status(playback.access, playback.stream.as_ref());
    if !status.stream_ready {
        return Err("Полный незашифрованный поток недоступен для этого аккаунта или трека".into());
    }
    let stream = playback.stream.ok_or("Аудиопоток недоступен")?;
    let bytes = crate::network_audio::fetch(&stream.url).await?;
    let audio = std::sync::Arc::clone(audio.inner());
    tauri::async_runtime::spawn_blocking(move || {
        audio.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?.play_memory(bytes)
    }).await.map_err(|_| "Ошибка аудиодвижка".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delivered_ids_are_deduplicated_and_bounded() {
        let mut ids = std::collections::VecDeque::new();
        assert!(remember(&mut ids, "42"));
        assert!(!remember(&mut ids, "42"));
        assert!(!remember(&mut ids, ""));
        for i in 100..1200 { assert!(remember(&mut ids, &i.to_string())); }
        assert_eq!(ids.len(), MAX_SEEN);
        assert_eq!(ids.front().unwrap(), "200");
    }

    #[test]
    fn restricted_access_never_enables_full_stream() {
        for a in [ya_music::PlaybackAccess::Unavailable,
            ya_music::PlaybackAccess::Preview { duration: std::time::Duration::from_secs(30) },
            ya_music::PlaybackAccess::Full] {
            assert!(!access_status(a, None).stream_ready);
        }
    }

    #[test]
    fn rejects_blank_or_unsafe_token_format() {
        for t in ["", "a b", "a\nb", "токен"] {
            assert!(validate_token(t).is_err());
        }
        assert!(validate_token("example-token").is_ok());
    }
    #[test]
    fn profile_dto_has_no_token_field() {
        let p = Profile { display_name: Some("Test".into()), login: None,
            has_plus: true, service_available: true };
        let json = serde_json::to_value(p).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 4);
        assert!(json.get("token").is_none());
    }
}
