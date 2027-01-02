use super::{client, library_request, safe_cover, stored, stations::track_key, CatalogTrack, YandexState};
use serde::Serialize;
use tauri::State;
use ya_music::{Artist, Album, SearchScope, TracklistId};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistRef {
    id: Option<String>,
    name: String,
}
impl From<ya_music::ArtistRef> for ArtistRef {
    fn from(a: ya_music::ArtistRef) -> Self {
        Self { id: a.id.map(|id| id.to_string()), name: a.name }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistInfo {
    id: String,
    name: String,
    cover_url: Option<String>,
}
impl From<Artist> for ArtistInfo {
    fn from(a: Artist) -> Self {
        Self { id: a.id.to_string(), name: a.name, cover_url: a.cover_uri.as_deref().and_then(safe_cover) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumInfo {
    id: String,
    title: String,
    artists: String,
    cover_url: Option<String>,
}
impl From<Album> for AlbumInfo {
    fn from(a: Album) -> Self {
        Self { id: a.id.to_string(), title: a.title, artists: a.artists, cover_url: a.cover_uri.as_deref().and_then(safe_cover) }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSlice<T> {
    items: Vec<T>,
    page: u32,
    has_next: bool,
}

fn positive_id(id: &str) -> Result<u64, String> {
    if id.is_empty() || id.len() > 20 || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Некорректный ID каталога".into());
    }
    id.parse::<u64>().ok().filter(|n| *n > 0).ok_or("Некорректный ID каталога".into())
}
fn valid_page(page: u32) -> Result<(), String> {
    if page > 10000 { Err("Некорректный номер страницы".into()) } else { Ok(()) }
}
async fn catalogue_client() -> Result<ya_music::Client, String> {
    let token = stored().await?.ok_or("Сначала подключите Яндекс Музыку")?;
    client(&token)
}

#[tauri::command]
pub async fn yandex_track_artists(track_id: String, state: State<'_, YandexState>) -> Result<Vec<ArtistRef>, String> {
    let id = track_key(&track_id)?;
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    Ok(library_request(c.track(id)).await?.artist_refs.into_iter().map(Into::into).collect())
}

#[tauri::command]
pub async fn yandex_artist_search(query: String, page: u32, state: State<'_, YandexState>) -> Result<CatalogSlice<ArtistInfo>, String> {
    let q = query.trim();
    if q.is_empty() || q.chars().count() > 200 || page > ya_music::LAST_SEARCH_PAGE {
        return Err("Некорректный поисковый запрос или номер страницы".into());
    }
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    let result = library_request(c.search(q, SearchScope::Artists, page)).await?;
    let has_next = !result.artists.is_empty() && page < ya_music::LAST_SEARCH_PAGE;
    Ok(CatalogSlice { items: result.artists.into_iter().map(Into::into).collect(), page, has_next })
}

#[tauri::command]
pub async fn yandex_artist_info(artist_id: String, state: State<'_, YandexState>) -> Result<ArtistInfo, String> {
    let id = positive_id(&artist_id)?;
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    let artist = library_request(c.artists(&[id])).await?.into_iter().find(|a| a.id == id)
        .ok_or("Исполнитель не найден")?;
    Ok(artist.into())
}

#[tauri::command]
pub async fn yandex_artist_tracks(artist_id: String, page: u32, state: State<'_, YandexState>) -> Result<CatalogSlice<CatalogTrack>, String> {
    let id = positive_id(&artist_id)?;
    valid_page(page)?;
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    let result = library_request(c.artist_tracks(id, page)).await?;
    let has_next = result.has_next() && page < 10000;
    Ok(CatalogSlice { page: result.page, has_next, items: result.items.into_iter().map(Into::into).collect() })
}

#[tauri::command]
pub async fn yandex_artist_albums(artist_id: String, page: u32, state: State<'_, YandexState>) -> Result<CatalogSlice<AlbumInfo>, String> {
    let id = positive_id(&artist_id)?;
    valid_page(page)?;
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    let result = library_request(c.artist_albums(id, page)).await?;
    let has_next = result.has_next() && page < 10000;
    Ok(CatalogSlice { page: result.page, has_next, items: result.items.into_iter().map(Into::into).collect() })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumPage {
    title: String,
    artists: String,
    cover_url: Option<String>,
    year: Option<u32>,
    tracks: Vec<CatalogTrack>,
}
#[tauri::command]
pub async fn yandex_album_tracks(album_id: String, state: State<'_, YandexState>) -> Result<AlbumPage, String> {
    let id = positive_id(&album_id)?;
    let _guard = state.account.read().await;
    let c = catalogue_client().await?;
    let result = library_request(c.tracklist(TracklistId::Album(id))).await?;
    Ok(AlbumPage { title: result.title, artists: result.subtitle.unwrap_or_default(),
        cover_url: result.cover_uri.as_deref().and_then(safe_cover), year: result.year,
        tracks: result.tracks.into_iter().map(Into::into).collect() })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_ids_are_positive_and_lossless_in_ipc() {
        for bad in ["", "0", "-1", "+1", "1:2", "18446744073709551616"] { assert!(positive_id(bad).is_err()); }
        let id = u64::MAX;
        let a = ArtistRef::from(ya_music::ArtistRef { id: Some(id), name: "Artist".into() });
        assert_eq!(serde_json::to_value(a).unwrap()["id"], id.to_string());
        assert!(valid_page(10001).is_err());
    }
}
