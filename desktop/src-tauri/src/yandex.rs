use serde::Serialize;
use tauri::State;
use tokio::sync::Mutex;
use ya_music::{AccessToken, Client, SearchScope, Track, Account};
use zeroize::Zeroizing;

#[derive(Default)]
pub struct YandexState(Mutex<()>);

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
pub async fn yandex_login(token: String, state: State<'_, YandexState>) -> Result<Profile, String> {
    let token = Zeroizing::new(token);
    let _guard = state.0.lock().await;
    let c = client(token.trim())?;
    let result = profile(&c).await?;
    // Only overwrite existing credentials after verification.
    tauri::async_runtime::spawn_blocking(move || write_token(token.trim()))
        .await.map_err(|_| "Ошибка хранилища".to_string())??;
    Ok(result)
}

#[tauri::command]
pub async fn yandex_profile(state: State<'_, YandexState>) -> Result<Option<Profile>, String> {
    let _guard = state.0.lock().await;
    let Some(token) = stored().await? else { return Ok(None); };
    profile(&client(&token)?).await.map(Some)
}

#[tauri::command]
pub async fn yandex_logout(state: State<'_, YandexState>) -> Result<(), String> {
    let _guard = state.0.lock().await;
    tauri::async_runtime::spawn_blocking(delete_token)
        .await.map_err(|_| "Ошибка хранилища".to_string())?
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

#[cfg(test)]
mod tests {
    use super::*;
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
