use native_audio::{Command, Engine, Phase, Snapshot};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use tauri::State;

#[derive(Default)]
pub struct Controller {
    engine: Option<Engine>,
    attempt: u64,
    remote: bool,
    intent_revision: u64,
}
pub type AudioState = Arc<Mutex<Controller>>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    Play { path: String },
    Pause, Resume, Stop, Status,
    Seek { seconds: f64 },
    Volume { value: f32 },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub(crate) attempt: u64,
    pub(crate) phase: &'static str,
    position: f64,
    duration: Option<f64>,
    volume: f32,
}

impl From<Snapshot> for AudioStatus {
    fn from(s: Snapshot) -> Self {
        Self {
            attempt: s.attempt,
            phase: match s.phase {
                Phase::Idle => "idle", Phase::Playing => "playing",
                Phase::Paused => "paused", Phase::Ended => "ended",
            },
            position: s.position.as_secs_f64(),
            duration: s.duration.map(|d| d.as_secs_f64()),
            volume: s.volume,
        }
    }
}

impl Controller {
    pub(crate) fn intent_revision(&self) -> u64 { self.intent_revision }

    pub(crate) fn play_wave_local(&mut self, path: String) -> Result<AudioStatus, String> {
        let status = self.execute(Action::Play { path })?;
        // A local alternative still belongs to the account's radio session.
        self.remote = true;
        Ok(status)
    }

    pub(crate) fn play_memory(&mut self, bytes: Vec<u8>) -> Result<AudioStatus, String> {
        if self.engine.is_none() { self.engine = Some(Engine::spawn()?); }
        self.attempt = self.attempt.checked_add(1).ok_or("Слишком много попыток")?;
        let result = self.engine.as_ref().ok_or("Аудиодвижок недоступен")?
            .request(Command::PlayMemory { attempt: self.attempt, bytes })?;
        self.remote = true;
        Ok(result.into())
    }

    pub(crate) fn stop_remote(&mut self) -> Result<(), String> {
        if self.remote { self.execute(Action::Stop)?; }
        Ok(())
    }

    pub(crate) fn execute(&mut self, action: Action) -> Result<AudioStatus, String> {
        let cmd = match action {
            Action::Play { path } => {
                let path = PathBuf::from(path);
                if !path.is_absolute() || !path.is_file() {
                    return Err("Выбранный аудиофайл недоступен".into());
                }
                if self.engine.is_none() {
                    self.engine = Some(Engine::spawn()?);
                }
                self.attempt = self.attempt.checked_add(1).ok_or("Слишком много попыток")?;
                Command::Play { attempt: self.attempt, path }
            }
            Action::Status | Action::Stop if self.engine.is_none() => {
                return Ok(AudioStatus { attempt: 0, phase: "idle",
                    position: 0.0, duration: None, volume: 1.0 });
            }
            Action::Status => Command::Status,
            Action::Pause => Command::Pause,
            Action::Resume => Command::Resume,
            Action::Stop => Command::Stop,
            Action::Seek { seconds } => {
                let pos = Duration::try_from_secs_f64(seconds)
                    .map_err(|_| "Некорректная позиция")?;
                Command::Seek(pos)
            }
            Action::Volume { value } => Command::Volume(value),
        };
        let local = matches!(&cmd, Command::Play { .. });
        let stop = matches!(&cmd, Command::Stop);
        let engine = self.engine.as_ref().ok_or("Сначала выберите трек")?;
        let result = engine.request(cmd)?;
        if local || stop { self.remote = false; }
        Ok(result.into())
    }
}

#[tauri::command]
pub async fn audio_command(action: Action, state: State<'_, AudioState>) -> Result<AudioStatus, String> {
    let controller = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut controller = controller.lock().map_err(|e| e.to_string())?;
        if matches!(&action, Action::Play { .. } | Action::Stop) {
            controller.intent_revision = controller.intent_revision.checked_add(1)
                .ok_or("Слишком много команд воспроизведения")?;
        }
        controller.execute(action)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn idle_status_does_not_open_audio_device() {
        let mut c = Controller::default();
        assert_eq!(c.execute(Action::Status).unwrap().phase, "idle");
        assert!(c.engine.is_none());
    }
    #[test]
    fn invalid_seek_is_rejected_without_device() {
        let mut c = Controller::default();
        assert!(c.execute(Action::Seek { seconds: f64::NAN }).is_err());
        assert!(c.engine.is_none());
    }
}
