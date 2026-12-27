//! Brings every voice to about the same loudness (spec 8.1). Some microphones are thirty times quieter than others, and the
//! speech detection hears a quiet voice late or not at all.

use crate::rate::BLOCK;

/// How loud a voice should be, in decibels under full scale.
pub const WANTED_DB: f32 = -24.0;
/// The first words have to be heard before anything is known about the microphone, so it begins a little louder.
const FIRST_DB: f32 = 12.0;
const LEAST_DB: f32 = -6.0;
const MOST_DB: f32 = 34.0;
/// How much of the way to the loudness of the last 32 ms the average goes, and how far the gain moves in this time: 8 dB in a
/// second.
const PART: f32 = 0.05;
const STEP_DB: f32 = 0.256;
/// No sample gets louder than this.
const PEAK: f32 = 0.97;
/// After a second of speech, it is known how loud somebody speaks.
const KNOWN: usize = 31;

pub struct Gain {
    /// The average power of the voice as the microphone gives it.
    power: f32,
    db: f32,
    /// What the last block ended with.
    factor: f32,
    /// How often it has learned something.
    learned: usize,
}

impl Default for Gain {
    fn default() -> Self {
        Self { power: power(WANTED_DB - FIRST_DB), db: FIRST_DB, factor: factor(FIRST_DB), learned: 0 }
    }
}

impl Gain {
    pub fn db(&self) -> f32 {
        self.db
    }

    /// Whether it is known how loud the user speaks into this microphone.
    pub fn is_known(&self) -> bool {
        self.learned >= KNOWN
    }

    /// Somebody has spoken for 32 ms, with this power.
    pub fn learn(&mut self, heard: f32) {
        self.learned += 1;
        self.power += (heard - self.power) * PART;
        let to = (WANTED_DB - decibels(self.power)).clamp(LEAST_DB, MOST_DB);
        self.db += (to - self.db).clamp(-STEP_DB, STEP_DB);
    }

    /// Makes the next 10 ms louder or softer.
    pub fn apply(&mut self, block: &mut [f32; BLOCK]) {
        let peak = block.iter().fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
        let to = factor(self.db).min(PEAK / peak.max(1e-6));
        let step = (to - self.factor) / BLOCK as f32;
        for sample in block {
            self.factor += step;
            *sample = (*sample * self.factor).clamp(-PEAK, PEAK);
        }
        self.factor = to;
    }
}

pub fn decibels(power: f32) -> f32 {
    10.0 * power.max(1e-12).log10()
}

fn power(decibels: f32) -> f32 {
    10.0_f32.powf(decibels / 10.0)
}

fn factor(decibels: f32) -> f32 {
    10.0_f32.powf(decibels / 20.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(db: f32) -> [f32; BLOCK] {
        #[expect(clippy::cast_precision_loss, reason = "a small number")]
        std::array::from_fn(|i| factor(db) * 2.0_f32.sqrt() * (i as f32 * std::f32::consts::TAU / 40.0).sin())
    }

    /// Somebody speaks for so many seconds. Returns how loud the last moment came out.
    fn speak(gain: &mut Gain, db: f32, seconds: f32) -> f32 {
        let mut last = 0.0;
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a small number")]
        for block in 0..(seconds * 100.0) as usize {
            let mut sound = tone(db);
            if block % 3 == 0 {
                gain.learn(power(db));
            }
            gain.apply(&mut sound);
            last = decibels(sound.iter().map(|sample| sample * sample).sum::<f32>() / BLOCK as f32);
        }
        last
    }

    #[test]
    fn a_quiet_and_a_loud_microphone_end_at_the_same_loudness() {
        for db in [-55.0, -40.0, -30.0, -20.0] {
            let loud = speak(&mut Gain::default(), db, 4.0);
            assert!((loud - WANTED_DB).abs() < 1.0, "{db} came out at {loud}");
        }
        // Nothing gets louder than full scale, and noise is not blown up without end.
        assert!(speak(&mut Gain::default(), -3.0, 4.0) < -3.0);
        assert!(speak(&mut Gain::default(), -80.0, 9.0) < -45.0);
    }

    #[test]
    fn it_does_not_jump_and_never_clips() {
        let mut gain = Gain::default();
        speak(&mut gain, -50.0, 4.0);
        // Somebody shouts all of a sudden.
        let mut shout = tone(-4.0);
        gain.apply(&mut shout);
        assert!(shout.iter().all(|sample| sample.abs() <= PEAK));
        let mut next = tone(-4.0);
        gain.apply(&mut next);
        assert!(next.iter().filter(|sample| sample.abs() >= PEAK).count() < 20, "it is turned down, not cut off");
        // A single second of silence changes nothing, because nobody learns from it.
        let before = gain.db();
        for _ in 0..100 {
            gain.apply(&mut [0.0; BLOCK]);
        }
        assert!((gain.db() - before).abs() < f32::EPSILON);
    }
}
