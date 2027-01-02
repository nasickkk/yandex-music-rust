//! Native playback worker. No WebView or network dependencies.
pub mod equalizer;
pub mod gain;
pub mod meter;
mod rate;
use equalizer::{EqControl, Equalizer};
use gain::{Fader, Output};
use meter::{MeterHub, Metered};
use rodio::{Decoder, DeviceSinkBuilder, Player, Source};
use std::{
    fs::File,
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Playing,
    Paused,
    Ended,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub attempt: u64,
    pub phase: Phase,
    pub position: Duration,
    pub played: Duration,
    pub duration: Option<Duration>,
    pub volume: f32,
}

pub enum Command {
    Play {
        attempt: u64,
        path: std::path::PathBuf,
    },
    PlayMemory {
        attempt: u64,
        bytes: Vec<u8>,
    },
    Pause,
    Resume,
    Stop,
    Seek(Duration),
    Volume(f32),
    Status,
}

pub const MAX_MEMORY_AUDIO_BYTES: usize = 24 * 1024 * 1024;

type Response = Result<Snapshot, String>;
type Request = (Command, mpsc::Sender<Response>);

pub type Observer = std::sync::Arc<dyn Fn(Snapshot) + Send + Sync>;
pub struct Engine {
    tx: mpsc::SyncSender<Request>,
}

impl Engine {
    pub fn spawn() -> Result<Self, String> {
        Self::spawn_with_eq(EqControl::default())
    }

    pub fn spawn_with_eq(eq: EqControl) -> Result<Self, String> {
        Self::spawn_with_meter(eq, MeterHub::default())
    }

    pub fn spawn_with_meter(eq: EqControl, meter: MeterHub) -> Result<Self, String> {
        Self::spawn_with_events(eq, meter, None)
    }

    pub fn spawn_with_events(
        eq: EqControl,
        meter: MeterHub,
        observer: Option<Observer>,
    ) -> Result<Self, String> {
        let (tx, rx) = mpsc::sync_channel::<Request>(16);
        let (ready_tx, ready_rx) = mpsc::channel();
        thread::Builder::new()
            .name("native-audio".into())
            .spawn(move || {
                // Device and Player stay on the worker thread for their whole lifetime.
                let device = match DeviceSinkBuilder::open_default_sink() {
                    Ok(d) => d,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e.to_string()));
                        return;
                    }
                };
                let mut player = Player::connect_new(device.mixer());
                let mut fader = Fader::default();
                let mut state = Snapshot {
                    attempt: 0,
                    phase: Phase::Idle,
                    position: Duration::ZERO,
                    duration: None,
                    volume: 1.0,
                    played: Duration::ZERO,
                };
                if ready_tx.send(Ok(())).is_err() {
                    return;
                }
                let mut last_tick = Instant::now();
                let mut last_event = Instant::now();
                loop {
                    // Idle/paused workers block until a real command. During playback
                    // observe the player on this worker, never on the device callback.
                    let observing = observer.is_some() && state.phase == Phase::Playing;
                    let request = if observing {
                        match rx.recv_timeout(
                            Duration::from_millis(300).saturating_sub(last_event.elapsed()),
                        ) {
                            Ok(pair) => Some(pair),
                            Err(mpsc::RecvTimeoutError::Disconnected) => break,
                            Err(mpsc::RecvTimeoutError::Timeout) => None,
                        }
                    } else {
                        match rx.recv() {
                            Ok(pair) => Some(pair),
                            Err(_) => break,
                        }
                    };

                    let elapsed = last_tick.elapsed();
                    if matches!(state.phase, Phase::Playing | Phase::Paused) {
                        let previous = state.position;
                        let was_playing = state.phase == Phase::Playing;
                        if player.empty() {
                            state.phase = Phase::Ended;
                            state.position = state.duration.unwrap_or_else(|| player.get_pos());
                        } else {
                            state.position = player.get_pos();
                        }
                        if was_playing {
                            state.played = state.played.saturating_add(played_delta(
                                previous,
                                state.position,
                                elapsed,
                            ));
                        }
                    }
                    if observing
                        && (state.phase == Phase::Ended
                            || last_event.elapsed() >= Duration::from_millis(300))
                    {
                        if let Some(send) = &observer {
                            send(state.clone())
                        }
                        last_event = Instant::now();
                    }
                    let Some((cmd, reply)) = request else {
                        last_tick = Instant::now();
                        continue;
                    };
                    let result = (|| -> Result<(), String> {
                        match cmd {
                            Command::Play { attempt, .. } | Command::PlayMemory { attempt, .. } => {
                                if attempt <= state.attempt {
                                    return Err("stale playback attempt".into());
                                }
                                // Both sources use one identical render graph. Decode and design the FIR before retiring the old player.
                                let decoder: Box<dyn Source + Send> = match cmd {
                                    Command::Play { path, .. } => Box::new(decode(&path)?),
                                    Command::PlayMemory { bytes, .. } => {
                                        if bytes.is_empty() || bytes.len() > MAX_MEMORY_AUDIO_BYTES
                                        {
                                            return Err("audio buffer outside allowed size".into());
                                        }
                                        Box::new(
                                            Decoder::try_from(std::io::Cursor::new(bytes))
                                                .map_err(|_| {
                                                    "could not decode network audio".to_string()
                                                })?,
                                        )
                                    }
                                    _ => unreachable!(),
                                };
                                let duration = decoder.total_duration();
                                let source =
                                    rate::DeviceRate::new(decoder, device.config().sample_rate());
                                if state.phase == Phase::Playing {
                                    fader.fade_out();
                                }
                                player.stop();
                                player = Player::connect_new(device.mixer());
                                fader = Fader::default();
                                fader.set(state.volume);
                                player.append(Output::new(
                                    Metered::new(
                                        Equalizer::new(source, eq.clone()),
                                        meter.begin(attempt),
                                    ),
                                    fader.clone(),
                                ));
                                state = Snapshot {
                                    attempt,
                                    phase: Phase::Playing,
                                    position: Duration::ZERO,
                                    played: Duration::ZERO,
                                    duration,
                                    volume: state.volume,
                                };
                            }
                            Command::Pause if state.phase == Phase::Playing => {
                                fader.fade_out();
                                player.pause();
                                state.phase = Phase::Paused;
                            }
                            Command::Resume if state.phase == Phase::Paused => {
                                fader.set(state.volume);
                                player.play();
                                state.phase = Phase::Playing;
                            }
                            Command::Pause | Command::Resume => {}
                            Command::Stop => {
                                if state.phase == Phase::Playing {
                                    fader.fade_out();
                                }
                                player.stop();
                                meter.clear();
                                state.phase = Phase::Idle;
                                state.position = Duration::ZERO;
                                state.duration = None;
                            }
                            Command::Seek(pos) => {
                                if !matches!(state.phase, Phase::Playing | Phase::Paused) {
                                    return Err("no active track".into());
                                }
                                if state.duration.is_some_and(|d| pos > d) {
                                    return Err("position exceeds track duration".into());
                                }
                                if state.phase == Phase::Playing {
                                    fader.fade_out();
                                }
                                let seek = player.try_seek(pos);
                                if state.phase == Phase::Playing {
                                    fader.set(state.volume);
                                }
                                seek.map_err(|e| e.to_string())?;
                                state.position = pos;
                            }
                            Command::Volume(v) => {
                                validate_volume(v)?;
                                if state.phase == Phase::Playing {
                                    fader.set(v);
                                }
                                state.volume = v;
                            }
                            Command::Status => {}
                        }
                        Ok(())
                    })()
                    .map(|_| state.clone());
                    last_tick = Instant::now();
                    let _ = reply.send(result);
                }
                player.stop();
            })
            .map_err(|e| e.to_string())?;
        ready_rx.recv().map_err(|e| e.to_string())??;
        Ok(Self { tx })
    }

    /// Synchronous request; UI integration must call this off the UI thread.
    pub fn request(&self, command: Command) -> Response {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send((command, tx))
            .map_err(|_| "audio worker stopped".to_string())?;
        rx.recv().map_err(|_| "audio worker stopped".to_string())?
    }
}

// Count forward progress only, capped by elapsed wall time. Seek commands set the
// position baseline separately. This is a conservative estimate, not device telemetry.
fn played_delta(previous: Duration, current: Duration, elapsed: Duration) -> Duration {
    current.saturating_sub(previous).min(elapsed)
}

fn decode(path: &Path) -> Result<Decoder<std::io::BufReader<File>>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    Decoder::try_from(file).map_err(|e| e.to_string())
}

fn validate_volume(v: f32) -> Result<(), String> {
    if v.is_finite() && (0.0..=1.0).contains(&v) {
        Ok(())
    } else {
        Err("volume must be between 0 and 1".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn wav() -> Vec<u8> {
        let mut b = Vec::new();
        let data_len = 1600u32;
        b.extend(b"RIFF");
        b.extend((36 + data_len).to_le_bytes());
        b.extend(b"WAVEfmt ");
        b.extend(16u32.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(8000u32.to_le_bytes());
        b.extend(16000u32.to_le_bytes());
        b.extend(2u16.to_le_bytes());
        b.extend(16u16.to_le_bytes());
        b.extend(b"data");
        b.extend(data_len.to_le_bytes());
        b.resize(44 + data_len as usize, 0);
        b
    }
    #[test]
    fn played_delta_does_not_count_position_jumps_or_reverse_seek() {
        let s = Duration::from_secs;
        assert_eq!(played_delta(s(10), s(12), s(3)), s(2));
        assert_eq!(played_delta(s(10), s(200), s(1)), s(1));
        assert_eq!(played_delta(s(20), s(5), s(3)), Duration::ZERO);
        assert_eq!(played_delta(s(20), s(20), s(3)), Duration::ZERO);
    }

    #[test]
    fn decode_pcm_wav_without_output_device() {
        let decoder = Decoder::try_from(Cursor::new(wav())).unwrap();
        assert_eq!(decoder.count(), 800);
    }
    #[test]
    fn invalid_audio_is_rejected() {
        assert!(Decoder::try_from(Cursor::new(vec![0u8; 64])).is_err());
    }
    #[test]
    fn volume_rejects_nonfinite_and_out_of_range() {
        for v in [f32::NAN, f32::INFINITY, -0.1, 1.1] {
            assert!(validate_volume(v).is_err());
        }
        for v in [0.0, 0.5, 1.0] {
            assert!(validate_volume(v).is_ok());
        }
    }
}
