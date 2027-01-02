#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod appearance;
mod audio;
mod feedback;
mod library;
mod network_audio;
mod queue;
mod scanner;
mod sound;
mod store;
mod windows_media;
mod yandex;
mod youtube;
use std::sync::Mutex;
use store::{Replacement, Store};
use tauri::{Manager, State};

type Database = Mutex<Store>;

#[tauri::command]
fn list_replacements(db: State<'_, Database>) -> Result<Vec<Replacement>, String> {
    db.lock().map_err(|e| e.to_string())?.list()
}

#[tauri::command]
fn save_replacement(entry: Replacement, db: State<'_, Database>) -> Result<(), String> {
    db.lock().map_err(|e| e.to_string())?.save(&entry)
}

#[tauri::command]
fn remove_replacement(original_track_id: String, db: State<'_, Database>) -> Result<(), String> {
    db.lock()
        .map_err(|e| e.to_string())?
        .remove(&original_track_id)
}

#[tauri::command]
fn bass_level(attempt: u64, meter: State<'_, native_audio::meter::MeterHub>) -> f32 {
    meter.read(attempt)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            yandex::diagnostics::init(&dir);
            let db = Store::open(&dir.join("library.sqlite3")).map_err(std::io::Error::other)?;
            let mut controller = audio::Controller::default();
            let handle = app.handle().clone();
            controller.observer = Some(std::sync::Arc::new(move |snapshot| {
                use tauri::Emitter;
                let _ =
                    handle.emit_to("main", "audio-progress", audio::AudioStatus::from(snapshot));
            }));
            let settings = db.sound_read().map_err(std::io::Error::other)?;
            controller
                .set_eq(settings.into())
                .map_err(std::io::Error::other)?;
            controller
                .set_volume(db.volume_read().map_err(std::io::Error::other)?)
                .map_err(std::io::Error::other)?;
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = windows_media::init(&window) {
                    eprintln!("SMTC: {e}");
                }
            }
            app.manage(controller.meter());
            app.manage(Mutex::new(db));
            app.manage(std::sync::Arc::new(Mutex::new(controller)));
            app.manage(yandex::YandexState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_replacements,
            save_replacement,
            remove_replacement,
            audio::audio_command,
            audio::cancel_pending_play,
            yandex::yandex_login,
            yandex::yandex_profile,
            yandex::yandex_logout,
            yandex::yandex_search,
            yandex::yandex_wave_start,
            yandex::yandex_wave_more,
            yandex::yandex_wave_pending,
            yandex::yandex_playback_check,
            yandex::yandex_play_track,
            yandex::yandex_wave_next,
            youtube::youtube_check,
            yandex::yandex_wave_external_event,
            yandex::yandex_wave_observe,
            library::library_add,
            library::library_list,
            library::library_favorite,
            library::library_remove,
            library::library_playlists,
            library::library_create_playlist,
            library::library_rename_playlist,
            library::library_delete_playlist,
            library::library_playlist_add,
            library::library_playlist_add_remote,
            library::library_playlist_create_with_track,
            library::library_playlist_move,
            library::library_playlist_remove,
            yandex::vibe::yandex_vibe,
            library::library_save_mix,
            yandex::artists::yandex_track_artists,
            yandex::artists::yandex_artist_search,
            yandex::artists::yandex_artist_info,
            yandex::artists::yandex_artist_tracks,
            yandex::artists::yandex_artist_albums,
            yandex::artists::yandex_album_tracks,
            yandex::library::yandex_liked_ids,
            yandex::library::yandex_liked_page,
            yandex::library::yandex_set_like,
            yandex::library::yandex_own_playlists,
            yandex::library::yandex_playlist_tracks,
            scanner::library_scan_folder,
            queue::queue_read,
            queue::queue_replace,
            queue::queue_select,
            queue::queue_repeat,
            sound::sound_read,
            sound::sound_save,
            sound::sound_volume,
            windows_media::media_publish,
            windows_media::compact_window,
            appearance::appearance_read,
            appearance::appearance_save,
            appearance::appearance_import,
            appearance::appearance_clear,
            appearance::local_cover,
            yandex::covers::yandex_cover,
            yandex::diagnostics::cover_stage,
            bass_level
        ])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Yandex Music++");
}
