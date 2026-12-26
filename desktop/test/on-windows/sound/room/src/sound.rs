//! What happens to sound between a loudspeaker and a microphone, and how it is measured. Needs no Windows.

pub const RATE: usize = 48_000;

pub fn from_db(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}

pub fn to_db(level: f32) -> f32 {
    20.0 * level.max(1e-6).log10()
}

pub fn rms(sound: &[f32]) -> f32 {
    (sound.iter().map(|s| f64::from(s * s)).sum::<f64>() / sound.len().max(1) as f64).sqrt() as f32
}

/// Always the same numbers, so that a run can be repeated.
pub struct Dice(u32);

impl Dice {
    pub fn new(seed: u32) -> Self {
        Self(seed)
    }

    /// Between -1 and 1.
    pub fn roll(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as f32 / u32::MAX as f32 * 2.0 - 1.0
    }
}

/// Noise that is different for each seed. In a recording, one can tell for every sample whether it is the right one.
pub fn noise(seed: u32, samples: usize) -> Vec<f32> {
    let mut dice = Dice::new(seed.wrapping_mul(2_654_435_761) | 1);
    (0..samples).map(|_| 0.15 * dice.roll()).collect()
}

/// The way from a small loudspeaker to a microphone in the same room: the loudspeaker has no bass and distorts a little when
/// it is loud, and the walls give back what they hear for `tail_ms`.
pub struct Echo {
    gain: f32,
    reflections: Vec<(usize, f32)>,
    past: Vec<f32>,
    at: usize,
    low: f32,
    high: f32,
}

impl Echo {
    /// `db` says how much louder than the loudspeaker a voice arrives at the microphone, as a whole.
    pub fn new(db: f32, tail_ms: usize) -> Self {
        let mut dice = Dice::new(7);
        let tail = (tail_ms * RATE / 1_000).max(1);
        let mut reflections = vec![(0, 1.0)];
        for _ in 0..if tail_ms > 0 { 160 } else { 0 } {
            let when = ((dice.roll() + 1.0) / 2.0 * tail as f32) as usize;
            // After the whole tail, a reflection is 60 dB weaker.
            reflections.push((when, 0.35 * dice.roll() * 10f32.powf(-3.0 * when as f32 / tail as f32)));
        }
        let mut echo = Self { gain: 1.0, reflections, past: vec![0.0; tail + 1], at: 0, low: 0.0, high: 0.0 };
        // The small loudspeaker takes away a part of every voice, and the walls add something. Both are measured here.
        let voice = voice(2 * RATE);
        let heard: Vec<f32> = voice.iter().map(|s| echo.next(*s)).collect();
        echo.gain = from_db(db) * rms(&voice[RATE..]) / rms(&heard[RATE..]);
        (echo.past, echo.low, echo.high) = (vec![0.0; tail + 1], 0.0, 0.0);
        echo
    }

    /// Takes what the loudspeaker plays, sample by sample, and returns what arrives at the microphone.
    pub fn next(&mut self, played: f32) -> f32 {
        let distorted = (1.5 * played).tanh() / 1.5;
        self.low += 0.65 * (distorted - self.low); // hardly anything above about 8 kHz
        self.high += 0.026 * (self.low - self.high); // and hardly anything below about 200 Hz
        self.at = (self.at + 1) % self.past.len();
        self.past[self.at] = self.low - self.high;
        let n = self.past.len();
        self.gain * self.reflections.iter().map(|(back, a)| a * self.past[(self.at + n - back) % n]).sum::<f32>()
    }
}

/// Noise that is as loud and as low as a voice. The small loudspeaker of `Echo` takes away nearly 3 dB of it, as it does with
/// recorded speech.
fn voice(samples: usize) -> Vec<f32> {
    let mut dice = Dice::new(3);
    let (mut low, mut deep) = (0.0, 0.0);
    (0..samples)
        .map(|_| {
            low += 0.02 * (dice.roll() - low);
            deep += 0.01 * (low - deep);
            1.9 * (low - deep)
        })
        .collect()
}

/// Changes the rate of a recording to the one of the room.
pub fn to_room_rate(sound: &[f32], from: usize) -> Vec<f32> {
    if from == RATE {
        return sound.to_vec();
    }
    let step = from as f64 / RATE as f64;
    let pass = step.recip().min(1.0); // when there are more samples than needed, what they cannot carry goes first
    let reach = (16.0 / pass).ceil() as isize;
    (0..(sound.len() as f64 / step) as usize)
        .map(|i| {
            let t = i as f64 * step;
            let near = t.floor() as isize;
            (near - reach + 1..=near + reach)
                .filter(|j| (0..sound.len() as isize).contains(j))
                .map(|j| {
                    let d = t - j as f64;
                    let x = std::f64::consts::PI * d * pass;
                    let sinc = if x.abs() < 1e-9 { 1.0 } else { x.sin() / x };
                    let window = 0.5 + 0.5 * (std::f64::consts::PI * d / reach as f64).cos();
                    f64::from(sound[j as usize]) * sinc * window * pass
                })
                .sum::<f64>() as f32
        })
        .collect()
}

/// Sound has to be loud for two of these pieces, one after the other. So a click does not count.
const PIECE: usize = RATE / 100;

/// The first and the last sample with sound.
pub fn sound_in(recording: &[f32], over_db: f32) -> Option<(usize, usize)> {
    let limit = f64::from(from_db(over_db));
    let mut sums = vec![0.0];
    sums.extend(recording.iter().scan(0.0, |sum, s| {
        *sum += f64::from(s * s);
        Some(*sum)
    }));
    let loud = |from: usize| sums[from + PIECE] - sums[from] > limit * limit * PIECE as f64;
    let heard = |i: &usize| f64::from(recording[*i].abs()) > limit;
    let end = (recording.len() + 1).checked_sub(2 * PIECE)?;
    let first = (0..end).find(|i| heard(i) && loud(*i) && loud(i + PIECE))?;
    let last = (0..end).rev().find(|i| heard(&(i + 2 * PIECE - 1)) && loud(*i) && loud(i + PIECE))?;
    Some((first, last + 2 * PIECE))
}

/// Where the first silence begins that lasts at least for so many samples.
pub fn silence_in(recording: &[f32], over_db: f32, samples: usize) -> Option<usize> {
    let mut at = 0usize;
    loop {
        // What is still heard at the beginning belongs to the sound before.
        let from = at.saturating_sub(2 * PIECE);
        match sound_in(recording.get(from..at + samples)?, over_db) {
            Some((_, end)) if from + end > at => at = from + end,
            _ => return Some(at),
        }
    }
}

/// Where a part of the noise begins in a recording, how loud it is there compared with the original, and how much of what is
/// there is something else. `None` if it is not in it.
pub fn find(part: &[f32], recording: &[f32]) -> Option<(usize, f32, f32)> {
    let power: f32 = part.iter().map(|s| s * s).sum();
    let places = recording.len().checked_sub(part.len())?;
    let score = |at: usize| part.iter().zip(&recording[at..]).map(|(a, b)| a * b).sum::<f32>() / power;
    let at = (0..=places).max_by(|a, b| score(*a).total_cmp(&score(*b)))?;
    let gain = score(at);
    let rest = part.iter().zip(&recording[at..]).map(|(a, b)| (b - gain * a).powi(2)).sum::<f32>();
    let other = (rest / power).sqrt() / gain.max(1e-6);
    (gain > 1e-4 && other < 0.5).then_some((at, gain, other))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noise_is_found_to_the_sample_also_when_it_is_quiet() {
        let part = noise(1, 4_800);
        let mut recording: Vec<f32> = noise(2, RATE / 2).iter().map(|s| s * 0.001).collect();
        for (i, s) in part.iter().enumerate() {
            recording[12_345 + i] += 0.05 * s;
        }
        let (at, gain, other) = find(&part, &recording).unwrap();
        assert_eq!(at, 12_345);
        assert!((to_db(gain) - to_db(0.05)).abs() < 0.2 && other < 0.03);
        assert_eq!(find(&part, &vec![0.0; RATE / 2]), None);
        assert_eq!(find(&part, &noise(2, RATE / 2)), None);
    }

    #[test]
    fn a_recording_at_another_rate_keeps_its_length_pitch_and_level() {
        for from in [16_000, 22_050, 24_000, 44_100, 96_000] {
            let tone: Vec<f32> =
                (0..from).map(|i| (2.0 * std::f32::consts::PI * 1_000.0 * i as f32 / from as f32).sin()).collect();
            let room = to_room_rate(&tone, from);
            assert!(room.len().abs_diff(RATE) <= 1);
            let middle = &room[RATE / 4..RATE / 4 * 3];
            assert!((to_db(rms(middle)) + 3.01).abs() < 0.1, "{from}: {}", to_db(rms(middle)));
            let crossings = middle.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
            assert!(crossings.abs_diff(500) <= 1, "{from}: {crossings}");
        }
    }

    #[test]
    fn the_echo_of_a_voice_is_as_loud_as_asked_for_and_dies_away() {
        let voice = voice(2 * RATE);
        for db in [0.0, -12.0, -30.0] {
            for tail in [0, 200] {
                let mut echo = Echo::new(db, tail);
                let heard: Vec<f32> = voice.iter().map(|s| echo.next(*s)).collect();
                let level = to_db(rms(&heard[RATE..])) - to_db(rms(&voice[RATE..]));
                assert!((level - db).abs() < 0.5, "{db}: {level}");
                let after: Vec<f32> = (0..RATE / 2).map(|_| echo.next(0.0)).collect();
                assert!(rms(&after[RATE / 4..]) < 0.01 * rms(&heard[RATE..]), "it dies away");
            }
        }
    }

    #[test]
    fn first_and_last_sound() {
        let mut recording = vec![0.0f32; RATE];
        recording[100] = 1.0; // a click
        for s in &mut recording[9_700..19_300] {
            *s = 0.1;
        }
        for cut in [0, 7, 333, 9_700] {
            assert_eq!(sound_in(&recording[cut..], -45.0), Some((9_700 - cut, 19_300 - cut)));
        }
        assert_eq!(sound_in(&recording[..19_300], -45.0), Some((9_700, 19_300)));
        assert_eq!(sound_in(&recording[..9_800], -45.0), None);
        assert_eq!(sound_in(&vec![0.0; RATE], -45.0), None);
        assert_eq!(sound_in(&[], -45.0), None);
        // It falls silent for a moment at 14,000, and for good at 19,300.
        recording[14_000..16_000].fill(0.0);
        assert_eq!(silence_in(&recording[9_700..], -45.0, 1_900), Some(4_300));
        assert_eq!(silence_in(&recording[9_700..], -45.0, 4_800), Some(9_600));
        assert_eq!(silence_in(&recording, -45.0, 4_800), Some(0));
        assert_eq!(silence_in(&recording[9_700..22_000], -45.0, 4_800), None, "it could still go on");
    }
}
