//! The short sounds of the app (spec 8.1). They are made here, so there is no file and no licence to look after.

use std::f32::consts::TAU;

use crate::talk::Chime;

/// One note: how high it is, when it begins, and how loud. Quiet, because they come often.
type Note = (f32, f32, f32);
const UP: [Note; 2] = [(587.33, 0.0, 0.07), (880.0, 0.055, 0.08)];
const DOWN: [Note; 2] = [(783.99, 0.0, 0.045), (587.33, 0.055, 0.04)];
/// The same note twice, a little higher the second time: it asks.
const ASKS: [Note; 2] = [(659.25, 0.0, 0.07), (739.99, 0.075, 0.075)];
/// Seconds until a note is there, until it has faded to a third, and until all of it is over.
const COMES: f32 = 0.004;
const FADES: f32 = 0.03;
const LASTS: f32 = 0.2;

/// The sound for something, with `rate` samples a second.
#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a few samples"
)]
pub fn of(chime: Chime, rate: u32) -> Vec<i16> {
    let notes = match chime {
        Chime::Listening => UP,
        Chime::Done => DOWN,
        Chime::Asks => ASKS,
    };
    let rate = rate as f32;
    let loudness = |at: f32| -> f32 {
        let one = |(pitch, begins, loud): Note| {
            let since = at - begins;
            if since < 0.0 {
                return 0.0;
            }
            let wave = (since * pitch * TAU).sin() + 0.15 * (since * pitch * 2.0 * TAU).sin();
            loud * wave * (since / COMES).min(1.0) * (-since / FADES).exp()
        };
        notes.into_iter().map(one).sum::<f32>() * ((LASTS - at) / 0.02).clamp(0.0, 1.0)
    };
    (0..(rate * LASTS) as usize).map(|i| (loudness(i as f32 / rate) * 32_767.0) as i16).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_are_short_quiet_and_without_a_click() {
        for chime in [Chime::Listening, Chime::Done, Chime::Asks] {
            let sound = of(chime, 24_000);
            assert_eq!(sound.len(), 4_800);
            let loudest = sound.iter().map(|sample| sample.unsigned_abs()).max().unwrap();
            assert!((1_000..4_000).contains(&loudest), "{loudest}");
            assert_eq!((sound[0], sound[4_799]), (0, 0));
            let step = sound.windows(2).map(|pair| (pair[1] - pair[0]).unsigned_abs()).max().unwrap();
            assert!(step < 900, "{step}");
        }
        assert_ne!(of(Chime::Listening, 24_000), of(Chime::Done, 24_000));
        assert_ne!(of(Chime::Listening, 24_000), of(Chime::Asks, 24_000));
    }
}
