//! Takes out of the microphone's sound what the loudspeaker plays (spec 8.1, 8.5).
//!
//! The canceller is the one of WebRTC, which every browser uses for calls. It finds out by itself how sound gets from the
//! loudspeaker to the microphone, and takes it away. A little stays behind, most of it in the first seconds, and that can
//! sound like a voice. So this also says whether what is left is only that.
//!
//! With a headset, there is no echo. The canceller finds that out only after some seconds, and until then, music takes the
//! user's voice away with it. So this compares by itself whether the microphone goes up and down together with what is played.

use std::{array, collections::VecDeque, f32::consts::TAU, ops::Range};

use sonora_fft::fft4g::Fft4g;

use crate::{
    canceller::Canceller,
    mouth::Ticks,
    over::Over,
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
/// As long as the way is not known, it is taken for a short one. What the assistant says arrives within so many blocks.
const USUAL_WAY: usize = 1;
const ARRIVES: usize = 4;
/// Whether the canceller has lost the way is judged by so many blocks of what is left after its first step.
/// Then it goes up and down just as what was played does. Somebody who speaks over it changes that.
const COMPARED_FIRST: usize = 16;
const JUST_LIKE_IT: f32 = 0.8;
/// How often that is done, and how alike both have to be.
const EVERY: usize = 10;
const SURE: f32 = 0.5;
/// The silence before the first word makes everything alike that begins after it, also the user's voice. So what the assistant
/// says is compared without its silent moments as soon as half of the 800 ms are left. With a headset, the user's voice was then
/// hardly ever more alike than 0.6. The assistant's own voice from a loudspeaker had 0.8, and 0.7 beside a fan.
const HEARD: f32 = 0.6;
const PULLED_OUT: f32 = 0.7;

/// Whether there is an echo at all is judged by the last seconds, where every block counts a little less than the one after
/// it, a third after 5 seconds. Two sounds that have nothing to do with each other can be alike for a moment. So after one
/// second, there has to be more likeness than after three. Over a film from the loudspeaker, it should be quicker, because what
/// is heard waits for two seconds only and then counts as the user. But with 0.5 after two seconds, an echo that was not there
/// was found in 32 of 900 trials with a headset, instead of 4.
const FADES: f32 = 0.998;
const A_SECOND: usize = 100;
const AT_FIRST: f32 = 0.85;
const AFTER_LONG: f32 = 0.55;
/// The user's voice makes both unlike, and so does a fan. So the quiet moments are compared once more by themselves. Below
/// `UNLIKE` it is a headset, from `A_LITTLE` on a loudspeaker, and in between it stays unknown. The first number counts after one
/// quiet second, the other after four: the longer it was quiet, the less is alike by chance. In 900 trials with a headset, a film
/// or music, and somebody who talked, both were alike by at most 0.21 after one second and 0.07 after four. With a loudspeaker
/// that is quieter than a loud fan, it is 0.1 to 0.5.
const UNLIKE: [f32; 2] = [0.15, 0.07];
const A_LITTLE: [f32; 2] = [0.25, 0.11];
/// If all moments together are more alike than this, it is no headset, whatever the quiet ones say: a loud echo is in none of
/// them.
const TOO_ALIKE: f32 = 0.4;
/// It is quiet when it is hardly louder, 10 decibels, than in the quietest moment of the last one or two seconds, and also for so
/// many blocks before and afterwards. Perfect silence, as some microphones give it at the beginning, says nothing about a room.
const AUDIBLE: f32 = 10.0;
const AROUND: usize = 10;
const NOTHING: f32 = 1e-9;
/// The user can plug in a headset, and Windows takes it for the same loudspeaker. That shows when there has been hardly any
/// likeness for six quiet seconds. The other way round, when the headset is pulled out while the assistant speaks, the last 0.8 s
/// have to be enough, because it must not hear itself. In a noisy room, both are less alike. But the way of an echo stays the
/// same: with a headset, no way was found more than 9 times in a row in 600 trials, and with a loudspeaker mostly 35 times. Then
/// all is judged anew.
const LONG_GONE: usize = 60;
const STEADY: usize = 10;

/// If the assistant was hardly heard so far, and the microphone gets so much louder now, 10 decibels, somebody speaks over it,
/// even if it is not known yet whether there is an echo. That can be said after so many blocks of its voice, and what was loud
/// fades by 1 decibel in a second. A voice takes a moment to swell, so it is compared with what was heard up to 150 ms before. It
/// counts up to the next word.
const TOPS: f32 = 10.0;
const HAS_SPOKEN: usize = 70;
const LESS: f32 = 0.9977;
const SWELLS: usize = 15;
const A_CLICK: usize = 6;
const HOLDS: usize = 30;

/// Whose voice the microphone hears.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Whose {
    /// Nothing of the assistant is in it. So if there is a voice, it is that of the user.
    #[default]
    TheUsers,
    /// The assistant speaks, and a voice can be its own one.
    Unclear,
    /// It does, and somebody speaks over it.
    OverIt,
}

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
    canceller: Canceller,
    reference: Reference,
    /// Blocks since something was played, and in which something was played.
    silent: usize,
    learned: usize,
    spectrum: Spectrum,
    /// What was played, what the microphone has heard, what is left of it after the first step of the canceller, and what at the end.
    source: Trail,
    heard: Trail,
    first: Trail,
    left: Trail,
    /// How many blocks the way of the echo takes, if that is known, what was found the last time, and how often in a row.
    way: Option<usize>,
    found: Option<usize>,
    steady: usize,
    count: usize,
    together: Together,
    /// The same for the quiet moments, for how many blocks it has been quiet, and how loud the quietest moment was in this
    /// second and in the one before.
    in_quiet: Together,
    quiet: usize,
    quietest: [f32; 2],
    /// For how many blocks the assistant has spoken, how loud it was at most at the microphone, what comes to that later, and for
    /// how many blocks nobody has been much louder.
    spoken: usize,
    loudest: f32,
    swells: VecDeque<f32>,
    below: usize,
    room: Room,
    /// How often in a row there was hardly any likeness in a quiet moment, and how much there was in the last 0.8 s.
    unlike: usize,
    lately: f32,
    /// The same only for the moments in which something was played, if that was long enough.
    while_played: Option<f32>,
    /// The microphone was opened again a moment ago.
    again: bool,
    /// It has given something since then. Until it does, perfect silence says nothing about the room.
    alive: bool,
    over: Over,
    /// The way of the echo that it goes by.
    over_way: Option<usize>,
}

impl Default for Echo {
    fn default() -> Self {
        Self {
            canceller: Canceller::default(),
            reference: Reference::new(RATE),
            silent: RINGS,
            learned: 0,
            spectrum: Spectrum::new(),
            source: Trail::new(LATEST + LONG),
            heard: Trail::new(LONG),
            first: Trail::new(COMPARED_FIRST),
            left: Trail::new(COMPARED),
            way: None,
            found: None,
            steady: 0,
            count: 0,
            together: Together::new(),
            in_quiet: Together::new(),
            quiet: 0,
            quietest: [1.0; 2],
            spoken: 0,
            loudest: 0.0,
            swells: VecDeque::with_capacity(SWELLS + 1),
            below: HOLDS,
            room: Room::Unknown,
            unlike: 0,
            lately: 0.0,
            while_played: None,
            again: false,
            alive: false,
            over: Over::default(),
            over_way: None,
        }
    }
}

impl Echo {
    /// The microphone was opened again. It is still the same room, so the time that has passed is no reason to learn anew. But the
    /// volume can be another one. And if it is not known yet whether there is an echo, what was heard before only made it unclear.
    pub fn begin_anew(&mut self) {
        (self.again, self.alive) = (true, false);
        self.over.forget_the_moment();
        (self.spoken, self.loudest) = (0, 0.0);
        if self.room == Room::Unknown {
            (self.together, self.in_quiet) = (Together::new(), Together::new());
        }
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
        let (source, jumped) = self.reference.take(at);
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
        self.canceller.play(&source);
        let first = self.canceller.remove(block);
        self.first.add(&self.spectrum, &first);
        self.left.add(&self.spectrum, block);
        self.count += 1;
        self.alive |= self.heard.power() > NOTHING;
        self.look_for_quiet();
        self.look_for_a_louder_voice(itself);
        if self.sounds() && self.alive {
            self.together.add(&self.heard.bands, &self.source.bands, 0);
            if self.is_quiet() {
                self.in_quiet.add(&self.heard.bands, &self.source.bands, AROUND);
            }
            if self.count.is_multiple_of(EVERY) {
                self.lately = self.find_the_way();
                self.while_played = self.heard.alike_while_played(&self.source, LONG, 0..LATEST + 1);
                let hears = self.while_played.is_some_and(|likeness| likeness >= PULLED_OUT) || self.steady >= STEADY;
                if itself && self.room == Room::Silent && hears {
                    (self.room, self.learned, self.spoken, self.below) = (Room::Echoes, 0, 0, HOLDS);
                    (self.together, self.in_quiet) = (Together::new(), Together::new());
                } else {
                    self.find_the_room();
                }
            }
        }
    }

    pub fn room(&self) -> Room {
        self.room
    }

    /// Whether somebody speaks over the assistant, which is hardly heard at the microphone.
    pub fn is_topped(&self) -> bool {
        self.below < HOLDS
    }

    /// Whether the microphone has gone up and down together with what is played just now.
    pub fn hears_it(&self) -> bool {
        self.while_played.map_or(self.lately > SURE, |likeness| likeness > HEARD)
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

    /// Whether somebody speaks over the assistant. This has to be asked for every block in which its voice can be in the microphone.
    /// `voice` says whether the speech detection hears one in what is left.
    pub fn is_talked_over(&mut self, voice: bool) -> bool {
        if let Some(way) = self.way {
            let usual = self.over_way.get_or_insert(way);
            // A voice that is heard at the same time can hide it for a while. That is no other way.
            if self.steady >= STEADY {
                *usual = way;
            }
        }
        let way = self.over_way.unwrap_or(USUAL_WAY);
        // It comes straight and from the nearest walls.
        let mut arrives = [f32::MIN; BANDS];
        for played in self.source.bands.iter().rev().skip(way).take(ARRIVES) {
            arrives.iter_mut().zip(played).for_each(|(arrives, played)| *arrives = arrives.max(*played));
        }
        // While the canceller learns the way anew, a lot more is left than usual, and nobody has to have spoken.
        let knows = self.knows_the_way();
        let (Some(heard), Some(left)) = (self.heard.bands.back(), self.first.bands.back()) else { return false };
        let (first, source) = (&self.first, &self.source);
        let ways = way.saturating_sub(AWAY)..(way + AWAY + 1).min(LATEST + 1);
        let sounds_like_it =
            || first.alike(source, COMPARED_FIRST, ways, false).is_some_and(|(_, alike)| alike >= JUST_LIKE_IT);
        self.over.hear(&arrives, heard, left, voice, sounds_like_it) && knows
    }

    /// It was not so, or it was only a cough.
    pub fn was_not_talked_over(&mut self) {
        self.over.was_wrong();
    }

    /// It was somebody.
    pub fn was_talked_over(&mut self) {
        self.over.was_right();
    }

    pub fn how_sure(&self) -> [(f32, f32); 2] {
        self.over.how_sure()
    }

    /// The same for a block in which it cannot be.
    pub fn is_not_talked_over(&mut self) {
        if let Some(heard) = self.first.bands.back() {
            self.over.rest(heard);
        }
    }

    fn look_for_quiet(&mut self) {
        let power = self.heard.power();
        if self.count.is_multiple_of(A_SECOND) {
            self.quietest = [1.0, self.quietest[0]];
        }
        if power > NOTHING {
            self.quietest[0] = self.quietest[0].min(power);
        }
        self.quiet = if !self.alive || power > self.quietest_moment() * AUDIBLE { 0 } else { self.quiet + 1 };
    }

    /// How loud it was in the quietest moment of the last one or two seconds.
    fn quietest_moment(&self) -> f32 {
        self.quietest[0].min(self.quietest[1])
    }

    fn is_quiet(&self) -> bool {
        self.quiet > 2 * AROUND
    }

    fn look_for_a_louder_voice(&mut self, itself: bool) {
        let power = self.heard.power();
        // From a loudspeaker, it can also have become louder because the user has turned up the volume.
        let hardly_heard = self.spoken >= HAS_SPOKEN && self.loudest < self.quietest_moment() * AUDIBLE;
        let tops = itself && hardly_heard && power > self.loudest * TOPS && !self.hears_it();
        self.below = if tops { 0 } else { self.below.saturating_add(1) };
        if !itself || self.silent >= COMPARED {
            self.swells.clear();
            return;
        }
        self.swells.push_back(power);
        if self.swells.len() > SWELLS {
            // What is over sooner than any sound of a voice was a key, or a cup on the table.
            let before = self.swells.iter().take(A_CLICK).copied().fold(f32::MAX, f32::min);
            self.swells.pop_front();
            if !self.is_topped() {
                self.spoken += 1;
                self.loudest = (self.loudest * LESS).max(before);
            }
        }
    }

    fn find_the_room(&mut self) {
        let blocks = self.together.blocks;
        if blocks < A_SECOND {
            return;
        }
        let likeness = self.together.likeness();
        #[expect(clippy::cast_precision_loss, reason = "small numbers")]
        let part = ((blocks - A_SECOND) as f32 / (2 * A_SECOND) as f32).min(1.0);
        let (in_quiet, quiet_blocks) = (self.in_quiet.likeness(), self.in_quiet.blocks);
        // The longer it was quiet, the less can be alike by chance.
        #[expect(clippy::cast_precision_loss, reason = "small numbers")]
        let surer = (quiet_blocks.saturating_sub(A_SECOND) as f32 / (3 * A_SECOND) as f32).min(1.0);
        let limit = |[first, later]: [f32; 2]| first + (later - first) * surer;
        let (unlike, a_little) = (limit(UNLIKE), limit(A_LITTLE));
        if in_quiet >= unlike {
            self.unlike = 0;
        } else if self.is_quiet() {
            self.unlike += 1;
        }
        let nothing = quiet_blocks >= A_SECOND && in_quiet < unlike;
        self.room = match self.room {
            _ if likeness >= AT_FIRST + (AFTER_LONG - AT_FIRST) * part => Room::Echoes,
            _ if quiet_blocks >= A_SECOND * 3 / 2 && in_quiet >= a_little => Room::Echoes,
            room if likeness >= TOO_ALIKE => room,
            Room::Unknown if nothing => Room::Silent,
            // It was only alike by chance.
            Room::Echoes if nothing && blocks < 4 * A_SECOND || self.unlike > LONG_GONE => Room::Silent,
            room => room,
        };
    }

    /// Looks where the microphone goes up and down together with what is played, and says how much. A new way counts only when
    /// it is found three times in a row.
    fn find_the_way(&mut self) -> f32 {
        let best = self.heard.alike(&self.source, LONG, 0..LATEST + 1, true);
        let way = best.filter(|(_, likeness)| *likeness > SURE).map(|(way, _)| way);
        let same = way.zip(self.found).is_some_and(|(now, before)| now.abs_diff(before) <= 1);
        self.steady = if same { self.steady + 1 } else { usize::from(way.is_some()) };
        self.found = way;
        if self.steady >= 3 || self.way.is_none() {
            self.way = way.or(self.way);
        }
        best.map_or(0.0, |(_, likeness)| likeness)
    }
}

/// The sound of 25 ms is taken apart into its tones, 31 Hz from one to the next, and these are put together to bands that
/// get wider towards the top, as in the ear.
const SPAN: usize = 400;
const TONES: usize = 512;
pub const BANDS: usize = 18;
/// Below this sum of all bands, 45 decibels less than that of a usual voice, a block is silent.
const SILENT_BANDS: f32 = -45.0 * BANDS as f32;
pub type Bands = [f32; BANDS];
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

    /// How alike both are in those of the last blocks in which the other one is not silent, if that is at least half of them.
    fn alike_while_played(&self, other: &Self, blocks: usize, ways: Range<usize>) -> Option<f32> {
        if self.bands.len() < blocks || other.bands.len() < blocks + ways.end - 1 {
            return None;
        }
        let mine = self.bands.range(self.bands.len() - blocks..);
        let likeness = |way: usize| {
            let end = other.bands.len() - way;
            let (mut pair, mut count) = (Pair::default(), 0);
            for (heard, played) in mine.clone().zip(other.bands.range(end - blocks..end)) {
                if played.iter().sum::<f32>() > SILENT_BANDS {
                    pair.add(heard, played);
                    count += 1;
                }
            }
            (count >= blocks / 2).then(|| pair.likeness())
        };
        ways.filter_map(likeness).reduce(f32::max)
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

    /// Adds the block that was heard so many blocks `ago`.
    fn add(&mut self, heard: &VecDeque<Bands>, played: &VecDeque<Bands>, ago: usize) {
        let Some(heard) = heard.iter().rev().nth(ago) else { return };
        self.blocks += 1;
        // What was played before the microphone was opened is not known.
        for (way, played) in self.ways.iter_mut().zip(played.iter().rev().skip(ago)) {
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
