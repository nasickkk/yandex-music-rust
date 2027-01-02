use rodio::{source::SeekError, ChannelCount, Sample, SampleRate, Source};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

/// Slider space -> linear amplitude. Exact endpoints, about -60 dB at 10%
/// and -30 dB at 50%. The stored slider value is never converted twice.
pub fn amplitude(position: f32) -> f32 {
    if !position.is_finite() {
        return 0.;
    }
    ((10f32.powf(3. * position.clamp(0., 1.)) - 1.) / 999.).clamp(0., 1.)
}
#[derive(Clone, Default)]
pub(crate) struct Fader {
    target: Arc<AtomicU32>,
    silent: Arc<AtomicBool>,
}
impl Fader {
    pub fn set(&self, position: f32) {
        self.target
            .store(amplitude(position).to_bits(), Ordering::Release);
    }
    // Called only on the command worker. A stalled or already exhausted device
    // must not prevent stopping the old player.
    pub fn fade_out(&self) {
        self.set(0.);
        let until = Instant::now() + Duration::from_millis(32);
        while !self.silent.load(Ordering::Acquire) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}
pub(crate) struct Output<S> {
    inner: S,
    fader: Fader,
    channel: u16,
    level: f32,
    target: f32,
    remaining: u32,
    step: f32,
}
impl<S: Source> Output<S> {
    pub fn new(inner: S, fader: Fader) -> Self {
        Self {
            inner,
            fader,
            channel: 0,
            level: 0.,
            target: 0.,
            remaining: 0,
            step: 0.,
        }
    }
    fn advance(&mut self) {
        let target = f32::from_bits(self.fader.target.load(Ordering::Acquire));
        if target != self.target {
            self.target = target;
            self.remaining = (self.sample_rate().get() / 125).max(1); // 8 ms
            self.step = (target - self.level) / self.remaining as f32;
            self.fader.silent.store(false, Ordering::Release);
        }
        if self.remaining > 0 {
            self.level += self.step;
            self.remaining -= 1;
            if self.remaining == 0 {
                self.level = target;
                self.fader.silent.store(target == 0., Ordering::Release);
            }
        }
    }
}
impl<S: Source> Iterator for Output<S> {
    type Item = Sample;
    fn next(&mut self) -> Option<Sample> {
        let sample = self.inner.next()?;
        if self.channel == 0 {
            self.advance();
        }
        self.channel = (self.channel + 1) % self.channels().get();
        let value = sample * self.level;
        Some(if value.is_finite() {
            value.clamp(-1., 1.)
        } else {
            0.
        })
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.inner.size_hint()
    }
}
impl<S: Source> Source for Output<S> {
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
        self.channel = 0;
        self.level = 0.;
        self.target = 0.;
        self.remaining = 0;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    #[test]
    fn taper_is_monotone() {
        assert_eq!(amplitude(0.), 0.);
        assert_eq!(amplitude(1.), 1.);
        assert!(amplitude(0.01) < 0.0001);
        assert!(amplitude(0.1) < 0.001);
        assert!((20. * amplitude(0.5).log10() + 30.27).abs() < 0.1);
        for n in 1..=1000 {
            assert!(amplitude(n as f32 / 1000.) > amplitude((n - 1) as f32 / 1000.))
        }
    }
    #[test]
    fn transitions_are_synchronous_and_bounded() {
        for rate in [32000, 44100, 48000, 88200, 96000, 192000] {
            let f = Fader::default();
            let src = SamplesBuffer::new(
                ChannelCount::new(2).unwrap(),
                SampleRate::new(rate).unwrap(),
                vec![1.; rate as usize],
            );
            let mut out = Output::new(src, f.clone());
            let mut previous = 0f32;
            for position in [1., 0.01, 0.6, 0., 1.] {
                f.set(position);
                for _ in 0..rate / 100 {
                    let a = out.next().unwrap();
                    let b = out.next().unwrap();
                    assert_eq!(a, b);
                    assert!((a - previous).abs() < 0.0041);
                    previous = a;
                }
                assert_eq!(previous, amplitude(position));
            }
        }
    }
}
