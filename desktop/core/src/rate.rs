//! Brings sound from the rate of a device to the one that everything here works with.

use sonora_common_audio::push_sinc_resampler::PushSincResampler;

use crate::mouth::Ticks;

/// The ears work at 16 kHz and in blocks of 10 ms.
pub const RATE: u32 = 16_000;
pub const BLOCK: usize = RATE as usize / 100;
pub const BLOCK_TIME: Ticks = 100_000;

pub struct Converter {
    from: u32,
    /// What does not fill a block yet.
    waiting: Vec<f32>,
    /// Samples that go in and come out at once.
    takes: usize,
    gives: usize,
    resampler: PushSincResampler,
}

impl Converter {
    pub fn new(from: u32) -> Self {
        // As short as possible, but both sides have to be whole numbers.
        let from_size = from as usize;
        let blocks = (1..=100).find(|blocks| (from_size * blocks).is_multiple_of(100)).unwrap_or(100);
        let (takes, gives) = (from_size * blocks / 100, BLOCK * blocks);
        Self { from, waiting: Vec::new(), takes, gives, resampler: PushSincResampler::new(takes, gives) }
    }

    pub fn from(&self) -> u32 {
        self.from
    }

    /// Hands on every block of 10 ms that is complete, whether it was perfect silence, and when it begins. `at` is the time of
    /// the first sample.
    pub fn convert(&mut self, samples: &[f32], at: Ticks, mut tell: impl FnMut(&[f32; BLOCK], bool, Ticks)) {
        let begins = at.saturating_sub(ticks(self.waiting.len(), self.from));
        // One value that is no number would stay in the memory of all that comes after this.
        self.waiting.extend(samples.iter().map(|sample| if sample.is_finite() { *sample } else { 0.0 }));
        let mut out = vec![0.0; self.gives];
        let mut done = 0;
        while self.waiting.len() - done >= self.takes {
            let part = &self.waiting[done..done + self.takes];
            let dead = part.iter().all(|sample| *sample == 0.0);
            self.resampler.resample(part, &mut out);
            let start = begins + ticks(done, self.from);
            for (index, block) in out.as_chunks::<BLOCK>().0.iter().enumerate() {
                tell(block, dead, start + index as u64 * BLOCK_TIME);
            }
            done += self.takes;
        }
        self.waiting.drain(..done);
    }
}

/// How long so many samples take.
pub fn ticks(samples: usize, rate: u32) -> Ticks {
    samples as u64 * 10_000_000 / u64::from(rate)
}
