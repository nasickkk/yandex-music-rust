pub mod external;

use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    Yandex { track_id: String },
    YouTube { video_id: String },
    Local { path: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recommendation {
    pub session_id: String,
    pub batch_id: String,
    pub track_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Playback {
    pub attempt: u64,
    pub original: Recommendation,
    pub source: Source,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason { Finished, Skipped, Failed }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub playback: Playback,
    pub reason: EndReason,
}

impl Outcome {
    // External playback is never reported as a successful Yandex stream.
    pub fn native_yandex(&self) -> bool {
        matches!(&self.playback.source, Source::Yandex { track_id }
            if track_id == &self.playback.original.track_id)
    }
}

#[derive(Default)]
pub struct Wave {
    session_id: String,
    pending: VecDeque<Recommendation>,
    replacements: HashMap<String, Source>,
    active: Option<Playback>,
    generation: u64,
}

impl Wave {
    pub fn new(session_id: String) -> Self {
        Self { session_id, ..Self::default() }
    }

    pub fn enqueue(&mut self, recommendation: Recommendation) -> bool {
        if recommendation.session_id != self.session_id { return false; }
        self.pending.push_back(recommendation);
        true
    }

    // Only explicit user mappings. Never infer equivalence from title alone.
    pub fn bind(&mut self, track_id: String, replacement: Source) {
        self.replacements.insert(track_id, replacement);
    }

    pub fn unbind(&mut self, track_id: &str) {
        self.replacements.remove(track_id);
    }

    pub fn current(&self) -> Option<&Playback> { self.active.as_ref() }

    pub fn start_next(&mut self, available: impl Fn(&Source) -> bool) -> Option<Playback> {
        if self.active.is_some() { return None; }
        let original = self.pending.pop_front()?;
        let source = self.replacements.get(&original.track_id)
            .filter(|s| available(s)).cloned()
            .unwrap_or_else(|| Source::Yandex { track_id: original.track_id.clone() });
        Some(self.activate(original, source))
    }

    fn activate(&mut self, original: Recommendation, source: Source) -> Playback {
        self.generation = self.generation.checked_add(1).expect("attempt counter exhausted");
        let p = Playback { attempt: self.generation, original, source };
        self.active = Some(p.clone());
        p
    }

    // Retry the same recommendation, not the next one. Late callbacks are ignored.
    pub fn fallback(&mut self, attempt: u64) -> Option<Playback> {
        let p = self.active.as_ref()?;
        if p.attempt != attempt { return None; }
        let source = Source::Yandex { track_id: p.original.track_id.clone() };
        if p.source == source { return None; }
        let original = p.original.clone();
        Some(self.activate(original, source))
    }

    pub fn finish(&mut self, attempt: u64, reason: EndReason) -> Option<Outcome> {
        if self.active.as_ref()?.attempt != attempt { return None; }
        Some(Outcome { playback: self.active.take()?, reason })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rec(id: &str) -> Recommendation {
        Recommendation { session_id: "wave".into(), batch_id: "batch".into(), track_id: id.into() }
    }
    fn wave() -> Wave {
        let mut w = Wave::new("wave".into());
        w.enqueue(rec("1"));
        w.enqueue(rec("2"));
        w.bind("1".into(), Source::YouTube { video_id: "example".into() });
        w
    }
    #[test]
    fn replacement_preserves_wave_and_next_track() {
        let mut w = wave();
        let p = w.start_next(|_| true).unwrap();
        assert_eq!(p.original, rec("1"));
        assert!(matches!(p.source, Source::YouTube { .. }));
        assert!(w.start_next(|_| true).is_none());
        let o = w.finish(p.attempt, EndReason::Finished).unwrap();
        assert!(!o.native_yandex());
        assert_eq!(w.start_next(|_| true).unwrap().original, rec("2"));
    }
    #[test]
    fn fallback_does_not_consume_next_or_accept_old_callbacks() {
        let mut w = wave();
        let p = w.start_next(|_| true).unwrap();
        let f = w.fallback(p.attempt).unwrap();
        assert_eq!(f.original, p.original);
        assert!(w.finish(p.attempt, EndReason::Finished).is_none());
        assert!(w.fallback(f.attempt).is_none());
        assert!(w.finish(f.attempt, EndReason::Finished).unwrap().native_yandex());
        assert_eq!(w.start_next(|_| true).unwrap().original.track_id, "2");
    }
    #[test]
    fn local_alternative_preserves_batch_and_continues_same_session() {
        let mut w = Wave::new("wave".into());
        let first = rec("1");
        let mut second = rec("2");
        second.batch_id = "next-batch".into();
        assert!(w.enqueue(first.clone()));
        assert!(w.enqueue(second.clone()));
        w.bind("1".into(), Source::Local { path: "alternative.flac".into() });
        let p = w.start_next(|_| true).unwrap();
        assert_eq!(p.original, first);
        assert!(matches!(p.source, Source::Local { .. }));
        let outcome = w.finish(p.attempt, EndReason::Finished).unwrap();
        assert!(!outcome.native_yandex());
        let next = w.start_next(|_| true).unwrap();
        assert_eq!(next.original, second);
        assert!(w.finish(p.attempt, EndReason::Finished).is_none());
    }
    #[test]
    fn unavailable_mapping_uses_original() {
        let mut w = wave();
        let p = w.start_next(|_| false).unwrap();
        assert_eq!(p.source, Source::Yandex { track_id: "1".into() });
    }
    #[test]
    fn duplicate_end_is_ignored_and_foreign_session_rejected() {
        let mut w = wave();
        let mut r = rec("3");
        r.session_id = "other".into();
        assert!(!w.enqueue(r));
        let p = w.start_next(|_| true).unwrap();
        assert!(w.finish(p.attempt, EndReason::Skipped).is_some());
        assert!(w.finish(p.attempt, EndReason::Finished).is_none());
        let next = w.start_next(|_| true).unwrap();
        assert_eq!(next.original.track_id, "2");
        assert!(w.finish(p.attempt, EndReason::Finished).is_none());
        assert_eq!(w.current(), Some(&next));
    }
}
