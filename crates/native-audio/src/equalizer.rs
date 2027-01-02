use rodio::{source::SeekError, ChannelCount, Sample, SampleRate, Source};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

pub const FREQUENCIES: [f64; 5] = [60., 250., 1000., 4000., 12000.];
const MAX_CHANNELS: usize = 32;
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EqConfig {
    pub enabled: bool,
    pub gains: [i8; 5],
}
impl EqConfig {
    pub fn validate(self) -> Result<Self, String> {
        if self.gains.iter().any(|g| !(-12..=12).contains(g)) {
            return Err("EQ gain must be between -12 and 12 dB".into());
        }
        Ok(self)
    }
    fn pack(self) -> u64 {
        self.gains
            .iter()
            .enumerate()
            .fold(self.enabled as u64, |bits, (i, g)| {
                bits | (((*g as i16 + 12) as u64) << (1 + i * 5))
            })
    }
    fn unpack(bits: u64) -> Self {
        Self {
            enabled: bits & 1 != 0,
            gains: std::array::from_fn(|i| ((bits >> (1 + i * 5)) & 31) as i8 - 12),
        }
    }
}
#[derive(Clone)]
pub struct EqControl(Arc<AtomicU64>);
impl Default for EqControl {
    fn default() -> Self {
        Self(Arc::new(AtomicU64::new(EqConfig::default().pack())))
    }
}
impl EqControl {
    pub fn set(&self, config: EqConfig) -> Result<(), String> {
        self.0.store(config.validate()?.pack(), Ordering::Relaxed);
        Ok(())
    }
}
#[derive(Clone, Copy)]
struct Coeff {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}
impl Default for Coeff {
    fn default() -> Self {
        Self {
            b0: 1.,
            b1: 0.,
            b2: 0.,
            a1: 0.,
            a2: 0.,
        }
    }
}
impl Coeff {
    fn magnitude_squared(self, w: f64) -> f64 {
        let (sin, cos) = w.sin_cos();
        let cos2 = 2. * cos * cos - 1.;
        let sin2 = 2. * sin * cos;
        let num = (self.b0 + self.b1 * cos + self.b2 * cos2).powi(2)
            + (self.b1 * sin + self.b2 * sin2).powi(2);
        let den = (1. + self.a1 * cos + self.a2 * cos2).powi(2)
            + (self.a1 * sin + self.a2 * sin2).powi(2);
        num / den.max(1e-30)
    }
    fn peak(rate: u32, freq: f64, gain: i8) -> Self {
        if gain == 0 || freq >= rate as f64 * 0.49 {
            return Self::default();
        }
        let a = 10f64.powf(gain as f64 / 40.);
        let w = 2. * std::f64::consts::PI * freq / rate as f64;
        let alpha = w.sin() / (2. * 0.9);
        let a0 = 1. + alpha / a;
        Self {
            b0: (1. + alpha * a) / a0,
            b1: -2. * w.cos() / a0,
            b2: (1. - alpha * a) / a0,
            a1: -2. * w.cos() / a0,
            a2: (1. - alpha / a) / a0,
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Delay {
    z1: f64,
    z2: f64,
}
impl Delay {
    fn run(&mut self, c: Coeff, x: f64) -> f64 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        if self.z1.abs() < 1e-25 {
            self.z1 = 0.;
        }
        if self.z2.abs() < 1e-25 {
            self.z2 = 0.;
        }
        y
    }
}
#[derive(Clone, Copy, Default)]
struct Bank {
    coeff: [Coeff; 5],
    delay: [[Delay; 5]; MAX_CHANNELS],
    enabled: bool,
    preamp: f64,
}
impl Bank {
    fn process(&mut self, raw: f32, channel: usize) -> f32 {
        if !self.enabled {
            return raw;
        }
        let mut x = raw as f64 * self.preamp;
        for i in 0..5 {
            x = self.delay[channel][i].run(self.coeff[i], x);
        }
        // Soft knee reserved for peaks above -0.45 dBFS after the enabled EQ.
        if !x.is_finite() {
            return 0.;
        }
        if x.abs() > 0.95 {
            x = x.signum() * (0.95 + 0.05 * ((x.abs() - 0.95) * 20.).tanh());
        }
        x as f32
    }
    fn configure(&mut self, rate: u32, channels: usize, bits: u64) {
        self.delay = [[Delay::default(); 5]; MAX_CHANNELS];
        let config = EqConfig::unpack(bits);
        self.enabled = config.enabled
            && config
                .gains
                .iter()
                .enumerate()
                .any(|(i, &g)| g != 0 && FREQUENCIES[i] < rate as f64 * 0.49)
            && channels <= MAX_CHANNELS;
        self.coeff = std::array::from_fn(|i| Coeff::peak(rate, FREQUENCIES[i], config.gains[i]));
        // Estimate the cascade peak on a logarithmic grid, with 1 dB margin.
        // Unlike summing boosts of distant bands, this preserves usable volume.
        let mut peak = 1f64;
        if self.enabled && rate > 20 {
            let upper = rate as f64 / 2.;
            for i in 0..=192 {
                let freq = 10. * (upper / 10.).powf(i as f64 / 192.);
                let w = 2. * std::f64::consts::PI * freq / rate as f64;
                let response = self
                    .coeff
                    .iter()
                    .map(|c| c.magnitude_squared(w))
                    .product::<f64>();
                if response.is_finite() {
                    peak = peak.max(response);
                }
            }
        }
        self.preamp = 10f64.powf(-1. / 20.) / peak.sqrt();
    }
}
pub struct Equalizer<S> {
    inner: S,
    control: EqControl,
    bits: u64,
    rate: u32,
    channels: usize,
    channel: usize,
    current: Bank,
    old: Bank,
    fade: u32,
}
impl<S: Source> Equalizer<S> {
    pub fn new(inner: S, control: EqControl) -> Self {
        let mut eq = Self {
            inner,
            control,
            bits: u64::MAX,
            rate: 0,
            channels: 0,
            channel: 0,
            current: Bank::default(),
            old: Bank::default(),
            fade: 0,
        };
        eq.refresh();
        eq
    }
    fn refresh(&mut self) {
        let rate = self.inner.sample_rate().get();
        let channels = self.inner.channels().get() as usize;
        let bits = self.control.0.load(Ordering::Relaxed);
        if self.rate == rate && self.channels == channels {
            if self.bits == bits || self.fade > 0 {
                return;
            }
            self.old = self.current;
            self.fade = rate / 50;
        } else {
            self.fade = 0
        }
        self.bits = bits;
        self.rate = rate;
        self.channels = channels;
        self.current.configure(rate, channels, bits)
    }
}
impl<S: Source> Iterator for Equalizer<S> {
    type Item = Sample;
    fn next(&mut self) -> Option<Sample> {
        if self.channel == 0 {
            self.refresh();
        }
        let raw = self.inner.next()?;
        let i = self.channel;
        self.channel = (i + 1) % self.channels;
        let mut output = self.current.process(raw, i);
        if self.fade > 0 {
            let weight = self.fade as f32 / (self.rate / 50) as f32;
            output += (self.old.process(raw, i) - output) * weight;
            if self.channel == 0 {
                self.fade -= 1;
            }
        }
        Some(output)
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.inner.size_hint()
    }
}
impl<S: Source> Source for Equalizer<S> {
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
        self.fade = 0;
        self.current.delay = [[Delay::default(); 5]; MAX_CHANNELS];
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    fn buffer(data: Vec<Sample>) -> SamplesBuffer {
        SamplesBuffer::new(
            ChannelCount::new(2).unwrap(),
            SampleRate::new(48000).unwrap(),
            data,
        )
    }
    #[test]
    fn config_roundtrip_and_validation() {
        let c = EqConfig {
            enabled: true,
            gains: [-12, -1, 0, 1, 12],
        };
        assert_eq!(EqConfig::unpack(c.pack()), c);
        assert!(EqConfig {
            enabled: true,
            gains: [13; 5]
        }
        .validate()
        .is_err());
    }
    #[test]
    fn bypass_is_sample_exact() {
        let data = vec![0.1, -0.2, 0.3, -0.4];
        let eq = Equalizer::new(buffer(data.clone()), EqControl::default());
        assert_eq!(eq.collect::<Vec<_>>(), data);
    }
    #[test]
    fn independent_channels_and_bounded_output() {
        let control = EqControl::default();
        control
            .set(EqConfig {
                enabled: true,
                gains: [12; 5],
            })
            .unwrap();
        let data = (0..4800)
            .flat_map(|i| [((i as f64 * 0.1).sin()) as Sample, 0.])
            .collect();
        let output = Equalizer::new(buffer(data), control).collect::<Vec<_>>();
        assert!(output.iter().all(|x| x.is_finite() && x.abs() <= 1.));
        assert!(output.iter().skip(1).step_by(2).all(|x| *x == 0.));
        assert!(output.iter().step_by(2).any(|x| x.abs() > 0.01));
    }
    #[test]
    fn peaking_filter_changes_center_frequency() {
        fn rms(freq: f64) -> f64 {
            let c = Coeff::peak(48000, 1000., 12);
            let mut d = Delay::default();
            ((0..48000)
                .map(|i| {
                    d.run(
                        c,
                        (2. * std::f64::consts::PI * freq * i as f64 / 48000.).sin(),
                    )
                    .powi(2)
                })
                .sum::<f64>()
                / 48000.)
                .sqrt()
        }
        assert!(rms(1000.) > rms(100.) * 3.);
    }

    #[test]
    fn response_matches_design() {
        for rate in [8000, 22050, 32000, 44100, 48000, 88200, 96000, 192000] {
            for hz in FREQUENCIES {
                for gain in [-12, -6, 0, 6, 12] {
                    let c = Coeff::peak(rate, hz, gain);
                    let at = |f: f64| {
                        10. * c
                            .magnitude_squared(std::f64::consts::TAU * f / rate as f64)
                            .log10()
                    };
                    let expected = if hz < rate as f64 * 0.49 {
                        gain as f64
                    } else {
                        0.
                    };
                    assert!((at(hz) - expected).abs() < 0.001);
                    assert!(at(0.).abs() < 0.001 && at(rate as f64 / 2.).abs() < 0.001);
                    assert!(c.a2.abs() < 1. && 1. + c.a1 + c.a2 > 0. && 1. - c.a1 + c.a2 > 0.);
                }
            }
        }
    }
    #[test]
    fn flat_and_inaudible_bands_are_unity() {
        for gains in [[0; 5], [0, 0, 0, 0, 12]] {
            let control = EqControl::default();
            control
                .set(EqConfig {
                    enabled: true,
                    gains,
                })
                .unwrap();
            let src = SamplesBuffer::new(
                ChannelCount::new(1).unwrap(),
                SampleRate::new(22050).unwrap(),
                vec![0.4, -0.6],
            );
            assert_eq!(
                Equalizer::new(src, control).collect::<Vec<_>>(),
                [0.4, -0.6]
            );
        }
    }
    #[test]
    fn preset_change_does_not_step() {
        let control = EqControl::default();
        let mut src = Equalizer::new(buffer(vec![0.5; 5000]), control.clone());
        src.by_ref().take(400).for_each(drop);
        control
            .set(EqConfig {
                enabled: true,
                gains: [12; 5],
            })
            .unwrap();
        let mut prev = 0.5;
        for x in src.step_by(2) {
            assert!((prev - x).abs() < 0.01);
            prev = x;
        }
    }
}
