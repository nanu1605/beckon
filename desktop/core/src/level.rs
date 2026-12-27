//! How loud a sound is, for the orb (spec 8.1, 15.6): from 0 to 1, up quickly and down a little slower.

/// Below this, in decibels under full scale, the orb does not move, and from the other on it moves as far as it can. A voice at
/// a usual distance lies in between, and so does what the assistant says.
const QUIET_DB: f32 = -50.0;
const LOUD_DB: f32 = -14.0;
/// How much of the way to a new value it goes in 20 ms.
const UP: f32 = 0.6;
const DOWN: f32 = 0.18;

#[derive(Default)]
pub struct Level(f32);

impl Level {
    /// Takes the next 20 ms, and says how far the orb moves now.
    pub fn hear(&mut self, sound: &[i16]) -> f32 {
        let power = sound.iter().map(|s| f64::from(*s) * f64::from(*s)).sum::<f64>() / sound.len().max(1) as f64;
        #[expect(clippy::cast_possible_truncation, reason = "the orb needs no more")]
        let db = (10.0 * (power / (32_768.0 * 32_768.0)).max(1e-10).log10()) as f32;
        let to = ((db - QUIET_DB) / (LOUD_DB - QUIET_DB)).clamp(0.0, 1.0);
        self.0 += (to - self.0) * if to > self.0 { UP } else { DOWN };
        if self.0 < 0.004 {
            self.0 = 0.0;
        }
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 20 ms of a tone. Its loudness lies 3 decibels below its peak.
    fn tone(peak: f32) -> Vec<i16> {
        #[expect(clippy::cast_possible_truncation, reason = "a sample")]
        (0_u16..320).map(|i| (peak * 32_767.0 * (f32::from(i) * 0.4).sin()) as i16).collect()
    }

    #[test]
    fn it_rises_at_once_and_falls_gently() {
        let mut level = Level::default();
        assert!(level.hear(&tone(0.0)).abs() < f32::EPSILON);
        let first = level.hear(&tone(0.3));
        assert!(first > 0.5, "within one picture of the orb: {first}");
        for _ in 0..5 {
            level.hear(&tone(0.3));
        }
        let top = level.hear(&tone(0.3));
        assert!((0.9..=1.0).contains(&top), "{top}");
        let falling: Vec<f32> = (0..50).map(|_| level.hear(&tone(0.0))).collect();
        assert!(falling[0] > 0.7 && falling[10] < 0.2, "{falling:?}");
        assert!(falling.windows(2).all(|pair| pair[1] <= pair[0]) && falling[49].abs() < f32::EPSILON);
    }

    #[test]
    fn a_soft_voice_moves_it_less_than_a_loud_one() {
        let steady = |peak| {
            let mut level = Level::default();
            (0..40).map(|_| level.hear(&tone(peak))).last().unwrap()
        };
        let (soft, usual, loud) = (steady(0.01), steady(0.08), steady(0.4));
        assert!(0.05 < soft && soft + 0.2 < usual && usual + 0.1 < loud, "{soft} {usual} {loud}");
    }
}
