pub mod vibe;
pub mod covers;
pub mod stations;
use covers::safe_cover;
use serde::Serialize;
use crate::audio::{Action, AudioState, AudioStatus};
use playback_core::{Wave, Source, Recommendation, EndReason};
use playback_core::external::{ExternalAttempt, Ticket, Event, Effect};
use crate::store::Store;
use crate::feedback::Delivery;
use tauri::State;
use tokio::sync::Mutex;
use ya_music::{AccessToken, Client, SearchScope, Track, Account};
use zeroize::Zeroizing;

#[derive(Default)]
// Exclusive radio cursor, independent catalogue reads. Account writers always
// acquire the account gate first and wait for readers before replacing credentials.
pub struct YandexState(Mutex<RadioState>,tokio::sync::RwLock<()>);

#[derive(Default)]
struct RadioState {
    cursor: Option<RadioCursor>,
    generation: u64,
}

struct RadioCursor {
    client: Client,
    session_id: String,
    seen: std::collections::VecDeque<String>,
    wave: Wave,
    pending: std::collections::VecDeque<CatalogTrack>,
    playing: Option<WavePlaying>,
    external: Option<ExternalPlaying>,
    wave_started_attempted: bool,
    feedback_warning: bool,
}

struct WavePlaying { core_attempt: u64, engine_attempt: u64, feedback: Delivery }
struct ExternalPlaying { bridge: ExternalAttempt, track: CatalogTrack, revision: u64 }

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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTrack {
    id: String,
    title: String,
    artists: String,
    album_title: Option<String>,
    duration_ms: Option<u64>,
    cover_url: Option<String>,
}

impl From<Track> for CatalogTrack {
    fn from(t: Track) -> Self {
        Self { id: t.id, title: t.title, artists: t.artists, album_title: t.album_title,
            duration_ms: t.duration.map(|d| d.as_millis().min(u64::MAX as u128) as u64),
            cover_url: t.cover_uri.as_deref().and_then(safe_cover) }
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
    let _account=state.1.write().await;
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
    let _guard = state.1.read().await;
    let Some(token) = stored().await? else { return Ok(None); };
    profile(&client(&token)?).await.map(Some)
}

#[tauri::command]
pub async fn yandex_logout(state: State<'_, YandexState>, audio: State<'_, AudioState>) -> Result<(), String> {
    let _account=state.1.write().await;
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
    let _guard = state.1.read().await;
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
    let tracks: Vec<CatalogTrack> = batch.tracks.into_iter()
        .filter(|t| remember(&mut cursor.seen, &t.id))
        .map(Into::into).collect();
    for track in &tracks {
        cursor.wave.enqueue(Recommendation { session_id: cursor.session_id.clone(), batch_id: batch.batch_id.clone(), track_id: track.id.clone() });
        cursor.pending.push_back(track.clone());
    }
    RadioPage { generation, batch_id: batch.batch_id, tracks }
}

#[tauri::command]
pub async fn yandex_wave_start(mode:Option<stations::Mode>, state: State<'_, YandexState>, audio:State<'_, AudioState>) -> Result<RadioPage, String> {
    let mut guard = state.0.lock().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c = client(&token)?;
    profile(&c).await?;
    let seeds=mode.unwrap_or_default().seeds(&c).await?;
    let session = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.start_radio(&seeds))
        .await.map_err(|_| "Истекло время запуска Моей волны".to_string())?
        .map_err(api_error)?;
    let generation = guard.generation.checked_add(1).ok_or("Перезапустите приложение")?;
    if guard.cursor.as_ref().is_some_and(|c| c.external.is_some()) {return Err("Сначала завершите внешний источник".into())}
    if let Some(old)=guard.cursor.as_mut(){
        if let Some(active)=old.playing.as_ref(){
            let (observed,_) = audio_snapshot(audio.inner()).await?;
            if observed.attempt==active.engine_attempt {
                let reason=if observed.phase=="ended" {EndReason::Finished} else {EndReason::Skipped};
                if matches!(observed.phase,"playing"|"paused"){stop_remote(audio.inner()).await?;}
                finish_feedback(old,&observed,reason).await;
            }
        }
    }
    let mut cursor = RadioCursor { client: c, wave: Wave::new(session.id.clone()), session_id: session.id, seen: Default::default(), pending: Default::default(), playing: None, external: None, wave_started_attempted: false, feedback_warning: false };
    let page = radio_page(&mut cursor, generation, session.batch);
    guard.generation = generation;
    guard.cursor = Some(cursor);
    Ok(page)
}

#[tauri::command]
pub async fn yandex_wave_pending(generation: u64, state: State<'_, YandexState>) -> Result<Vec<CatalogTrack>,String>{
    let guard=state.0.lock().await;
    if generation != guard.generation { return Err("Радиосессия изменилась".into()); }
    let cursor = guard.cursor.as_ref().ok_or("Запустите Мою волну заново")?;
    Ok(cursor.pending.iter().cloned().collect())
}

#[tauri::command]
pub async fn yandex_wave_more(generation: u64, state: State<'_, YandexState>) -> Result<RadioPage, String> {
    let mut guard = state.0.lock().await;
    if generation != guard.generation { return Err("Радиосессия изменилась".into()); }
    let cursor = guard.cursor.as_mut().ok_or("Запустите Мою волну заново")?;
    if cursor.pending.len() >= 500 { return Err("Очередь уже заполнена. Прослушайте рекомендации.".into()); }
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
    let _guard = state.1.read().await;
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
    let shared=std::sync::Arc::clone(audio.inner());
    let (revision,cancelled)=tauri::async_runtime::spawn_blocking(move||{
        shared.lock().map_err(|_|"Ошибка аудиодвижка")?.network_intent()
    }).await.map_err(|_|"Ошибка аудиодвижка")??;
    let _account=state.1.read().await;
    let bytes=tokio::select!{
        biased;
        _=cancelled=>return Err("Запрос заменён".into()),
        result=async{
            let token=stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
            load_remote(&client(&token)?,&track_id).await
        }=>result?
    };
    play_source(audio.inner(),revision,Prepared::Memory(bytes)).await
}

async fn load_remote(c: &Client, track_id: &str) -> Result<Vec<u8>, String> {
    let playback = tokio::time::timeout(std::time::Duration::from_secs(20),
        c.playback(track_id, ya_music::StreamQuality::Standard))
        .await.map_err(|_| "Истекло время проверки доступа".to_string())?
        .map_err(api_error)?;
    let status = access_status(playback.access, playback.stream.as_ref());
    if !status.stream_ready {
        return Err("Полный незашифрованный поток недоступен для этого аккаунта или трека".into());
    }
    let stream = playback.stream.ok_or("Аудиопоток недоступен")?;
    crate::network_audio::fetch(&stream.url).await
}

enum Prepared { Memory(Vec<u8>), Local(String) }

async fn audio_snapshot(audio: &AudioState) -> Result<(AudioStatus, u64), String> {
    let audio = std::sync::Arc::clone(audio);
    tauri::async_runtime::spawn_blocking(move || {
        let mut c = audio.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?;
        let revision = c.intent_revision();
        Ok((c.execute(Action::Status)?, revision))
    }).await.map_err(|_| "Ошибка аудиодвижка".to_string())?
}

async fn play_source(audio: &AudioState, revision: u64, source: Prepared) -> Result<AudioStatus, String> {
    let audio = std::sync::Arc::clone(audio);
    tauri::async_runtime::spawn_blocking(move || {
        let mut c = audio.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?;
        if c.intent_revision() != revision { return Err("Команда воспроизведения отменена".into()); }
        match source {
            Prepared::Memory(bytes) => c.play_memory(bytes),
            Prepared::Local(path) => c.play_wave_local(path),
        }
    }).await.map_err(|_| "Ошибка аудиодвижка".to_string())?
}

// Never retry a feedback POST after an ambiguous timeout. Recommendation
// delivery and playback must continue even when feedback is unavailable.
async fn send_feedback(client: &Client, session: &str, feedback: &ya_music::WaveFeedback) -> bool {
    matches!(tokio::time::timeout(std::time::Duration::from_secs(3),
        client.send_radio_feedback(session, feedback)).await, Ok(Ok(())))
}

async fn observe_feedback(cursor: &mut RadioCursor, observed: &AudioStatus) -> bool {
    let Some(active) = cursor.playing.as_mut() else { return true; };
    let Some(plan) = cursor.wave.current() else { return true; };
    if active.engine_attempt != observed.attempt || active.core_attempt != plan.attempt ||
        plan.original.session_id != cursor.session_id ||
        !matches!(observed.phase, "playing" | "paused" | "ended") { return true; }
    if !matches!(&plan.source, Source::Yandex { track_id } if track_id == &plan.original.track_id) {
        return true;
    }
    let Some(event) = active.feedback.begin(plan, observed.played) else {
        return active.feedback.attempted();
    };
    if !cursor.wave_started_attempted {
        cursor.wave_started_attempted = true;
        if !send_feedback(&cursor.client, &cursor.session_id, &ya_music::WaveFeedback::WaveStarted).await {
            cursor.feedback_warning = true;
        }
    }
    let ok = send_feedback(&cursor.client, &cursor.session_id, &event).await;
    active.feedback.acknowledge(ok);
    cursor.feedback_warning |= !ok;
    true
}

#[tauri::command]
pub async fn yandex_wave_observe(generation: u64, expected_attempt: u64,
    state: State<'_, YandexState>, audio: State<'_, AudioState>) -> Result<bool, String> {
    let mut guard = state.0.lock().await;
    if generation != guard.generation { return Ok(true); }
    let Some(cursor) = guard.cursor.as_mut() else { return Ok(true); };
    if cursor.playing.as_ref().map(|p| p.engine_attempt) != Some(expected_attempt) {
        return Ok(true);
    }
    let (observed, _) = audio_snapshot(audio.inner()).await?;
    if observed.attempt != expected_attempt { return Ok(true); }
    let done = observe_feedback(cursor, &observed).await;
    if cursor.feedback_warning { return Err("Обратная связь Яндексу не подтверждена; воспроизведение продолжается.".into()); }
    Ok(done)
}

async fn finish_feedback(cursor: &mut RadioCursor, observed: &AudioStatus, reason: EndReason) {
    // When the user switched sources, the snapshot belongs to another track.
    // An idle snapshot after Stop has no reliable terminal reason.
    if !matches!(observed.phase, "playing" | "paused" | "ended") { return; }
    if cursor.playing.as_ref().map(|p| p.engine_attempt) != Some(observed.attempt) { return; }
    if reason == EndReason::Finished && observed.phase != "ended" { return; }
    observe_feedback(cursor, observed).await;
    let Some(active) = cursor.playing.as_ref() else { return; };
    let Some(plan) = cursor.wave.current() else { return; };
    if active.core_attempt != plan.attempt || plan.original.session_id != cursor.session_id { return; }
    if let Some(event) = active.feedback.terminal(plan, reason, observed.played) {
        if !send_feedback(&cursor.client, &cursor.session_id, &event).await {
            cursor.feedback_warning = true;
        }
    }
}

// Automatic callbacks require the exact engine attempt and a genuine ended state.
// Explicit continuation without an attempt is allowed only after playback stopped or changed.
fn finish_reason(active: Option<u64>, expected: Option<u64>, observed: u64, phase: &str, skip: bool)
    -> Result<Option<EndReason>, String>
{
    if let Some(expected) = expected {
        if active != Some(expected) || observed != expected {
            return Err("Устаревшая попытка воспроизведения".into());
        }
        if phase == "ended" { return Ok(Some(EndReason::Finished)); }
        if skip && matches!(phase, "playing" | "paused") { return Ok(Some(EndReason::Skipped)); }
        return Err("Текущий трек ещё не завершён или остановлен".into());
    }
    if skip { return Err("Для пропуска требуется активная попытка".into()); }
    match active {
        None => Ok(None),
        Some(a) if a == observed && matches!(phase, "playing" | "paused") =>
            Err("Моя волна уже воспроизводится".into()),
        Some(a) if a == observed && phase == "ended" => Ok(Some(EndReason::Finished)),
        Some(_) => Ok(Some(EndReason::Skipped)),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveNext {
    upcoming: Vec<CatalogTrack>,
    generation: u64,
    batch_id: String,
    track: CatalogTrack,
    source: &'static str,
    audio: AudioStatus,
    notice: Option<String>,
    external: Option<ExternalView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExternalView { generation: u64, attempt: u64, video_id: String, url: String }

#[tauri::command]
pub async fn yandex_wave_next(
    generation: u64, expected_attempt: Option<u64>, skip: bool,
    state: State<'_, YandexState>, audio: State<'_, AudioState>,
    db: State<'_, std::sync::Mutex<Store>>,
) -> Result<WaveNext, String> {
    let mut guard = state.0.lock().await;
    if generation != guard.generation { return Err("Радиосессия изменилась".into()); }
    let cursor = guard.cursor.as_mut().ok_or("Запустите Мою волну заново")?;
    if cursor.external.is_some() { return Err("Сначала завершите внешний источник".into()); }
    let (observed, revision) = audio_snapshot(audio.inner()).await?;
    let reason = finish_reason(cursor.playing.as_ref().map(|p| p.engine_attempt),
        expected_attempt, observed.attempt, observed.phase, skip)?;
    if skip && reason == Some(EndReason::Skipped) {
        let shared = std::sync::Arc::clone(audio.inner());
        tauri::async_runtime::spawn_blocking(move || {
            let mut c = shared.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?;
            if c.intent_revision() != revision { return Err("Команда отменена".to_string()); }
            c.execute(Action::Stop).map(|_| ())
        }).await.map_err(|_| "Ошибка аудиодвижка".to_string())??;
    }
    if let Some(reason) = reason {
        finish_feedback(cursor, &observed, reason).await;
        if let Some(previous) = cursor.playing.take() {
            cursor.wave.finish(previous.core_attempt, reason);
        }
    }

    if cursor.pending.is_empty() {
        let delivered: Vec<String> = cursor.seen.iter().cloned().collect();
        let batch = tokio::time::timeout(std::time::Duration::from_secs(20),
            cursor.client.radio_batch(&cursor.session_id, &delivered))
            .await.map_err(|_| "Истекло время загрузки рекомендаций".to_string())?
            .map_err(api_error)?;
        radio_page(cursor, generation, batch);
    }
    let next = cursor.pending.front().ok_or("Новых рекомендаций нет. Попробуйте продолжить позже.")?;
    // Resolve the mapping immediately before each track; edits need no session restart.
    let replacement = {
        let db = db.inner().lock().map_err(|_| "Ошибка базы данных".to_string())?;
        db.get(&next.id)?
    }.map(|r| r.source()).transpose()?;
    cursor.wave.unbind(&next.id);
    let mut notice = if std::mem::take(&mut cursor.feedback_warning) {
        Some("Обратная связь Яндексу не подтверждена; волна продолжена.".to_string())
    } else { None };
    let mut youtube_url = None;
    if let Some(source) = replacement {
        match &source {
            Source::YouTube { video_id } => {
                if let Some(url) = crate::youtube::configured_player() {
                    match crate::youtube::youtube_check(video_id.clone()).await {
                        Ok(check) if check.eligible => youtube_url = Some(url),
                        _ => notice = Some("YouTube-видео не прошло проверку: выбран оригинал.".into()),
                    }
                } else {
                    notice = Some("YouTube-плеер не настроен: выбран оригинал.".into());
                }
            }
            Source::Local { path } if !std::path::Path::new(path).is_file() =>
                notice = Some("Локальная версия недоступна: выбран оригинал.".into()),
            _ => {}
        }
        cursor.wave.bind(next.id.clone(), source);
    }
    let mut plan = cursor.wave.start_next(|source| match source {
        Source::Local { path } => std::path::Path::new(path).is_file(),
        Source::Yandex { .. } => true,
        Source::YouTube { .. } => youtube_url.is_some(),
    }).ok_or("Очередь радиосессии занята")?;
    cursor.wave.unbind(&next.id);
    let track = cursor.pending.pop_front().ok_or("Очередь радиосессии повреждена")?;
    if let Source::YouTube { video_id } = &plan.source {
        let ticket = Ticket { generation, attempt: plan.attempt };
        let shared = std::sync::Arc::clone(audio.inner());
        let stopped = tauri::async_runtime::spawn_blocking(move || {
            shared.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?.reserve_external(ticket, revision)
        }).await.map_err(|_| "Ошибка аудиодвижка".to_string())?;
        let stopped = match stopped {
            Ok(status) => status,
            Err(e) => { cursor.wave.finish(plan.attempt, EndReason::Failed); return Err(e); }
        };
        let bridge = ExternalAttempt::new(generation, &plan, stopped.phase == "idle")
            .expect("validated external plan and stopped native player");
        cursor.external = Some(ExternalPlaying { bridge, track: track.clone(), revision });
        return Ok(WaveNext { upcoming: cursor.pending.iter().cloned().collect(), generation, batch_id: plan.original.batch_id.clone(), track,
            source: "youtube", audio: stopped, notice,
            external: Some(ExternalView { generation, attempt: plan.attempt,
                video_id: video_id.clone(), url: youtube_url.expect("validated configured origin") }) });
    }
    let mut actual = "yandex";
    let result = if let Source::Local { path } = &plan.source {
        match play_source(audio.inner(), revision, Prepared::Local(path.clone())).await {
            Ok(status) => { actual = "local"; Ok(status) }
            Err(_) => {
                notice = Some("Не удалось воспроизвести локальную версию: выбран оригинал.".into());
                plan = cursor.wave.fallback(plan.attempt).ok_or("Не удалось выбрать оригинал")?;
                match load_remote(&cursor.client, &plan.original.track_id).await {
                    Ok(bytes) => play_source(audio.inner(), revision, Prepared::Memory(bytes)).await,
                    Err(e) => Err(e),
                }
            }
        }
    } else {
        match load_remote(&cursor.client, &plan.original.track_id).await {
            Ok(bytes) => play_source(audio.inner(), revision, Prepared::Memory(bytes)).await,
            Err(e) => Err(e),
        }
    };
    match result {
        Ok(audio) => {
            cursor.playing = Some(WavePlaying { core_attempt: plan.attempt, engine_attempt: audio.attempt, feedback: Delivery::default() });
            Ok(WaveNext { upcoming: cursor.pending.iter().cloned().collect(), generation, batch_id: plan.original.batch_id, track, source: actual, audio, notice, external: None })
        }
        Err(e) => {
            cursor.wave.finish(plan.attempt, EndReason::Failed);
            Err(e)
        }
    }
}


#[derive(Serialize)]
pub struct ExternalReply {
    effect: &'static str,
    next: Option<WaveNext>,
}

#[tauri::command]
pub async fn yandex_wave_external_event(
    generation: u64, attempt: u64, event: String,
    window: tauri::WebviewWindow,
    state: State<'_, YandexState>, audio: State<'_, AudioState>,
) -> Result<ExternalReply, String> {
    if window.label() != "main" { return Err("Недоверенный источник событий".into()); }
    let mut guard = state.0.lock().await;
    if generation != guard.generation { return Err("Радиосессия изменилась".into()); }
    let cursor = guard.cursor.as_mut().ok_or("Радиосессия завершена")?;
    let external = cursor.external.as_mut().ok_or("Внешний источник уже закрыт")?;
    let ticket = Ticket { generation, attempt };
    if external.bridge.ticket() != ticket { return Err("Устаревшее событие YouTube".into()); }
    let event = match event.as_str() {
        "Ready" => Event::Ready, "Playing" => Event::Playing, "Paused" => Event::Paused,
        "AutoplayBlocked" => Event::AutoplayBlocked, "Hidden" => Event::Hidden,
        "Ended" => Event::Ended, "Error" => Event::Error, "Skip" => Event::Skip,
        "Closed" => Event::Closed, _ => return Err("Неизвестное событие YouTube".into()),
    };
    let effect = external.bridge.event(ticket, event);
    let response = |effect| Ok(ExternalReply { effect, next: None });
    match effect {
        Effect::None => response("none"),
        Effect::ShowManualPlay => response("manual"),
        Effect::Pause => response("pause"),
        Effect::ClosePlayer => response("close"),
        Effect::Advance(_) | Effect::Fallback => {
            // Only the trusted main UI may send Closed, after removing its iframe.
            let shared = std::sync::Arc::clone(audio.inner());
            tauri::async_runtime::spawn_blocking(move || {
                shared.lock().map_err(|_| "Ошибка аудиодвижка".to_string())?.release_external(ticket)
            }).await.map_err(|_| "Ошибка аудиодвижка".to_string())??;
            let external = cursor.external.take().ok_or("Внешний источник уже закрыт")?;
            if !external.bridge.apply(generation, &mut cursor.wave, effect) {
                return Err("Устаревший внешний источник".into());
            }
            if matches!(effect, Effect::Advance(_)) { return response("advance"); }
            let plan = cursor.wave.current().cloned().ok_or("Исходный трек потерян")?;
            let result = match load_remote(&cursor.client, &plan.original.track_id).await {
                Ok(bytes) => play_source(audio.inner(), external.revision, Prepared::Memory(bytes)).await,
                Err(e) => Err(e),
            };
            match result {
                Ok(audio) => {
                    cursor.playing = Some(WavePlaying { core_attempt: plan.attempt, engine_attempt: audio.attempt, feedback: Delivery::default() });
                    Ok(ExternalReply { effect: "fallback", next: Some(WaveNext {
                        upcoming: cursor.pending.iter().cloned().collect(),
                        generation, batch_id: plan.original.batch_id, track: external.track,
                        source: "yandex", audio, notice: Some("YouTube недоступен: воспроизводится оригинал.".into()), external: None
                    }) })
                }
                Err(e) => { cursor.wave.finish(plan.attempt, EndReason::Failed); Err(e) }
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LikedPage { tracks: Vec<CatalogTrack>, page: usize, total: usize }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePlaylist { cover_url:Option<String>,owner: String, kind: String, title: String, count: Option<u64> }

async fn library_client() -> Result<Client,String> {
    let token=stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let c=client(&token)?;
    profile(&c).await?;
    Ok(c)
}
async fn library_request<T>(request: impl std::future::Future<Output=Result<T,ya_music::Error>>) -> Result<T,String> {
    tokio::time::timeout(std::time::Duration::from_secs(20),request).await
        .map_err(|_|"Истекло время ожидания Яндекс Музыки".to_string())?.map_err(api_error)
}
#[tauri::command]
pub async fn yandex_liked_ids(state: State<'_, YandexState>) -> Result<Vec<String>, String> {
    let _guard = state.1.read().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let client = client(&token)?;
    library_request(client.liked_track_ids()).await
}

#[tauri::command]
pub async fn yandex_liked_page(page: usize,state:State<'_,YandexState>)->Result<LikedPage,String>{
    let _guard=state.1.read().await;
    let c=library_client().await?;
    let ids=library_request(c.liked_track_ids()).await?;
    let start=page.checked_mul(50).ok_or("Некорректная страница")?.min(ids.len());
    let end=start.saturating_add(50).min(ids.len());
    let tracks=if start==end {Vec::new()} else {library_request(c.tracks(&ids[start..end])).await?};
    Ok(LikedPage{tracks:tracks.into_iter().map(Into::into).collect(),page,total:ids.len()})
}
#[tauri::command]
pub async fn yandex_set_like(track_id:String,liked:bool,state:State<'_,YandexState>)->Result<(),String>{
    if track_id.is_empty() || track_id.len()>128 || !track_id.bytes().all(|b|b.is_ascii_digit()||b==b':'){
        return Err("Некорректный ID трека".into());
    }
    let _guard=state.1.read().await;
    let c=library_client().await?;
    if liked {library_request(c.like_track(&track_id)).await}
    else {library_request(c.unlike_track(&track_id)).await}
}
#[tauri::command]
pub async fn yandex_own_playlists(state:State<'_,YandexState>)->Result<Vec<RemotePlaylist>,String>{
    let _guard=state.1.read().await;
    let c=library_client().await?;
    Ok(library_request(c.own_playlists()).await?.into_iter().map(|p|RemotePlaylist{
        cover_url:p.cover_uri.as_deref().and_then(safe_cover),owner:p.id.owner_uid.to_string(),kind:p.id.kind.to_string(),title:p.title,count:p.track_count
    }).collect())
}
#[tauri::command]
pub async fn yandex_playlist_tracks(owner:String,kind:String,state:State<'_,YandexState>)->Result<Vec<CatalogTrack>,String>{
    let id=ya_music::PlaylistId{owner_uid:owner.parse().map_err(|_|"Некорректный владелец")?,
        kind:kind.parse().map_err(|_|"Некорректный плейлист")?};
    let _guard=state.1.read().await;
    let c=library_client().await?;
    Ok(library_request(c.tracklist(id.into())).await?.tracks.into_iter().map(Into::into).collect())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cover_url_is_restricted_to_https_cdn(){
        let good=safe_cover("avatars.yandex.net/get-music-content/123/abc/%%").unwrap();
        assert!(good.starts_with("https://avatars.yandex.net/"));
        assert!(good.ends_with("400x400"));
        assert!(safe_cover("evil.example/get-music-content/123/abc/%%").is_none());
        assert!(safe_cover("avatars.yandex.net.evil.example/get-music-content/123/abc/%%").is_none());
    }
    #[test]
    fn auto_advance_requires_matching_completed_attempt() {
        assert_eq!(finish_reason(Some(7), Some(7), 7, "ended", false).unwrap(), Some(EndReason::Finished));
        assert!(finish_reason(Some(8), Some(7), 8, "ended", false).is_err());
        assert!(finish_reason(Some(7), Some(7), 7, "playing", false).is_err());
        assert!(finish_reason(Some(7), Some(7), 8, "ended", false).is_err());
        assert!(finish_reason(Some(7), Some(7), 7, "idle", false).is_err());
    }
    #[test]
    fn explicit_skip_and_resume_do_not_claim_false_completion() {
        assert_eq!(finish_reason(Some(7), Some(7), 7, "paused", true).unwrap(), Some(EndReason::Skipped));
        assert_eq!(finish_reason(Some(7), None, 8, "playing", false).unwrap(), Some(EndReason::Skipped));
        assert!(finish_reason(Some(7), None, 7, "playing", false).is_err());
        assert_eq!(finish_reason(None, None, 0, "idle", false).unwrap(), None);
    }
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
