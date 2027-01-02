use rodio::{source::SeekError, ChannelCount, Sample, SampleRate, Source};
use std::{
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

#[derive(Clone, Default)]
pub struct MeterHub(Arc<Mutex<Option<(u64, Arc<AtomicU32>)>>>);
impl MeterHub {
    pub fn begin(&self, attempt: u64) -> Arc<AtomicU32> {
        let value = Arc::new(AtomicU32::new(0));
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some((attempt, value.clone()));
        }
        value
    }
    pub fn clear(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }
    pub fn read(&self, attempt: u64) -> f32 {
        self.0
            .lock()
            .ok()
            .and_then(|slot| {
                slot.as_ref()
                    .filter(|(id, _)| *id == attempt)
                    .map(|(_, value)| f32::from_bits(value.load(Ordering::Relaxed)))
            })
            .unwrap_or(0.)
    }
}

const MAX_CHANNELS: usize = 32;
// Two Butterworth sections per channel. This is a measurement branch:
// never return the filtered signal to the player.
#[derive(Clone, Copy, Default)]
struct Coeff {
    b0: f64,
    b1: f64,
    a1: f64,
    a2: f64,
}
impl Coeff {
    fn new(rate: u32, cutoff: f64, high_pass: bool) -> Self {
        let w = std::f64::consts::TAU * (cutoff / rate as f64).min(0.45);
        let norm = 1. / (1. + w.sin() * std::f64::consts::FRAC_1_SQRT_2);
        let sign = if high_pass { -1. } else { 1. };
        let b0 = (1. - sign * w.cos()) * 0.5 * norm;
        Self {
            b0,
            b1: 2. * sign * b0,
            a1: -2. * w.cos() * norm,
            a2: 2. * norm - 1.,
        }
    }
    fn filter(self, state: &mut [f64; 2], sample: f64) -> f64 {
        let y = sample * self.b0 + state[0];
        state[0] = sample * self.b1 - self.a1 * y + state[1];
        state[1] = sample * self.b0 - self.a2 * y;
        y
    }
}
#[derive(Clone, Copy, Default)]
struct Band {
    low: [f64; 2],
    high: [f64; 2],
}

#[derive(Default)]
struct Onsets {
    bed: f32,
    previous: f32,
    hold: f32,
    cooldown: u8,
}
impl Onsets {
    // One point per 10 ms. Detect a sudden rise over both the immediately
    // preceding window and the recent floor. Suppress double triggers.
    fn update(&mut self, level: f32) -> f32 {
        self.hold *= 0.88;
        self.cooldown = self.cooldown.saturating_sub(1);
        if self.cooldown == 0
            && level > 0.015
            && level > 1.8 * self.bed
            && level > 1.45 * self.previous
        {
            self.hold = level;
            self.cooldown = 14;
        }
        self.bed += (level - self.bed) * 0.055;
        self.previous = level;
        (level + 0.35 * self.hold).min(1.)
    }
}
pub struct Metered<S> {
    inner: S,
    value: Arc<AtomicU32>,
    bands: [Band; MAX_CHANNELS],
    rate: u32,
    channels: usize,
    channel: usize,
    low: Coeff,
    high: Coeff,
    onsets: Onsets,
    sum: f32,
    count: u32,
    window: u32,
}
impl<S: Source> Metered<S> {
    pub fn new(inner: S, value: Arc<AtomicU32>) -> Self {
        Self {
            inner,
            value,
            bands: [Band::default(); MAX_CHANNELS],
            rate: 0,
            channels: 0,
            channel: 0,
            low: Coeff::default(),
            high: Coeff::default(),
            onsets: Onsets::default(),
            sum: 0.,
            count: 0,
            window: 1,
        }
    }
    fn reset(&mut self) {
        self.onsets = Onsets::default();
        self.bands = [Band::default(); MAX_CHANNELS];
        self.channel = 0;
        self.sum = 0.;
        self.count = 0;
        self.value.store(0, Ordering::Relaxed);
    }
    fn refresh(&mut self) {
        let rate = self.inner.sample_rate().get();
        let channels = self.inner.channels().get() as usize;
        if rate == self.rate && channels == self.channels {
            return;
        }
        self.reset();
        self.rate = rate;
        self.channels = channels;
        self.low = Coeff::new(rate, 140., false);
        self.high = Coeff::new(rate, 27., true);
        self.window = (rate / 100).max(1).saturating_mul(channels as u32);
    }
}
impl<S: Source> Iterator for Metered<S> {
    type Item = Sample;
    fn next(&mut self) -> Option<Sample> {
        if self.channel == 0 {
            self.refresh();
        }
        let Some(raw) = self.inner.next() else {
            self.value.store(0, Ordering::Relaxed);
            return None;
        };
        if self.channels > MAX_CHANNELS {
            return Some(raw);
        }
        let b = &mut self.bands[self.channel];
        let x = if raw.is_finite() {
            raw.clamp(-1., 1.)
        } else {
            0.
        };
        let low = self.low.filter(&mut b.low, x as f64);
        let bass = self.high.filter(&mut b.high, low) as f32;
        self.sum += bass * bass;
        self.count += 1;
        self.channel = (self.channel + 1) % self.channels.max(1);
        if self.count >= self.window {
            let level = (self.sum / self.count as f32).sqrt().clamp(0., 1.);
            self.value
                .store(self.onsets.update(level).to_bits(), Ordering::Relaxed);
            self.sum = 0.;
            self.count = 0;
        }
        Some(raw)
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.inner.size_hint()
    }
}
impl<S: Source> Source for Metered<S> {
    fn current_span_len(&self) -> Option<usize> {
        self.inner.current_span_len()
    }
    fn channels(&self) -> ChannelCount {
        self.inner.channels()
    }
    fn sample_rate(&self) -> SampleRate {
        self.inner.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.inner.try_seek(pos)?;
        self.reset();
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    fn level(freq: f32) -> f32 {
        let hub = MeterHub::default();
        let v = hub.begin(1);
        let data: Vec<Sample> = (0..48000)
            .map(|i| (2. * std::f32::consts::PI * freq * i as f32 / 48000.).sin() * 0.8)
            .collect();
        let source = SamplesBuffer::new(
            ChannelCount::new(1).unwrap(),
            SampleRate::new(48000).unwrap(),
            data.clone(),
        );
        let measured: Vec<_> = Metered::new(source, v).take(data.len()).collect();
        assert_eq!(measured, data);
        hub.read(1)
    }
    #[test]
    fn rejects_dc_and_midrange_preserving_bass() {
        assert!(level(2.) < 0.01);
        assert!(level(500.) < 0.06);
        assert!(level(70.) > 0.4);
    }
    #[test]
    fn attack_does_not_repeat_on_a_sustained_note() {
        let mut detector = Onsets::default();
        for _ in 0..50 {
            detector.update(0.01);
        }
        assert!(detector.update(0.4) > 0.5);
        for _ in 0..60 {
            detector.update(0.4);
        }
        assert!(detector.update(0.4) < 0.401);
        for _ in 0..50 {
            detector.update(0.);
        }
        assert!(detector.update(0.4) > 0.5);
    }
    #[test]
    fn bass_dominates_high_frequency() {
        assert!(level(70.) > level(4000.) * 8.);
    }
    #[test]
    fn old_attempt_cannot_change_new_meter() {
        let hub = MeterHub::default();
        let old = hub.begin(1);
        let new = hub.begin(2);
        old.store(0.9f32.to_bits(), Ordering::Relaxed);
        new.store(0.2f32.to_bits(), Ordering::Relaxed);
        assert_eq!(hub.read(1), 0.);
        assert_eq!(hub.read(2), 0.2);
        hub.clear();
        assert_eq!(hub.read(2), 0.);
    }
}
