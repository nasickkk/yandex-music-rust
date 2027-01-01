use playback_core::{EndReason, Playback, Source};
use std::time::Duration;
use ya_music::WaveFeedback;

#[derive(Default)]
pub struct Delivery {
    attempted: bool,
    acknowledged: bool,
}

fn original_source(p: &Playback) -> bool {
    matches!(&p.source, Source::Yandex { track_id } if track_id == &p.original.track_id)
}

impl Delivery {
    pub fn attempted(&self) -> bool { self.attempted }

    // Mark before network IO: a timeout is ambiguous and must not trigger replay.
    pub fn begin(&mut self, p: &Playback, played: Duration) -> Option<WaveFeedback> {
        if self.attempted || !original_source(p) || played.is_zero() { return None; }
        self.attempted = true;
        Some(WaveFeedback::TrackStarted {
            track_id: p.original.track_id.clone(), batch_id: p.original.batch_id.clone(),
        })
    }

    pub fn acknowledge(&mut self, ok: bool) { self.acknowledged = ok; }

    pub fn terminal(&self, p: &Playback, reason: EndReason, played: Duration) -> Option<WaveFeedback> {
        if !self.acknowledged || !original_source(p) || played.is_zero() { return None; }
        match reason {
            EndReason::Finished => Some(WaveFeedback::TrackFinished {
                track_id: p.original.track_id.clone(), batch_id: p.original.batch_id.clone(), played,
            }),
            EndReason::Skipped => Some(WaveFeedback::TrackSkipped {
                track_id: p.original.track_id.clone(), batch_id: p.original.batch_id.clone(), played,
            }),
            EndReason::Failed => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use playback_core::Recommendation;
    fn playback(source: Source) -> Playback {
        Playback { attempt: 1, original: Recommendation {
            session_id: "session".into(), batch_id: "batch".into(), track_id: "42".into()
        }, source }
    }
    #[test]
    fn external_versions_never_emit_original_listening_events() {
        for source in [Source::Local { path: "version.mp3".into() },
            Source::YouTube { video_id: "abcdefghijk".into() },
            Source::Yandex { track_id: "99".into() }] {
            let p = playback(source);
            let mut d = Delivery::default();
            let elapsed = Duration::from_secs(30);
            assert!(d.begin(&p, elapsed).is_none());
            d.acknowledge(true);
            assert!(d.terminal(&p, EndReason::Finished, elapsed).is_none());
            assert!(d.terminal(&p, EndReason::Skipped, elapsed).is_none());
        }
    }

    #[test]
    fn start_requires_actual_progress_and_is_never_retried() {
        let p = playback(Source::Yandex { track_id: "42".into() });
        let mut d = Delivery::default();
        assert!(d.begin(&p, Duration::ZERO).is_none());
        assert!(!d.attempted());
        assert!(matches!(d.begin(&p, Duration::from_secs(1)),
            Some(WaveFeedback::TrackStarted { track_id, batch_id }) if track_id == "42" && batch_id == "batch"));
        d.acknowledge(false);
        assert!(d.begin(&p, Duration::from_secs(2)).is_none());
        assert!(d.terminal(&p, EndReason::Finished, Duration::from_secs(2)).is_none());
    }

    #[test]
    fn terminal_uses_real_duration_and_original_batch() {
        let p = playback(Source::Yandex { track_id: "42".into() });
        let mut d = Delivery::default();
        let elapsed = Duration::from_millis(1250);
        d.begin(&p, elapsed);
        d.acknowledge(true);
        assert!(matches!(d.terminal(&p, EndReason::Skipped, elapsed),
            Some(WaveFeedback::TrackSkipped { track_id, batch_id, played }) if track_id == "42" && batch_id == "batch" && played == elapsed));
        assert!(matches!(d.terminal(&p, EndReason::Finished, elapsed),
            Some(WaveFeedback::TrackFinished { played, .. }) if played == elapsed));
        assert!(d.terminal(&p, EndReason::Failed, elapsed).is_none());
        assert!(d.terminal(&p, EndReason::Finished, Duration::ZERO).is_none());
    }
}
