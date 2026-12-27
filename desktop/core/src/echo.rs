//! Takes out of the microphone's sound what the loudspeaker plays (spec 8.1, 8.5).
//!
//! The canceller is the one of WebRTC, which every browser uses for calls. It finds out by itself how sound gets from the
//! loudspeaker to the microphone, and takes it away. A little stays behind, most of it in the first seconds, and that can
//! sound like a voice. So this also says whether what is left is only that.
//!
//! With a headset, there is no echo. The canceller finds that out only after some seconds, and until then, music takes the
//! user's voice away with it. So this compares by itself whether the microphone goes up and down together with what is played.

use std::{array, collections::VecDeque, f32::consts::TAU, ops::Range};

use sonora::{
    AudioProcessing, Config, StreamConfig,
    config::{EchoCanceller, EchoCanceller3Config},
};
use sonora_fft::fft4g::Fft4g;

use crate::{
    mouth::Ticks,
    rate::{BLOCK, RATE},
    reference::Reference,
};

/// After the last sound from the loudspeaker, its echo can still be heard for so many blocks: half a second. Bluetooth alone
/// takes a quarter of a second.
const RINGS: usize = 50;
/// Below this, nothing is played.
const SILENCE: f32 = 0.001;
/// After so many blocks with something to hear, 1.5 s, the canceller knows the way of the echo. Until then, a lot of it can get
/// through.
const LEARNS: usize = 150;

/// If the canceller has taken away this much, 14 decibels, nobody but the assistant can have spoken.
const TAKEN: f32 = 0.04;
/// From this likeness on, what is left sounds like what was played.
const ALIKE: f32 = 0.65;
/// It is compared over so many blocks, and may be so many blocks away from where the echo usually is.
const COMPARED: usize = 8;
const AWAY: usize = 3;
/// To find out how long the way of the echo takes, more is compared: 800 ms. No echo is later than half a second.
const LONG: usize = 80;
const LATEST: usize = 50;
/// How often that is done, and how alike both have to be.
const EVERY: usize = 10;
const SURE: f32 = 0.5;

/// Whether there is an echo at all is judged by the last seconds, where every block counts a little less than the one after
/// it, a third after 5 seconds. Two sounds that have nothing to do with each other can be alike for a moment. So after one
/// second, there has to be more likeness than after three. In 240 trials with a headset, a film or music, and somebody who
/// talked all the time, no echo was found. In 720 with a loudspeaker and nobody who talked, it always was, after 1 to 2.3 s.
const FADES: f32 = 0.998;
const A_SECOND: usize = 100;
const AT_FIRST: f32 = 0.85;
const AFTER_LONG: f32 = 0.55;
/// If both are less alike than this after a second, it counts as a headset for the time being.
const UNLIKE: f32 = 0.4;
/// The user can plug in a headset, and Windows takes it for the same loudspeaker. That shows when there has been hardly any
/// likeness for six seconds. The other way round, when the headset is pulled out while the assistant speaks, the last 0.8 s
/// have to be enough, because it must not hear itself. Then all is judged anew.
const GONE: f32 = 0.35;
const LONG_GONE: usize = 60;

/// Whether the microphone hears what is played.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Room {
    /// Too little was played so far to say.
    #[default]
    Unknown,
    /// It does.
    Echoes,
    /// It does not, or hardly: the user wears a headset.
    Silent,
}

pub struct Echo {
    canceller: AudioProcessing,
    reference: Reference,
    /// Blocks since something was played, and in which something was played.
    silent: usize,
    learned: usize,
    spectrum: Spectrum,
    /// What was played, what the microphone has heard, and what is left of it.
    source: Trail,
    heard: Trail,
    left: Trail,
    /// How many blocks the way of the echo takes, if that is known, and what was found the last times.
    way: Option<usize>,
    found: [Option<usize>; 3],
    count: usize,
    together: Together,
    room: Room,
    /// How often in a row there was hardly any likeness.
    unlike: usize,
    /// The microphone was opened again a moment ago.
    again: bool,
}

impl Default for Echo {
    fn default() -> Self {
        Self {
            canceller: canceller(),
            reference: Reference::new(RATE),
            silent: RINGS,
            learned: 0,
            spectrum: Spectrum::new(),
            source: Trail::new(LATEST + LONG),
            heard: Trail::new(LONG),
            left: Trail::new(COMPARED),
            way: None,
            found: [None; 3],
            count: 0,
            together: Together::new(),
            room: Room::Unknown,
            unlike: 0,
            again: false,
        }
    }
}

impl Echo {
    /// The microphone was opened again. It is still the same room, so the time that has passed is no reason to learn anew.
    pub fn begin_anew(&mut self) {
        self.again = true;
    }

    /// Everything that is played, with `rate` samples a second. The first one is heard at `at`. `anew` says that the loudspeaker
    /// has just begun, or has forgotten what it had not played yet.
    pub fn play(&mut self, samples: &[f32], rate: u32, at: Ticks, anew: bool) {
        self.reference.add(samples, rate, at, anew);
    }

    /// Whether it is known already what was played while the microphone recorded the 10 ms from `at` on.
    pub fn is_ready(&self, at: Ticks) -> bool {
        self.reference.is_there(at)
    }

    /// Takes the echo out of the next 10 ms from the microphone, which were recorded from `at` on. `itself` says that the
    /// assistant's voice is among what is played.
    pub fn remove(&mut self, block: &mut [f32; BLOCK], at: Ticks, itself: bool) {
        let (mut source, jumped) = self.reference.take(at);
        let again = std::mem::take(&mut self.again);
        if jumped && !again && self.sounds() {
            self.learned = 0;
        }
        if source.iter().any(|sample| sample.abs() > SILENCE) {
            (self.silent, self.learned) = (0, self.learned + 1);
        } else {
            self.silent += 1;
        }
        self.source.add(&self.spectrum, &source);
        self.heard.add(&self.spectrum, block);
        let (played, heard) = (source, *block);
        // Both can only fail if a block has another length.
        let fine = self.canceller.process_render_f32(&[&played], &mut [&mut source]);
        let left = self.canceller.process_capture_f32(&[&heard], &mut [block]);
        debug_assert!(fine.is_ok() && left.is_ok());
        self.left.add(&self.spectrum, block);
        self.count += 1;
        if self.sounds() {
            self.together.add(&self.heard.bands, &self.source.bands);
            if self.count.is_multiple_of(EVERY) {
                let likeness = self.find_the_way();
                if itself && self.room == Room::Silent && likeness >= AT_FIRST {
                    (self.room, self.together, self.learned) = (Room::Echoes, Together::new(), 0);
                } else {
                    self.find_the_room();
                }
            }
        }
    }

    pub fn room(&self) -> Room {
        self.room
    }

    /// Whether the canceller has heard enough to be trusted.
    pub fn knows_the_way(&self) -> bool {
        self.learned >= LEARNS
    }

    /// Whether something is played, or was just now, so that the microphone can still hear it.
    pub fn sounds(&self) -> bool {
        self.silent < RINGS
    }

    /// How loud the last 30 ms are among the tones of a voice, with the echo and without it.
    pub fn power(&self, with_the_echo: bool) -> f32 {
        if with_the_echo { self.heard.power() } else { self.left.power() }
    }

    /// Whether the canceller has taken away so much that nobody can have spoken over what is played.
    pub fn has_taken_all(&self) -> bool {
        self.left.power() < self.heard.power() * TAKEN
    }

    /// Whether what is left at the moment sounds like what was played.
    pub fn is_left_over(&self) -> bool {
        let ways = self.way.map_or(0..LATEST + 1, |way| way.saturating_sub(AWAY)..(way + AWAY + 1).min(LATEST + 1));
        self.left.alike(&self.source, COMPARED, ways, false).is_some_and(|(_, likeness)| likeness >= ALIKE)
    }

    fn find_the_room(&mut self) {
        let blocks = self.together.blocks;
        if blocks < A_SECOND {
            return;
        }
        let likeness = self.together.likeness();
        #[expect(clippy::cast_precision_loss, reason = "small numbers")]
        let part = ((blocks - A_SECOND) as f32 / (2 * A_SECOND) as f32).min(1.0);
        self.unlike = if likeness < GONE { self.unlike + 1 } else { 0 };
        self.room = match self.room {
            _ if likeness >= AT_FIRST + (AFTER_LONG - AT_FIRST) * part => Room::Echoes,
            Room::Unknown if likeness < UNLIKE => Room::Silent,
            Room::Echoes if likeness < UNLIKE && blocks < 3 * A_SECOND => Room::Silent,
            Room::Echoes if self.unlike > LONG_GONE => Room::Silent,
            room => room,
        };
    }

    /// Looks where the microphone goes up and down together with what is played, and says how much. A new way counts only when
    /// it is found three times in a row.
    fn find_the_way(&mut self) -> f32 {
        let best = self.heard.alike(&self.source, LONG, 0..LATEST + 1, true);
        self.found.rotate_right(1);
        self.found[0] = best.filter(|(_, likeness)| *likeness > SURE).map(|(way, _)| way);
        if let [Some(way), ..] = self.found
            && (self.way.is_none()
                || self.found.iter().all(|found| found.is_some_and(|found| found.abs_diff(way) <= 1)))
        {
            self.way = Some(way);
        }
        best.map_or(0.0, |(_, likeness)| likeness)
    }
}

fn canceller() -> AudioProcessing {
    let mut tuning = EchoCanceller3Config::default();
    // Usually, it lets a voice that begins through only little by little. Here the assistant has to fall silent at once.
    tuning.suppressor.normal_tuning.max_inc_factor = 4.0;
    tuning.suppressor.nearend_tuning.max_inc_factor = 4.0;
    tuning.suppressor.floor_first_increase = 0.001;
    let one_channel = StreamConfig::new(RATE, 1);
    AudioProcessing::builder()
        .config(Config { echo_canceller: Some(EchoCanceller::default()), ..Config::default() })
        .capture_config(one_channel)
        .render_config(one_channel)
        .echo_canceller3_config(tuning)
        .build()
}

/// The sound of 25 ms is taken apart into its tones, 31 Hz from one to the next, and these are put together to bands that
/// get wider towards the top, as in the ear.
const SPAN: usize = 400;
const TONES: usize = 512;
const BANDS: usize = 18;
type Bands = [f32; BANDS];
/// The tones from 250 to 3,800 Hz, in which a voice has almost all of its power.
const VOICE: Range<usize> = 8..123;

struct Spectrum {
    fourier: Fft4g,
    window: [f32; SPAN],
    /// For each band the first tone, and how much each one from there on counts.
    bands: Vec<(usize, Vec<f32>)>,
    /// Makes the sum of the tones a power, where a full one is 1.
    scale: f32,
}

#[expect(clippy::cast_precision_loss, reason = "small numbers")]
impl Spectrum {
    fn new() -> Self {
        let window: [f32; SPAN] = array::from_fn(|i| 0.5 - 0.5 * (TAU * i as f32 / (SPAN - 1) as f32).cos());
        let mel = |hertz: f32| 2_595.0 * (1.0 + hertz / 700.0).log10();
        let (bottom, top) = (mel(150.0), mel(4_500.0));
        let edge = |i: usize| bottom + (top - bottom) * i as f32 / (BANDS + 1) as f32;
        let bands = (0..BANDS).map(|band| {
            let (left, middle, right) = (edge(band), edge(band + 1), edge(band + 2));
            let counts = |tone: usize| {
                let at = mel(tone as f32 * RATE as f32 / TONES as f32);
                ((at - left) / (middle - left)).min((right - at) / (right - middle))
            };
            let first = (0..TONES / 2).find(|tone| counts(*tone) > 0.0).unwrap_or(0);
            (first, (first..TONES / 2).map(counts).take_while(|part| *part > 0.0).collect())
        });
        let scale = 2.0 / (TONES as f32 * window.iter().map(|part| part * part).sum::<f32>());
        Self { fourier: Fft4g::new(TONES), window, bands: bands.collect(), scale }
    }

    /// How loud each band is, in decibels, and the power of the voice.
    fn look(&self, sound: &[f32; SPAN]) -> (Bands, f32) {
        let mut work = [0.0; TONES];
        for ((slot, sample), part) in work.iter_mut().zip(sound).zip(&self.window) {
            *slot = sample * part;
        }
        self.fourier.rdft(&mut work);
        let (pairs, _) = work.as_chunks::<2>();
        let power = |tone: usize| pairs[tone][0] * pairs[tone][0] + pairs[tone][1] * pairs[tone][1];
        let bands = array::from_fn(|band| {
            let (first, parts) = &self.bands[band];
            let sum: f32 = parts.iter().enumerate().map(|(i, part)| part * power(first + i)).sum();
            10.0 * (sum + 1e-9).log10()
        });
        (bands, VOICE.map(power).sum::<f32>() * self.scale)
    }
}

/// The last moments of one sound.
struct Trail {
    last: [f32; SPAN],
    keeps: usize,
    bands: VecDeque<Bands>,
    powers: [f32; 3],
}

impl Trail {
    fn new(keeps: usize) -> Self {
        Self { last: [0.0; SPAN], keeps, bands: VecDeque::with_capacity(keeps + 1), powers: [0.0; 3] }
    }

    fn add(&mut self, spectrum: &Spectrum, block: &[f32; BLOCK]) {
        self.last.copy_within(BLOCK.., 0);
        self.last[SPAN - BLOCK..].copy_from_slice(block);
        let (bands, power) = spectrum.look(&self.last);
        self.bands.push_back(bands);
        if self.bands.len() > self.keeps {
            self.bands.pop_front();
        }
        self.powers.rotate_right(1);
        self.powers[0] = power;
    }

    fn power(&self) -> f32 {
        self.powers.iter().sum::<f32>() / 3.0
    }

    /// Compares the last blocks with those of another sound, which came earlier by one of the `ways`. Says for which way both
    /// are most alike, and how much: 1 means that they go up and down in the same way. With `each`, every band is compared
    /// with its own average, so that it does not count how both sound, but only when.
    fn alike(&self, other: &Self, blocks: usize, ways: Range<usize>, each: bool) -> Option<(usize, f32)> {
        if self.bands.len() < blocks || other.bands.len() < blocks + ways.end - 1 {
            return None;
        }
        let part = |trail: &Self, earlier: usize| {
            let end = trail.bands.len() - earlier;
            evened(trail.bands.range(end - blocks..end), each)
        };
        let mine = part(self, 0);
        let size = |values: &[f32]| values.iter().map(|value| value * value).sum::<f32>();
        let mine_size = size(&mine);
        ways.map(|way| {
            let theirs = part(other, way);
            let both: f32 = mine.iter().zip(&theirs).map(|(a, b)| a * b).sum();
            (way, both / (mine_size * size(&theirs) + 1e-9).sqrt())
        })
        .max_by(|(_, a), (_, b)| a.total_cmp(b))
    }
}

/// How the bands of the microphone go up and down together with those of what was played, for each way that the echo can take.
struct Together {
    blocks: usize,
    ways: [Pair; LATEST + 1],
}

/// All that has to be known about two sounds to say how alike they are. The older blocks fade away.
#[derive(Clone, Copy, Default)]
struct Pair {
    /// How much all blocks count together.
    weight: f32,
    /// For each of the two, the sum of each band and of all squares.
    sums: [(Bands, f32); 2],
    /// The sum of both multiplied.
    both: f32,
}

impl Pair {
    fn add(&mut self, heard: &Bands, played: &Bands) {
        self.weight = self.weight * FADES + 1.0;
        for ((sums, squares), bands) in self.sums.iter_mut().zip([heard, played]) {
            for (sum, value) in sums.iter_mut().zip(bands) {
                *sum = *sum * FADES + value;
            }
            *squares = *squares * FADES + times(bands, bands);
        }
        self.both = self.both * FADES + times(heard, played);
    }

    /// 1 means that they go up and down in the same way, 0 that they have nothing to do with each other.
    #[expect(clippy::cast_precision_loss, reason = "a small number")]
    fn likeness(&self) -> f32 {
        let [heard, played] = &self.sums;
        let varies = |(sums, squares): &(Bands, f32)| squares - times(sums, sums) / self.weight;
        let (a, b) = (varies(heard), varies(played));
        // A sound that never gets louder or softer cannot be compared.
        let least = self.weight * BANDS as f32;
        if a < least || b < least {
            0.0
        } else {
            (self.both - times(&heard.0, &played.0) / self.weight) / (a * b).sqrt()
        }
    }
}

fn times(a: &Bands, b: &Bands) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

impl Together {
    fn new() -> Self {
        Self { blocks: 0, ways: [Pair::default(); LATEST + 1] }
    }

    fn add(&mut self, heard: &VecDeque<Bands>, played: &VecDeque<Bands>) {
        let Some(heard) = heard.back() else { return };
        self.blocks += 1;
        // What was played before the microphone was opened is not known.
        for (way, played) in self.ways.iter_mut().zip(played.iter().rev()) {
            way.add(heard, played);
        }
    }

    /// How alike both are for the way for which they are most alike.
    fn likeness(&self) -> f32 {
        self.ways.iter().map(Pair::likeness).fold(0.0, f32::max)
    }
}

/// All values without their average, or without the average of their band.
#[expect(clippy::cast_precision_loss, reason = "small numbers")]
fn evened<'a>(bands: impl ExactSizeIterator<Item = &'a Bands> + Clone, each: bool) -> Vec<f32> {
    let count = bands.len() as f32;
    let mut average: Bands = array::from_fn(|band| bands.clone().map(|values| values[band]).sum::<f32>() / count);
    if !each {
        average = [average.iter().sum::<f32>() / BANDS as f32; BANDS];
    }
    bands.flat_map(|values| array::from_fn::<f32, BANDS, _>(|band| values[band] - average[band])).collect()
}
