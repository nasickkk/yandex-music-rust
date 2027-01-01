#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod store;
mod audio;
mod yandex;
mod feedback;
mod youtube;
mod network_audio;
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
    db.lock().map_err(|e| e.to_string())?.remove(&original_track_id)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = Store::open(&dir.join("library.sqlite3")).map_err(std::io::Error::other)?;
            app.manage(Mutex::new(db));
            app.manage(audio::AudioState::default());
            app.manage(yandex::YandexState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![list_replacements, save_replacement, remove_replacement, audio::audio_command, yandex::yandex_login, yandex::yandex_profile, yandex::yandex_logout, yandex::yandex_search, yandex::yandex_wave_start, yandex::yandex_wave_more, yandex::yandex_playback_check, yandex::yandex_play_track, yandex::yandex_wave_next, youtube::youtube_check, yandex::yandex_wave_external_event, yandex::yandex_wave_observe])
        .run(tauri::generate_context!())
        .expect("Не удалось запустить Yandex Music++");
}
