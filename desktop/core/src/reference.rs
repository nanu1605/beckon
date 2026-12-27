//! What is played, brought to the clock of the microphone (spec 8.1).
//!
//! A USB microphone and a loudspeaker have a clock each. If one of them is only 40 millionths faster, the echo canceller loses
//! its place again and again. For both, the sound card says when a sample was recorded or heard. So the difference can be
//! measured, and it is taken out here.

use std::{
    array,
    f64::consts::{PI, TAU},
};

use crate::{
    mouth::Ticks,
    rate::{BLOCK, RATE},
};

/// The canceller has to know what is played before it can be heard, and some sound cards say the time inexactly. So it gets
/// everything 5 ms earlier.
const AHEAD: Ticks = 50_000;
/// If a time is 40 ms away from where it should be, there was a gap, or it is another device. A step of 12 ms counts as one only
/// if it stays for 200 ms, because some sound cards say their times very inexactly.
const GAP: f64 = 0.04;
const STEP: f64 = 0.012;
const STAYS: usize = 20;
/// If nothing has come for so long, nothing is played, and the microphone does not have to wait for it.
const ENDED: f64 = 0.06;
/// How much is kept, in seconds.
const KEPT: usize = 1;

/// So many samples are mixed into a new one, and so many places between two samples have weights of their own.
const TAPS: usize = 48;
const PLACES: usize = 128;

pub struct Reference {
    rate: u32,
    weights: Vec<[f32; TAPS]>,
    sound: Vec<f32>,
    /// All samples are numbered. This is the number of the first one that is still there.
    first: u64,
    /// The number of one of them, and when it is heard.
    known: Option<(f64, Ticks)>,
    /// Which one belongs to the first sample of the microphone's next block.
    place: Option<f64>,
    clocks: Clocks,
    added: Steps,
    taken: Steps,
}

/// Counts how often in a row a time was a step away.
#[derive(Default)]
struct Steps(usize);

impl Steps {
    /// Takes how many seconds a time is away, and says whether it counts as a jump.
    fn is_jump(&mut self, away: f64) -> bool {
        self.0 = if away.abs() > STEP { self.0 + 1 } else { 0 };
        let jump = away.abs() > GAP || self.0 > STAYS;
        if jump {
            self.0 = 0;
        }
        jump
    }
}

impl Reference {
    pub fn new(rate: u32) -> Self {
        Self {
            rate,
            weights: weights(rate),
            sound: Vec::new(),
            first: 0,
            known: None,
            place: None,
            clocks: Clocks::default(),
            added: Steps::default(),
            taken: Steps::default(),
        }
    }

    /// Adds what is played, with `rate` samples a second. The first sample is heard at `at`. `anew` says that the loudspeaker
    /// has just begun, or has forgotten what it had not played yet.
    #[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "small")]
    pub fn add(&mut self, sound: &[f32], rate: u32, at: Ticks, anew: bool) {
        if rate != self.rate {
            *self = Self::new(rate);
        }
        // Where it belongs by its time. Without a gap, it simply follows, because the times are a little inexact.
        if let Some(belongs) = self.number_at(at) {
            let off = belongs - self.end();
            let jump = self.added.is_jump(off / self.rate());
            if anew || jump {
                if off > self.rate() {
                    self.sound.clear();
                    self.first = belongs as u64;
                } else {
                    let length = (self.sound.len() as f64 + off).max(0.0) as usize;
                    self.sound.resize(length, 0.0);
                }
                self.clocks.begin_anew();
            }
        }
        self.known = Some((self.end(), at));
        self.sound.extend_from_slice(sound);
        let kept = self.rate as usize * KEPT;
        if self.sound.len() > kept * 2 {
            let old = self.sound.len() - kept;
            self.sound.drain(..old);
            self.first += old as u64;
        }
    }

    /// Whether everything is there that belongs to the 10 ms from `at` on. If not, it is worth to wait a moment.
    pub fn is_there(&self, at: Ticks) -> bool {
        let Some(begins) = self.number_at(at + AHEAD) else { return true };
        #[expect(clippy::cast_precision_loss, reason = "small")]
        let missing = begins + self.rate() / 100.0 + (TAPS / 2) as f64 - self.end();
        missing <= 0.0 || missing > ENDED * self.rate()
    }

    /// What belongs to the 10 ms that the microphone has recorded from `at` on, and whether there was a jump before.
    #[expect(clippy::cast_precision_loss, reason = "small")]
    pub fn take(&mut self, at: Ticks) -> ([f32; BLOCK], bool) {
        let Some(measured) = self.number_at(at + AHEAD) else { return ([0.0; BLOCK], false) };
        let away = self.place.map(|place| (measured - place) / self.rate());
        let jumped = away.is_none_or(|away| self.taken.is_jump(away));
        if jumped {
            self.clocks = Clocks::default();
            self.place = Some(measured);
        }
        let place = self.place.unwrap_or(measured);
        let step = self.rate() / 100.0;
        // It goes from one place to the next in even steps, and never much faster or slower than usual. Only in the first
        // moment, it looks for its place.
        let most = if self.clocks.are_new() { step / 2.0 } else { 0.003 * step };
        let next = place + step + self.clocks.compare(measured - place).clamp(-most, most);
        let block = array::from_fn(|i| self.sample(place + (next - place) * i as f64 / BLOCK as f64));
        self.place = Some(next);
        (block, jumped)
    }

    fn rate(&self) -> f64 {
        f64::from(self.rate)
    }

    /// The number that the next sample gets.
    #[expect(clippy::cast_precision_loss, reason = "a day has far fewer samples than that")]
    fn end(&self) -> f64 {
        self.first as f64 + self.sound.len() as f64
    }

    /// Which sample is heard at a time.
    #[expect(clippy::cast_precision_loss, reason = "a few seconds")]
    fn number_at(&self, time: Ticks) -> Option<f64> {
        let (number, at) = self.known?;
        Some(number + (time.cast_signed() - at.cast_signed()) as f64 / 10_000_000.0 * self.rate())
    }

    /// The sound at a place between two samples.
    #[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "small")]
    fn sample(&self, place: f64) -> f32 {
        let from = place.floor() - self.first as f64 - (TAPS / 2 - 1) as f64;
        if from < 0.0 {
            return 0.0;
        }
        let part = place.fract() * PLACES as f64;
        let (before, after) = (&self.weights[part as usize], &self.weights[part as usize + 1]);
        let mix = part.fract() as f32;
        let there = self.sound.get(from as usize..).unwrap_or_default();
        there.iter().zip(before.iter().zip(after)).map(|(sample, (a, b))| sample * (a + (b - a) * mix)).sum()
    }
}

/// For each place between two samples, how much the samples around it count. Tones that 16 kHz cannot hold are left out.
#[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, reason = "small")]
fn weights(rate: u32) -> Vec<[f32; TAPS]> {
    let highest = (0.4625 * f64::from(RATE) / f64::from(rate)).min(0.46);
    let of_place = |place: usize| {
        let weights: [f64; TAPS] = array::from_fn(|i| {
            let away = i as f64 - (TAPS / 2 - 1) as f64 - place as f64 / PLACES as f64;
            let wave = TAU * highest * away;
            let wave = if wave.abs() < 1e-9 { 1.0 } else { wave.sin() / wave };
            wave * (PI * away / TAPS as f64).cos().max(0.0).powi(2)
        });
        let sum: f64 = weights.iter().sum();
        weights.map(|weight| (weight / sum) as f32)
    };
    (0..=PLACES).map(of_place).collect()
}

/// A straight line through the differences of the last 20 seconds between where the microphone is and where it should be. It
/// says how much faster one clock is, and evens out times that tremble.
#[derive(Default)]
struct Clocks {
    /// Samples in 10 ms by which the loudspeaker is faster.
    faster: f64,
    seen: f64,
}

impl Clocks {
    /// Takes how many samples the place is away from the measured one, and says how many more to go now. 4 and 6 are the
    /// weights of a new point in a line of least squares.
    fn compare(&mut self, off: f64) -> f64 {
        self.seen += 1.0;
        let count = self.seen.clamp(6.0, 2_000.0);
        if self.seen > 50.0 {
            self.faster += off * 6.0 / (count * count);
        }
        self.faster + off * 4.0 / count
    }

    /// Whether less than half a second was seen.
    fn are_new(&self) -> bool {
        self.seen < 50.0
    }

    /// The loudspeaker has begun anew, and its place is known less well than before. The clocks are still the same.
    fn begin_anew(&mut self) {
        self.seen = self.seen.min(100.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A_SECOND: f64 = 10_000_000.0;

    /// A tone that is played, at a time in seconds.
    #[expect(clippy::cast_possible_truncation, reason = "a test")]
    fn tone(time: f64) -> f32 {
        ((time * 440.0 * TAU).sin() * 0.5) as f32
    }

    /// Two sound cards for a minute. The microphone is faster by some millionths, and all times tremble. Returns how far the
    /// sound was from the right one in the second half, and how many jumps there were.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a test")]
    fn a_minute(rate: u32, millionths: f64, trembling: f64) -> (f32, usize) {
        let mut reference = Reference::new(24_000);
        let mut seed = 7_u64;
        let mut tremble = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            ((seed >> 33) as f64 / f64::from(1_u32 << 30) - 1.0) * trembling
        };
        let time = |seconds: f64| (seconds * A_SECOND) as Ticks;
        let (mut worst, mut jumps, mut played) = (0.0_f32, 0, 0);
        for number in 0..6_000 {
            let now = 1.0 + f64::from(number) * 0.01 * (1.0 + millionths * 1e-6);
            while f64::from(played) * 0.01 < now + 0.05 {
                let begins = f64::from(played) * 0.01;
                let part: Vec<f32> = (0..rate / 100).map(|i| tone(begins + f64::from(i) / f64::from(rate))).collect();
                reference.add(&part, rate, time(begins + tremble()), false);
                played += 1;
            }
            let at = time(now + tremble());
            assert!(reference.is_there(at));
            let (block, jumped) = reference.take(at);
            jumps += usize::from(jumped);
            if number > 3_000 {
                for (i, sample) in block.iter().enumerate() {
                    let wanted = tone(now + 0.005 + i as f64 / 16_000.0 * (1.0 + millionths * 1e-6));
                    worst = worst.max((sample - wanted).abs());
                }
            }
        }
        (worst, jumps)
    }

    #[test]
    fn it_follows_the_clock_of_the_microphone_and_stands_times_that_tremble() {
        // A shift by one sample at 16 kHz would be 0.086.
        for (rate, millionths) in [(24_000, 0.0), (48_000, 80.0), (44_100, -120.0), (48_000, 300.0)] {
            // With the last one, only a jump would be bad. The canceller stands a place that is a little off.
            for (trembling, most) in [(0.0, 0.012), (0.0005, 0.086), (0.009, 1.1)] {
                let (worst, jumps) = a_minute(rate, millionths, trembling);
                assert!(worst < most && jumps == 1, "{rate}, {millionths}, {trembling}: {worst}, {jumps} jumps");
            }
        }
    }

    #[test]
    fn what_was_not_played_is_taken_back_and_a_gap_is_silence() {
        let mut reference = Reference::new(16_000);
        let millisecond = |ms: u64| 100_000_000 + ms * 10_000;
        reference.add(&[0.5; 1_600], 16_000, millisecond(0), true);
        // After 50 ms, the loudspeaker is told to be silent, and begins again.
        reference.add(&[0.25; 800], 16_000, millisecond(50), true);
        // Then nothing for 100 ms.
        reference.add(&[0.125; 1_600], 16_000, millisecond(200), false);
        let heard: Vec<f32> = (0..28).map(|i| reference.take(millisecond(i * 10) - AHEAD).0[80]).collect();
        for (at, wanted) in [(2, 0.5), (3, 0.5), (6, 0.25), (8, 0.25), (12, 0.0), (18, 0.0), (22, 0.125)] {
            assert!((heard[at] - wanted).abs() < 0.001, "after {at}0 ms: {heard:?}");
        }
    }

    #[test]
    fn it_is_worth_waiting_only_while_something_is_played() {
        let mut reference = Reference::new(48_000);
        assert!(reference.is_there(1_000_000), "nothing was ever played");
        reference.add(&[0.0; 4_800], 48_000, 0, true);
        // 10 ms from 80 ms on, 5 ms early, need the sound up to 95.5 ms.
        assert!(reference.is_there(800_000));
        assert!(!reference.is_there(850_000));
        assert!(reference.is_there(2_000_000), "it has ended long ago");
        let (block, jumped) = reference.take(2_000_000);
        assert!(jumped && block.iter().all(|sample| *sample == 0.0));
    }
}
