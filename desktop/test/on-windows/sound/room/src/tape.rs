//! A recording that knows when each of its samples was heard. Needs no Windows.

use crate::sound::RATE;

/// A second, in the steps of 100 ns that Windows uses for sound.
pub const SECOND: i64 = 10_000_000;

/// How long sound needs from a loudspeaker to the microphone of the same line, by the times of Windows: 20 ms in the driver
/// (DELAY in driver/cable.h), and 64 samples that Windows' own sound engine holds back without saying so.
pub const LINE: i64 = SECOND / 50 + ticks(64);

pub const fn ticks(samples: usize) -> i64 {
    samples as i64 * SECOND / RATE as i64
}

#[derive(Default)]
pub struct Tape {
    /// For each part that arrived: where it stands, when it was heard, and when it arrived.
    pub parts: Vec<(usize, i64, i64)>,
    pub sound: Vec<f32>,
    /// How often Windows had lost something before a part.
    pub gaps: usize,
    /// How many parts came without a valid time.
    pub unsure: usize,
    /// For what is played: how many samples were left when it was the closest.
    pub least_left: u32,
    /// The number that Windows gave to the first sample.
    first: Option<usize>,
}

impl Tape {
    /// `place` is where Windows counts the first new sample. What it has lost becomes silence.
    pub fn add(&mut self, place: usize, when: i64, now: i64, new: &[f32]) {
        let place = place.saturating_sub(*self.first.get_or_insert(place));
        self.gaps += usize::from(place > self.sound.len());
        self.sound.resize(place.max(self.sound.len()), 0.0);
        self.parts.push((self.sound.len(), when, now));
        self.sound.extend(new);
    }

    /// Where the sample stands that was heard at this time, also if it has not arrived yet.
    pub fn place(&self, when: i64) -> usize {
        let next = self.parts.partition_point(|part| part.1 <= when);
        let Some((place, began, _)) = self.parts.get(next.saturating_sub(1)) else { return 0 };
        (*place as i64 + (when - began) * RATE as i64 / SECOND).max(0) as usize
    }

    /// When this sample was heard.
    pub fn time(&self, place: usize) -> i64 {
        let next = self.parts.partition_point(|part| part.0 <= place);
        let Some((from, began, _)) = self.parts.get(next.saturating_sub(1)) else { return 0 };
        began + (place as i64 - *from as i64) * SECOND / RATE as i64
    }

    /// What was heard between two places. What has not arrived is silence.
    pub fn part(&self, from: usize, to: usize) -> Vec<f32> {
        (from..to).map(|i| self.sound.get(i).copied().unwrap_or(0.0)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_and_places_belong_together() {
        let mut tape = Tape::default();
        assert_eq!((tape.place(5), tape.time(5)), (0, 0));
        tape.add(7, SECOND, SECOND, &[1.0; 480]);
        tape.add(487, SECOND + SECOND / 100, SECOND, &[1.0; 480]);
        assert_eq!(tape.gaps, 0);
        // Windows has lost 480 samples.
        tape.add(1_447, SECOND + 3 * SECOND / 100, SECOND, &[1.0; 480]);
        assert_eq!((tape.gaps, tape.sound.len()), (1, 1_920));
        assert_eq!(tape.part(959, 961), [1.0, 0.0]);
        assert_eq!(tape.part(1_919, 1_921), [1.0, 0.0], "the future is silent");
        for place in [0, 240, 959, 1_500, 4_800] {
            assert_eq!(tape.time(place), SECOND + place as i64 * SECOND / RATE as i64);
            assert!(tape.place(tape.time(place)).abs_diff(place) <= 1);
        }
    }
}
