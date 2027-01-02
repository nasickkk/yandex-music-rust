use super::{
    client, library_client, library_request, safe_cover, stored, CatalogTrack, YandexState,
};
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LikedPage {
    tracks: Vec<CatalogTrack>,
    page: usize,
    total: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePlaylist {
    cover_url: Option<String>,
    owner: String,
    kind: String,
    title: String,
    count: Option<u64>,
}

#[tauri::command]
pub async fn yandex_liked_ids(state: State<'_, YandexState>) -> Result<Vec<String>, String> {
    let _guard = state.account.read().await;
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    let client = client(&token)?;
    library_request(client.liked_track_ids()).await
}

#[tauri::command]
pub async fn yandex_liked_page(
    page: usize,
    state: State<'_, YandexState>,
) -> Result<LikedPage, String> {
    let _guard = state.account.read().await;
    let c = library_client().await?;
    let ids = library_request(c.liked_track_ids()).await?;
    let start = page
        .checked_mul(50)
        .ok_or("Некорректная страница")?
        .min(ids.len());
    let end = start.saturating_add(50).min(ids.len());
    let tracks = if start == end {
        Vec::new()
    } else {
        library_request(c.tracks(&ids[start..end])).await?
    };
    Ok(LikedPage {
        tracks: tracks.into_iter().map(Into::into).collect(),
        page,
        total: ids.len(),
    })
}
#[tauri::command]
pub async fn yandex_set_like(
    track_id: String,
    liked: bool,
    state: State<'_, YandexState>,
) -> Result<(), String> {
    if track_id.is_empty()
        || track_id.len() > 128
        || !track_id.bytes().all(|b| b.is_ascii_digit() || b == b':')
    {
        return Err("Некорректный ID трека".into());
    }
    let _guard = state.account.read().await;
    let c = library_client().await?;
    if liked {
        library_request(c.like_track(&track_id)).await
    } else {
        library_request(c.unlike_track(&track_id)).await
    }
}
#[tauri::command]
pub async fn yandex_own_playlists(
    state: State<'_, YandexState>,
) -> Result<Vec<RemotePlaylist>, String> {
    let _guard = state.account.read().await;
    let c = library_client().await?;
    Ok(library_request(c.own_playlists())
        .await?
        .into_iter()
        .map(|p| RemotePlaylist {
            cover_url: p.cover_uri.as_deref().and_then(safe_cover),
            owner: p.id.owner_uid.to_string(),
            kind: p.id.kind.to_string(),
            title: p.title,
            count: p.track_count,
        })
        .collect())
}
#[tauri::command]
pub async fn yandex_playlist_tracks(
    owner: String,
    kind: String,
    state: State<'_, YandexState>,
) -> Result<Vec<CatalogTrack>, String> {
    let id = ya_music::PlaylistId {
        owner_uid: owner.parse().map_err(|_| "Некорректный владелец")?,
        kind: kind.parse().map_err(|_| "Некорректный плейлист")?,
    };
    let _guard = state.account.read().await;
    let c = library_client().await?;
    Ok(library_request(c.tracklist(id.into()))
        .await?
        .tracks
        .into_iter()
        .map(Into::into)
        .collect())
}
