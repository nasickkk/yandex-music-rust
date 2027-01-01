//! Source-neutral lifecycle for a visible external player.
use crate::{EndReason, Playback, Source, Wave};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    pub generation: u64,
    pub attempt: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    Ready, Playing, Paused, AutoplayBlocked, Hidden, Ended, Error, Skip, Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    None, ShowManualPlay, Pause, ClosePlayer,
    Advance(EndReason), Fallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Terminal { Advance(EndReason), Fallback }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage { Opening, Ready, Playing, Paused, Closing(Terminal), Done(Terminal) }

pub struct ExternalAttempt {
    ticket: Ticket,
    stage: Stage,
    started: bool,
}

impl ExternalAttempt {
    // Caller must confirm the native engine has stopped BEFORE constructing this.
    pub fn new(generation: u64, playback: &Playback, native_stopped: bool) -> Option<Self> {
        if !native_stopped || !matches!(&playback.source, Source::YouTube { .. }) { return None; }
        Some(Self { ticket: Ticket { generation, attempt: playback.attempt },
            stage: Stage::Opening, started: false })
    }

    pub fn ticket(&self) -> Ticket { self.ticket }

    fn close(&mut self, terminal: Terminal) -> Effect {
        self.stage = Stage::Closing(terminal);
        Effect::ClosePlayer
    }

    // A close acknowledgement must come from the trusted host after teardown,
    // never from an untrusted iframe. Do not start another source before it.
    pub fn event(&mut self, ticket: Ticket, event: Event) -> Effect {
        if ticket != self.ticket { return Effect::None; }
        match (self.stage, event) {
            (Stage::Done(_), _) => Effect::None,
            (Stage::Closing(terminal), Event::Closed) => {
                self.stage = Stage::Done(terminal);
                match terminal {
                    Terminal::Advance(reason) => Effect::Advance(reason),
                    Terminal::Fallback => Effect::Fallback,
                }
            }
            (Stage::Closing(_), _) => Effect::None,
            (_, Event::Error) => self.close(Terminal::Fallback),
            (_, Event::Skip) => self.close(Terminal::Advance(EndReason::Skipped)),
            (Stage::Opening, Event::Ready) => { self.stage = Stage::Ready; Effect::None }
            (Stage::Ready | Stage::Paused | Stage::Playing, Event::Playing) => {
                self.stage = Stage::Playing; self.started = true; Effect::None
            }
            (Stage::Playing, Event::Paused) => { self.stage = Stage::Paused; Effect::None }
            (Stage::Ready | Stage::Paused, Event::AutoplayBlocked) => Effect::ShowManualPlay,
            (Stage::Playing, Event::Hidden) => {
                self.stage = Stage::Paused;
                Effect::Pause
            }
            (Stage::Playing | Stage::Paused, Event::Ended) if self.started =>
                self.close(Terminal::Advance(EndReason::Finished)),
            _ => Effect::None,
        }
    }

    // Apply a terminal effect only to the same core attempt. Session generation
    // must be checked by the owner before passing its current Wave.
    pub fn apply(&self, generation: u64, wave: &mut Wave, effect: Effect) -> bool {
        if generation != self.ticket.generation { return false; }
        let expected = match self.stage {
            Stage::Done(Terminal::Advance(reason)) => Effect::Advance(reason),
            Stage::Done(Terminal::Fallback) => Effect::Fallback,
            _ => return false,
        };
        if effect != expected { return false; }
        match effect {
            Effect::Advance(reason) => wave.finish(self.ticket.attempt, reason).is_some(),
            Effect::Fallback => wave.fallback(self.ticket.attempt).is_some(),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Recommendation;

    fn setup() -> (Wave, Playback, ExternalAttempt) {
        let mut wave = Wave::new("s".into());
        for id in ["1", "2"] {
            wave.enqueue(Recommendation { session_id: "s".into(), batch_id: "b".into(), track_id: id.into() });
        }
        wave.bind("1".into(), Source::YouTube { video_id: "abcdefghijk".into() });
        let play = wave.start_next(|_| true).unwrap();
        assert!(ExternalAttempt::new(1, &play, false).is_none());
        let bridge = ExternalAttempt::new(1, &play, true).unwrap();
        (wave, play, bridge)
    }

    #[test]
    fn completion_waits_for_teardown_and_preserves_original_queue() {
        let (mut wave, original, mut bridge) = setup();
        let t = bridge.ticket();
        assert_eq!(bridge.event(t, Event::Ended), Effect::None);
        bridge.event(t, Event::Ready);
        bridge.event(t, Event::Playing);
        assert_eq!(bridge.event(t, Event::Ended), Effect::ClosePlayer);
        assert!(wave.start_next(|_| true).is_none());
        assert_eq!(bridge.event(t, Event::Ended), Effect::None);
        let done = bridge.event(t, Event::Closed);
        assert!(!bridge.apply(2, &mut wave, done));
        assert!(!bridge.apply(1, &mut wave, Effect::Fallback));
        assert!(bridge.apply(1, &mut wave, done));
        assert!(!bridge.apply(1, &mut wave, done));
        assert_eq!(wave.start_next(|_| true).unwrap().original.track_id, "2");
        assert_eq!(bridge.event(t, Event::Closed), Effect::None);
        assert!(matches!(original.source, Source::YouTube { .. }));
    }

    #[test]
    fn errors_retry_same_recommendation_after_close() {
        let (mut wave, original, mut bridge) = setup();
        let t = bridge.ticket();
        assert_eq!(bridge.event(Ticket { generation: 2, ..t }, Event::Error), Effect::None);
        assert_eq!(bridge.event(t, Event::Error), Effect::ClosePlayer);
        assert_eq!(bridge.event(t, Event::Playing), Effect::None);
        let effect = bridge.event(t, Event::Closed);
        assert_eq!(effect, Effect::Fallback);
        assert!(bridge.apply(1, &mut wave, effect));
        let current = wave.current().unwrap();
        assert_eq!(current.original, original.original);
        assert_ne!(current.attempt, original.attempt);
        assert!(matches!(current.source, Source::Yandex { .. }));
    }

    #[test]
    fn blocked_autoplay_and_visibility_do_not_advance() {
        let (_, _, mut bridge) = setup();
        let t = bridge.ticket();
        bridge.event(t, Event::Ready);
        assert_eq!(bridge.event(t, Event::AutoplayBlocked), Effect::ShowManualPlay);
        bridge.event(t, Event::Playing);
        assert_eq!(bridge.event(t, Event::Hidden), Effect::Pause);
        assert_eq!(bridge.event(t, Event::Skip), Effect::ClosePlayer);
        assert_eq!(bridge.event(t, Event::Closed), Effect::Advance(EndReason::Skipped));
    }
}
