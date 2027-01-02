//! Fuse five real catalog rankings. No audio or user credentials enter the scorer.
use super::{library_client, library_request, stations::track_key, CatalogTrack, YandexState};
use std::collections::{BTreeMap, HashSet};
use tauri::State;
use ya_music::Track;

fn normalized(s: &str) -> String {
    s.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn recording(t: &Track) -> (String, String) {
    (normalized(&t.artists), normalized(&t.title))
}
fn artist(t: &Track) -> String {
    t.artist_refs
        .iter()
        .find_map(|r| r.id)
        .map(|id| format!("#{id}"))
        .unwrap_or_else(|| normalized(&t.artists))
}
fn affinity(t: &Track, seed: &Track) -> f64 {
    let genre = t.genre_id.is_some() && t.genre_id == seed.genre_id;
    let shared = t
        .artist_refs
        .iter()
        .filter_map(|r| r.id)
        .any(|id| seed.artist_refs.iter().any(|r| r.id == Some(id)))
        || (!t.artists.is_empty() && t.artists.eq_ignore_ascii_case(&seed.artists));
    let length = match (t.duration, seed.duration) {
        (Some(a), Some(b)) if !a.is_zero() && !b.is_zero() => {
            a.min(b).as_secs_f64() / a.max(b).as_secs_f64()
        }
        _ => 0.0,
    };
    (if genre { 0.25 } else { 0.0 }) + (if shared { 0.15 } else { 0.0 }) + 0.06 * length
}
struct Candidate {
    track: Track,
    artist: String,
    recording: (String, String),
    scores: [f64; 5],
}
fn rank(
    seeds: &[Track],
    lists: [Vec<Track>; 5],
    excluded: &HashSet<String>,
    limit: usize,
) -> Vec<Track> {
    let mut seen: HashSet<_> = seeds.iter().map(recording).collect();
    let mut pool = BTreeMap::new();
    for (i, list) in lists.into_iter().enumerate() {
        for (index, t) in list.into_iter().take(100).enumerate() {
            let Ok(key) = track_key(&t.id) else { continue };
            if excluded.contains(key) || t.title.trim().is_empty() || seen.contains(&recording(&t))
            {
                continue;
            }
            // Reciprocal rank fusion with a metadata bonus. Each list has a
            // single vote per track, even for multiple releases of the same ID.
            let score = (1.0 + affinity(&t, &seeds[i])) * 15.0 / (15 + index) as f64;
            let c = pool.entry(key.to_string()).or_insert_with(|| Candidate {
                artist: artist(&t),
                recording: recording(&t),
                track: t,
                scores: [0.; 5],
            });
            c.scores[i] = c.scores[i].max(score);
        }
    }
    let mut pool: Vec<_> = pool.into_values().collect();
    let mut out: Vec<Track> = Vec::new();
    let mut exposure = [0.0; 5];
    let mut artists: Vec<String> = Vec::new();
    while out.len() < limit && !pool.is_empty() {
        // Diminishing returns for overrepresented seeds, artists and albums.
        let utility = |c: &Candidate| {
            let support: f64 = c
                .scores
                .iter()
                .zip(exposure)
                .map(|(score, used)| score / (1.0 + 0.35 * used))
                .sum();
            let repetitions = artists.iter().filter(|a| **a == c.artist).count();
            let adjacent = !c.artist.is_empty() && artists.last() == Some(&c.artist);
            let album =
                c.track.album_id.is_some() && out.iter().any(|t| t.album_id == c.track.album_id);
            support
                / (1.
                    + 0.5 * repetitions as f64
                    + if adjacent { 1.5 } else { 0. }
                    + if album { 0.6 } else { 0. })
        };
        let Some((best, _)) = pool
            .iter()
            .enumerate()
            .max_by(|(_, a), (_, b)| utility(a).total_cmp(&utility(b)))
        else {
            break;
        };
        let item = pool.swap_remove(best);
        if !seen.insert(item.recording) {
            continue;
        }
        let votes = item.scores.iter().filter(|s| **s > 0.).count() as f64;
        for (used, score) in exposure.iter_mut().zip(item.scores) {
            if score > 0. {
                *used += 1. / votes;
            }
        }
        artists.push(item.artist);
        out.push(item.track);
    }
    out
}

fn validated(ids: Vec<String>, count: usize) -> Result<[String; 5], String> {
    if ids.len() != 5 || !(10..=50).contains(&count) {
        return Err("Выберите пять треков и длину от 10 до 50".into());
    }
    let mut keys = HashSet::new();
    for id in &ids {
        keys.insert(track_key(id)?);
    }
    if keys.len() != 5 {
        return Err("Выберите пять разных треков".into());
    }
    Ok(std::array::from_fn(|i| {
        ids[i].split(':').next().unwrap().to_owned()
    }))
}

#[tauri::command]
pub async fn yandex_vibe(
    ids: Vec<String>,
    count: usize,
    exclude_liked: bool,
    state: State<'_, YandexState>,
) -> Result<Vec<CatalogTrack>, String> {
    static RUN: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let ids = validated(ids, count)?;
    let _run = RUN.try_acquire().map_err(|_| "Подборка уже создаётся")?;
    let _account = state.account.read().await;
    let c = library_client().await?;
    let liked: HashSet<_> = library_request(c.liked_track_ids())
        .await?
        .iter()
        .filter_map(|id| track_key(id).ok().map(str::to_owned))
        .collect();
    if !ids.iter().all(|id| liked.contains(id)) {
        return Err("Избранное изменилось. Обновите список и выберите пять треков.".into());
    }
    let seeds = library_request(c.tracks(&ids)).await?;
    if seeds.len() != 5 || seeds.iter().zip(&ids).any(|(t, id)| &t.id != id) {
        return Err("Метаданные одного из выбранных треков недоступны".into());
    }
    let similar = |i: usize| library_request(c.similar_tracks(&ids[i]));
    let (a, b, c, d, e) =
        tokio::try_join!(similar(0), similar(1), similar(2), similar(3), similar(4))?;
    let excluded = if exclude_liked {
        liked
    } else {
        ids.into_iter().collect()
    };
    let result = rank(&seeds, [a, b, c, d, e], &excluded, count);
    if result.is_empty() {
        return Err("У Яндекса нет подходящих рекомендаций. Измените выбор или фильтр.".into());
    }
    Ok(result.into_iter().map(Into::into).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn song(id: &str, title: &str) -> Track {
        Track {
            id: id.into(),
            title: title.into(),
            artists: "A".into(),
            artist_refs: vec![],
            cover_uri: None,
            duration: None,
            album_id: None,
            album_title: None,
            genre_id: None,
        }
    }
    #[test]
    fn enforces_five_distinct_catalog_ids_and_bounded_size() {
        let ids = |last: &str| ["1", "2", "3", "4", last].map(str::to_string).to_vec();
        assert!(validated(ids("1:99"), 10).is_err());
        assert!(validated(ids("5"), 51).is_err());
        assert_eq!(validated(ids("5:10"), 20).unwrap()[4], "5");
    }
    #[test]
    fn shared_candidates_win_and_reissues_seeds_likes_are_removed() {
        let seeds = vec![song("1", "Seed"); 5];
        let mut lists: [Vec<Track>; 5] = Default::default();
        lists[0] = vec![
            song("2", "Rare"),
            song("3", "Shared"),
            song("4", "Liked"),
            song("5", " SEED "),
            song("2:6", "Rare"),
        ];
        lists[1] = vec![song("3", "Shared"), song("7", "shared")];
        let out = rank(&seeds, lists, &HashSet::from(["4".into()]), 50);
        assert_eq!(
            out.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            ["3", "2"]
        );
    }
    #[test]
    fn metadata_breaks_ties_and_repeated_artists_are_spaced() {
        let mut seed = song("1", "seed");
        seed.genre_id = Some("rock".into());
        let mut one = song("2", "one");
        one.genre_id = seed.genre_id.clone();
        let mut other = song("4", "other");
        other.artists = "B".into();
        let lists = [
            vec![song("3", "two"), one, other],
            vec![],
            vec![],
            vec![],
            vec![],
        ];
        let out = rank(&vec![seed; 5], lists, &HashSet::new(), 2);
        assert_eq!(out[0].id, "2");
        assert_eq!(out[1].id, "4");
    }
}
