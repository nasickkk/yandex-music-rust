use native_audio::{
    equalizer::{EqConfig, EqControl},
    Command, Engine, Phase, Snapshot,
};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;

#[derive(Default)]
pub struct Controller {
    engine: Option<Engine>,
    pub(crate) observer: Option<native_audio::Observer>,
    cancel: Option<tokio::sync::oneshot::Sender<()>>,
    eq: EqControl,
    meter: native_audio::meter::MeterHub,
    saved_volume: Option<f32>,
    attempt: u64,
    remote: bool,
    intent_revision: u64,
    external: Option<playback_core::external::Ticket>,
}
pub type AudioState = Arc<Mutex<Controller>>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    Play { path: String },
    Pause,
    Resume,
    Stop,
    Status,
    Seek { seconds: f64 },
    Volume { value: f32 },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub(crate) attempt: u64,
    pub(crate) phase: &'static str,
    position: f64,
    #[serde(skip)]
    pub(crate) played: Duration,
    duration: Option<f64>,
    volume: f32,
}

impl From<Snapshot> for AudioStatus {
    fn from(s: Snapshot) -> Self {
        Self {
            attempt: s.attempt,
            phase: match s.phase {
                Phase::Idle => "idle",
                Phase::Playing => "playing",
                Phase::Paused => "paused",
                Phase::Ended => "ended",
            },
            position: s.position.as_secs_f64(),
            played: s.played,
            duration: s.duration.map(|d| d.as_secs_f64()),
            volume: s.volume,
        }
    }
}

impl Controller {
    pub(crate) fn set_volume(&mut self, value: f32) -> Result<AudioStatus, String> {
        if !value.is_finite() || !(0.0..=1.0).contains(&value) {
            return Err("Некорректная громкость".into());
        }
        if self.external.is_some() {
            return Err("Громкость YouTube регулируется в видеоплеере".into());
        }
        let status = if let Some(engine) = &self.engine {
            engine.request(Command::Volume(value))?.into()
        } else {
            AudioStatus {
                attempt: 0,
                phase: "idle",
                position: 0.0,
                played: Duration::ZERO,
                duration: None,
                volume: value,
            }
        };
        self.saved_volume = Some(value);
        Ok(status)
    }

    pub(crate) fn meter(&self) -> native_audio::meter::MeterHub {
        self.meter.clone()
    }

    fn ensure_engine(&mut self) -> Result<(), String> {
        if self.engine.is_none() {
            let engine = Engine::spawn_with_events(
                self.eq.clone(),
                self.meter.clone(),
                self.observer.clone(),
            )?;
            engine.request(Command::Volume(self.saved_volume.unwrap_or(1.0)))?;
            self.engine = Some(engine);
        }
        Ok(())
    }

    pub(crate) fn eq_control(&self) -> EqControl {
        self.eq.clone()
    }
    pub(crate) fn set_eq(&self, config: EqConfig) -> Result<(), String> {
        self.eq.set(config)
    }

    pub(crate) fn reserve_external(
        &mut self,
        ticket: playback_core::external::Ticket,
        revision: u64,
    ) -> Result<AudioStatus, String> {
        if self.external.is_some() || self.intent_revision != revision {
            return Err("Другой источник уже занят".into());
        }
        let status = self.execute(Action::Stop)?;
        self.external = Some(ticket);
        Ok(status)
    }
    pub(crate) fn release_external(
        &mut self,
        ticket: playback_core::external::Ticket,
    ) -> Result<(), String> {
        if self.external != Some(ticket) {
            return Err("Устаревший внешний источник".into());
        }
        self.external = None;
        Ok(())
    }
    pub(crate) fn invalidate(&mut self) -> Result<u64, String> {
        if self.external.is_some() {
            return Err("Сначала закройте YouTube-плеер".into());
        }
        self.intent_revision = self
            .intent_revision
            .checked_add(1)
            .ok_or("Слишком много команд воспроизведения")?;
        if let Some(cancel) = self.cancel.take() {
            let _ = cancel.send(());
        }
        Ok(self.intent_revision)
    }
    pub(crate) fn network_intent(
        &mut self,
    ) -> Result<(u64, tokio::sync::oneshot::Receiver<()>), String> {
        let generation = self.invalidate()?;
        let (send, recv) = tokio::sync::oneshot::channel();
        self.cancel = Some(send);
        Ok((generation, recv))
    }
    pub(crate) fn intent_revision(&self) -> u64 {
        self.intent_revision
    }

    pub(crate) fn play_wave_local(&mut self, path: String) -> Result<AudioStatus, String> {
        let status = self.execute(Action::Play { path })?;
        // A local alternative still belongs to the account's radio session.
        self.remote = true;
        Ok(status)
    }

    pub(crate) fn play_memory(&mut self, bytes: Vec<u8>) -> Result<AudioStatus, String> {
        if self.external.is_some() {
            return Err("Сначала закройте YouTube-плеер".into());
        }
        self.ensure_engine()?;
        self.attempt = self.attempt.checked_add(1).ok_or("Слишком много попыток")?;
        let result = self
            .engine
            .as_ref()
            .ok_or("Аудиодвижок недоступен")?
            .request(Command::PlayMemory {
                attempt: self.attempt,
                bytes,
            })?;
        self.remote = true;
        Ok(result.into())
    }

    pub(crate) fn stop_remote(&mut self) -> Result<(), String> {
        if self.external.is_some() {
            return Err("Сначала закройте YouTube-плеер".into());
        }
        if self.remote {
            self.execute(Action::Stop)?;
        }
        Ok(())
    }

    pub(crate) fn execute(&mut self, action: Action) -> Result<AudioStatus, String> {
        if self.external.is_some() && !matches!(&action, Action::Status) {
            return Err("Сначала закройте YouTube-плеер".into());
        }
        let cmd = match action {
            Action::Play { path } => {
                let path = PathBuf::from(path);
                if !path.is_absolute() || !path.is_file() {
                    return Err("Выбранный аудиофайл недоступен".into());
                }
                self.ensure_engine()?;
                self.attempt = self.attempt.checked_add(1).ok_or("Слишком много попыток")?;
                Command::Play {
                    attempt: self.attempt,
                    path,
                }
            }
            Action::Status | Action::Stop if self.engine.is_none() => {
                return Ok(AudioStatus {
                    attempt: 0,
                    phase: "idle",
                    position: 0.0,
                    played: Duration::ZERO,
                    duration: None,
                    volume: self.saved_volume.unwrap_or(1.0),
                });
            }
            Action::Status => Command::Status,
            Action::Pause => Command::Pause,
            Action::Resume => Command::Resume,
            Action::Stop => Command::Stop,
            Action::Seek { seconds } => {
                let pos =
                    Duration::try_from_secs_f64(seconds).map_err(|_| "Некорректная позиция")?;
                Command::Seek(pos)
            }
            Action::Volume { value } => return self.set_volume(value),
        };
        let local = matches!(&cmd, Command::Play { .. });
        let stop = matches!(&cmd, Command::Stop);
        let engine = self.engine.as_ref().ok_or("Сначала выберите трек")?;
        let result = engine.request(cmd)?;
        if local || stop {
            self.remote = false;
        }
        Ok(result.into())
    }
}

#[tauri::command]
pub async fn audio_command(
    action: Action,
    state: State<'_, AudioState>,
) -> Result<AudioStatus, String> {
    let controller = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut controller = controller.lock().map_err(|e| e.to_string())?;
        if controller.external.is_some() && !matches!(&action, Action::Status) {
            return Err("Сначала закройте YouTube-плеер".into());
        }
        if matches!(&action, Action::Play { .. } | Action::Stop) {
            controller.invalidate()?;
        }
        controller.execute(action)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cancel_pending_play(state: State<'_, AudioState>) -> Result<(), String> {
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state
            .lock()
            .map_err(|_| "Ошибка аудиодвижка")?
            .invalidate()
            .map(|_| ())
    })
    .await
    .map_err(|_| "Ошибка отмены воспроизведения")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn newer_intents_cancel_only_older_downloads() {
        let mut c = Controller::default();
        let (first, mut a) = c.network_intent().unwrap();
        let (second, mut b) = c.network_intent().unwrap();
        assert_ne!(first, second);
        assert!(a.try_recv().is_ok());
        assert!(b.try_recv().is_err());
        assert_eq!(second, c.intent_revision());
        c.invalidate().unwrap();
        assert!(b.try_recv().is_ok());
        assert!(c.engine.is_none());
    }
    #[test]
    fn external_lease_blocks_native_controls_until_matching_release() {
        let mut c = Controller::default();
        let ticket = playback_core::external::Ticket {
            generation: 1,
            attempt: 2,
        };
        assert_eq!(c.reserve_external(ticket, 0).unwrap().phase, "idle");
        assert!(c.execute(Action::Stop).is_err());
        assert!(c.play_memory(vec![0]).is_err());
        assert!(c
            .release_external(playback_core::external::Ticket {
                generation: 2,
                attempt: 2
            })
            .is_err());
        assert!(c.stop_remote().is_err());
        c.release_external(ticket).unwrap();
        assert!(c.execute(Action::Stop).is_ok());
    }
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
