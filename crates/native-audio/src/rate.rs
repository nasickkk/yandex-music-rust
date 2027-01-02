//! Fixed-rate polyphase low-pass before Rodio's mixer. No kernel design,
//! allocation or locking in next(). Preserve the original PCM at equal rates.
use rodio::{source::SeekError, ChannelCount, Sample, SampleRate, Source};
use std::time::Duration;

const PHASES: usize = 512;
struct Filter {
    table: Vec<f32>,
    // Mirrored per-channel ring for contiguous dot products.
    history: Vec<f32>,
    taps: usize,
    head: usize,
    read: u64,
    tick: u64,
    end: Option<u64>,
    channel: usize,
}
pub struct DeviceRate<S> {
    source: S,
    input: u64,
    output: SampleRate,
    channels: usize,
    filter: Option<Filter>,
}
impl<S: Source> DeviceRate<S> {
    pub fn new(source: S, output: SampleRate) -> Self {
        let input = source.sample_rate().get() as u64;
        let channels = source.channels().get() as usize;
        let filter = if input == output.get() as u64 || channels > 32 {
            None
        } else {
            let ratio = (output.get() as f64 / input as f64).min(1.0);
            let taps = 2 * ((40.0 / ratio).ceil() as usize).min(160);
            let mut table = vec![0.0; PHASES * taps];
            for (p, row) in table.chunks_exact_mut(taps).enumerate() {
                let cutoff = ratio * 0.935;
                for (i, c) in row.iter_mut().enumerate() {
                    let x = i as f64 + 1.0 - taps as f64 * 0.5 - p as f64 / PHASES as f64;
                    let a = std::f64::consts::PI * x;
                    let sinc = if x == 0.0 {
                        cutoff
                    } else {
                        (a * cutoff).sin() / a
                    };
                    let b = a * 2.0 / taps as f64;
                    *c = (sinc * (0.42 + 0.5 * b.cos() + 0.08 * (2.0 * b).cos())) as f32;
                }
                let sum = row.iter().sum::<f32>();
                for c in row {
                    *c /= sum;
                }
            }
            Some(Filter {
                table,
                history: vec![0.; channels * taps * 2],
                taps,
                head: 0,
                read: 0,
                tick: 0,
                end: None,
                channel: 0,
            })
        };
        Self {
            source,
            input,
            output,
            channels,
            filter,
        }
    }
}
impl<S: Source> Iterator for DeviceRate<S> {
    type Item = Sample;
    fn next(&mut self) -> Option<Sample> {
        let Some(f) = &mut self.filter else {
            return self.source.next();
        };
        let out = self.output.get() as u64;
        let center = f.tick / out;
        if f.channel == 0 {
            while f.read <= center + f.taps as u64 / 2 {
                for c in 0..self.channels {
                    let value = if f.end.is_some() {
                        0.
                    } else if let Some(v) = self.source.next() {
                        if v.is_finite() {
                            v
                        } else {
                            0.
                        }
                    } else {
                        f.end = Some(f.read);
                        0.
                    };
                    let pos = c * 2 * f.taps + f.head;
                    f.history[pos] = value;
                    f.history[pos + f.taps] = value;
                }
                f.head = (f.head + 1) % f.taps;
                f.read += 1;
            }
            if f.end.is_some_and(|end| center >= end) {
                return None;
            }
        }
        let start = f.head + 2 * f.taps * f.channel;
        let row = ((f.tick % out) * PHASES as u64 / out) as usize * f.taps;
        let x = &f.history[start..start + f.taps];
        let h = &f.table[row..row + f.taps];
        let y = x.iter().zip(h).map(|(x, h)| x * h).sum();
        f.channel += 1;
        if f.channel == self.channels {
            f.channel = 0;
            f.tick += self.input
        }
        Some(y)
    }
}
impl<S: Source> Source for DeviceRate<S> {
    fn current_span_len(&self) -> Option<usize> {
        if self.filter.is_some() {
            None
        } else {
            self.source.current_span_len()
        }
    }
    fn channels(&self) -> ChannelCount {
        self.source.channels()
    }
    fn sample_rate(&self) -> SampleRate {
        if self.filter.is_some() {
            self.output
        } else {
            self.source.sample_rate()
        }
    }
    fn total_duration(&self) -> Option<Duration> {
        self.source.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.source.try_seek(pos)?;
        if let Some(f) = &mut self.filter {
            f.history.fill(0.);
            f.head = 0;
            f.read = 0;
            f.channel = 0;
            f.tick = 0;
            f.end = None;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    fn signal(rate: u32, hz: f64) -> SamplesBuffer {
        let data: Vec<_> = (0..rate / 5)
            .flat_map(|i| {
                [
                    ((i as f64 * std::f64::consts::TAU * hz / rate as f64).sin() * 0.5) as f32,
                    0.,
                ]
            })
            .collect();
        SamplesBuffer::new(
            ChannelCount::new(2).unwrap(),
            SampleRate::new(rate).unwrap(),
            data,
        )
    }
    fn db(samples: impl Iterator<Item = f32>) -> f64 {
        let data: Vec<_> = samples.collect();
        assert!(data.iter().skip(1).step_by(2).all(|x| *x == 0.));
        let band = &data[800..data.len() - 800];
        10.0 * (band.iter().map(|&x| (x as f64).powi(2)).sum::<f64>() * 16. / band.len() as f64)
            .log10()
    }
    #[test]
    fn passband_and_alias_rejection() {
        for (rate, out, hz) in [
            (44100, 48000, 60.),
            (44100, 48000, 16000.),
            (48000, 44100, 1000.),
            (96000, 48000, 18000.),
            (96000, 48000, 30000.),
            (192000, 48000, 39000.),
        ] {
            let target = SampleRate::new(out).unwrap();
            let old = db(rodio::source::UniformSourceIterator::new(
                signal(rate, hz),
                ChannelCount::new(2).unwrap(),
                target,
            ));
            let pcm: Vec<_> = DeviceRate::new(signal(rate, hz), target).collect();
            assert_eq!(pcm.len(), (out / 5 * 2) as usize);
            let new = db(pcm.into_iter());
            println!("{rate} -> {out} Hz, {hz} Hz: Rodio {old:.3} dB, FIR {new:.3} dB");
            if hz > out as f64 / 2. {
                assert!(new < -65.)
            } else {
                assert!(new.abs() < 0.1)
            }
        }
    }
    #[test]
    fn identity_and_seek() {
        let src = signal(44100, 300.);
        assert!(DeviceRate::new(src.clone(), src.sample_rate()).eq(src.clone()));
        let mut r = DeviceRate::new(src, SampleRate::new(48000).unwrap());
        let first: Vec<_> = r.by_ref().take(500).collect();
        r.try_seek(Duration::ZERO).unwrap();
        assert_eq!(first, r.take(500).collect::<Vec<_>>());
    }
}
