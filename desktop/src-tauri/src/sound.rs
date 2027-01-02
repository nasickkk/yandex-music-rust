use crate::{audio::AudioState, store::Store};
use native_audio::equalizer::EqConfig;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SoundSettings {
    enabled: bool,
    gains: [i8; 5],
}
impl From<SoundSettings> for EqConfig {
    fn from(s: SoundSettings) -> Self {
        Self {
            enabled: s.enabled,
            gains: s.gains,
        }
    }
}
impl Store {
    pub(crate) fn volume_read(&self) -> Result<f32, String> {
        self.0
            .query_row(
                "SELECT volume FROM sound_settings WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }
    pub(crate) fn sound_read(&self) -> Result<SoundSettings, String> {
        let s=self.0.query_row("SELECT enabled,band0,band1,band2,band3,band4 FROM sound_settings WHERE singleton=1",[],|r|
            Ok(SoundSettings{enabled:r.get(0)?,gains:[r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?]})).map_err(|e|e.to_string())?;
        EqConfig::from(s).validate()?;
        Ok(s)
    }
    fn sound_write(&self, s: SoundSettings) -> Result<(), String> {
        EqConfig::from(s).validate()?;
        self.0.execute("UPDATE sound_settings SET enabled=?1,band0=?2,band1=?3,band2=?4,band3=?5,band4=?6 WHERE singleton=1",
            rusqlite::params![s.enabled,s.gains[0],s.gains[1],s.gains[2],s.gains[3],s.gains[4]]).map_err(|e|e.to_string())?;
        Ok(())
    }
}
#[tauri::command]
pub fn sound_read(db: State<'_, Mutex<Store>>) -> Result<SoundSettings, String> {
    db.lock().map_err(|_| "Ошибка базы данных")?.sound_read()
}
#[tauri::command]
pub async fn sound_save(
    settings: SoundSettings,
    db: State<'_, Mutex<Store>>,
    audio: State<'_, AudioState>,
) -> Result<SoundSettings, String> {
    let config = EqConfig::from(settings).validate()?;
    let control = audio.lock().map_err(|_| "Ошибка аудиодвижка")?.eq_control();
    let db = db.lock().map_err(|_| "Ошибка базы данных")?;
    db.sound_write(settings)?;
    control.set(config)?;
    Ok(settings)
}
#[tauri::command]
pub async fn sound_volume(
    value: f32,
    persist: Option<bool>,
    app: tauri::AppHandle,
) -> Result<crate::audio::AudioStatus, String> {
    use tauri::Manager;
    if !value.is_finite() || !(0.0..=1.0).contains(&value) {
        return Err("Некорректная громкость".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let audio = app.state::<AudioState>();
        let status = audio
            .lock()
            .map_err(|_| "Ошибка аудиодвижка")?
            .set_volume(value)?;
        if persist.unwrap_or(true) {
            let db = app.state::<Mutex<Store>>();
            db.lock()
                .map_err(|_| "Ошибка базы данных")?
                .0
                .execute(
                    "UPDATE sound_settings SET volume=?1 WHERE singleton=1 AND volume<>?1",
                    [value],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(status)
    })
    .await
    .map_err(|_| "Ошибка сохранения громкости".to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn volume_persists_without_audio_device() {
        let db = Store::init(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(db.volume_read().unwrap(), 1.0);
        db.0.execute(
            "UPDATE sound_settings SET volume=0.25 WHERE singleton=1",
            [],
        )
        .unwrap();
        assert_eq!(db.volume_read().unwrap(), 0.25);
        let mut controller = crate::audio::Controller::default();
        assert!(controller.set_volume(db.volume_read().unwrap()).is_ok());
        assert!(controller.set_volume(f32::NAN).is_err());
        assert!(db
            .0
            .execute("UPDATE sound_settings SET volume=1.5 WHERE singleton=1", [])
            .is_err());
    }
    #[test]
    fn settings_roundtrip_and_validation() {
        let db = Store::init(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let initial = db.sound_read().unwrap();
        assert_eq!(
            initial,
            SoundSettings {
                enabled: false,
                gains: [0; 5]
            }
        );
        let next = SoundSettings {
            enabled: true,
            gains: [6, -2, 0, 3, -4],
        };
        db.sound_write(next).unwrap();
        assert_eq!(db.sound_read().unwrap(), next);
        assert!(db
            .sound_write(SoundSettings {
                enabled: true,
                gains: [13; 5]
            })
            .is_err());
        assert_eq!(db.sound_read().unwrap(), next);
    }
}
