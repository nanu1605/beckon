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
/// What comes back from the walls comes up to so much later, and is a little less alike.
const FROM_THE_WALLS: usize = 15;
const ALIKE_FROM_THERE: f32 = 0.6;
/// To find out how long the way of the echo takes, more is compared: 800 ms. No echo is later than half a second.
const LONG: usize = 80;
const LATEST: usize = 50;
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

/// What the canceller leaves of the assistant's voice can sound like somebody who begins to speak. So it is measured all the time how loud
/// that was at most, compared with what was played, in decibels (`Remains`). In a room, sound fades by this much in a block, or faster.
const RINGS_OUT: f32 = 0.6;
/// This is forgotten by so much in a block, because the canceller gets better. It counts only after 300 ms, because by then it is clear
/// whether a voice goes on that is no remains, but the user. And it counts only while something is played that is hardly quieter than what
/// was played just before.
const FORGETS: f32 = 0.07;
const LEAST: f32 = -60.0;
const LATER: usize = 30;
const NEARBY: f32 = 10.0;
const TOO_QUIET: f32 = -55.0;
/// A judgement of the speech detection stands for so many blocks. What is left of the assistant's voice comes in short pieces, and after four
/// judgements with a voice more than without one, it is somebody else.
const A_JUDGEMENT: usize = 3;
const GOES_ON: usize = 12;
/// After so many blocks without the assistant's voice, what was not learned yet is forgotten. The user answers now.
const OVER: usize = 20;
/// Whoever is louder than the remains by this much, at least for a moment in the last 80 ms, is the user. By so much more, it is the user
/// also if it sounds like what was played.
const ABOVE: f32 = 3.0;
const FAR_ABOVE: f32 = 10.0;
const A_MOMENT: usize = 8;
/// Whoever is about as loud as the remains can be the user as well, if hardly anything is left in this room.
const NEARLY: f32 = -3.0;
const HARDLY_ANYTHING: f32 = -8.0;
/// What is hardly louder than the room itself can be anything. Its noise can also get louder, and then that is noticed after a few seconds.
const OVER_THE_FLOOR: f32 = 10.0;
const FLOOR_RISES: f32 = 0.02;

/// Whose voice the microphone hears while the assistant speaks.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Whose {
    #[default]
    TheUsers,
    /// It can be that of the user, or what is left of the assistant's own one.
    Unclear,
    /// Most likely, it is the assistant's own one.
    Its,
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
    remains: Remains,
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
            remains: Remains::default(),
        }
    }
}

impl Echo {
    /// The microphone was opened again. It is still the same room, so the time that has passed is no reason to learn anew. But the
    /// volume can be another one. And if it is not known yet whether there is an echo, what was heard before only made it unclear.
    pub fn begin_anew(&mut self) {
        (self.again, self.alive) = (true, false);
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
        if itself {
            self.remains.add(self.source.powers[0], self.left.power(), self.heard.power(), self.way);
        } else {
            self.remains.rest(self.heard.power());
        }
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

    /// The speech detection has judged the last moments of what is left.
    pub fn is_a_voice(&mut self, voice: bool) {
        let goes_on = &mut self.remains.goes_on;
        *goes_on = if voice { *goes_on + A_JUDGEMENT } else { goes_on.saturating_sub(A_JUDGEMENT) };
    }

    /// Whose voice it can be that is in what is left while the assistant speaks.
    ///
    /// Without this, the assistant took its own voice for the user's again and again, and got quieter for a moment. In 88 answers in eight
    /// made-up rooms with the real voices, that happened 179 times, 25 times it fell silent, and 22 times it stopped itself. Now it is 23
    /// times, once and 4 times. The other side of it: the user has to speak longer before it stops, mostly by 0.1 to 0.3 seconds, and between
    /// bare walls much longer. Whoever changes something here has to try both sides.
    pub fn whose(&self) -> Whose {
        let ways =
            self.way.map_or(0..LATEST + 1, |way| way.saturating_sub(AWAY)..(way + FROM_THE_WALLS + 1).min(LATEST + 1));
        let is_alike = |(_, likeness): (usize, f32)| likeness >= ALIKE_FROM_THERE;
        let above = self.remains.above.iter().copied().fold(f32::MIN, f32::max);
        let sounds_like_it =
            || self.left.alike(&self.source, COMPARED, ways, false).is_some_and(is_alike) && above < FAR_ABOVE;
        if !self.knows_the_way() || sounds_like_it() {
            Whose::Its
        } else if above >= ABOVE {
            Whose::TheUsers
        } else if above >= NEARLY && self.remains.most.is_none_or(|most| most <= HARDLY_ANYTHING) {
            Whose::Unclear
        } else {
            Whose::Its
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

/// How loud what is left of the assistant's voice can be at the moment, by what was left of it until now. The canceller never takes away all
/// of it, and that can sound like somebody who begins to speak. In a room with bare walls, a lot is left, and in others hardly anything.
struct Remains {
    /// How loud the last blocks were that were played, the newest first.
    played: VecDeque<f32>,
    /// How loud they still are in the room, where sound fades only slowly.
    rings: f32,
    /// How much louder or quieter than that the microphone was, without the echo. Nothing if it was hardly louder than the room itself.
    lately: VecDeque<Option<f32>>,
    /// The most of it, a little less with every block. Nothing as long as nothing was left that one could have heard.
    most: Option<f32>,
    /// For about how many blocks a voice has been going on.
    goes_on: usize,
    /// For how many blocks nothing was played that could leave anything.
    still: usize,
    /// How loud the microphone was in its quietest moments: the noise of the room.
    floor: f32,
    /// By how much the last blocks were louder than what could be left.
    above: VecDeque<f32>,
}

impl Default for Remains {
    fn default() -> Self {
        Self {
            played: VecDeque::new(),
            rings: decibels(0.0),
            lately: VecDeque::new(),
            most: None,
            goes_on: 0,
            still: 0,
            floor: 0.0,
            above: VecDeque::new(),
        }
    }
}

impl Remains {
    /// The next block, in which the assistant speaks: how loud it was, and what the microphone has heard without the echo and with it.
    fn add(&mut self, played: f32, left: f32, heard: f32, way: Option<usize>) {
        self.played.push_front(decibels(played));
        self.played.truncate(LATEST + AWAY);
        let begins = way.map_or(0, |way| way.saturating_sub(2));
        let arrives = self.played.iter().skip(begins).take(if way.is_some() { 5 } else { LATEST + AWAY });
        let arrives = arrives.copied().fold(decibels(0.0), f32::max);
        self.rings = arrives.max(self.rings - RINGS_OUT);
        self.look_at_the_floor(heard);
        let (left, noise) = (decibels(left), self.floor + OVER_THE_FLOOR);
        self.above.push_front(left - (self.rings + self.most.unwrap_or(LEAST)).max(noise));
        self.above.truncate(A_MOMENT);
        // While nothing is played, nothing can be learned, and nothing is forgotten.
        if arrives < TOO_QUIET {
            self.still += 1;
            if self.still > OVER {
                self.lately.clear();
            }
            return;
        }
        self.still = 0;
        if arrives < self.rings - NEARBY {
            return;
        }
        self.lately.push_back((left > noise).then_some(left - self.rings));
        if self.lately.len() > LATER {
            let mut before = self.lately.pop_front().flatten();
            // That is the user, whom it has not noticed yet. Whoever learned their voice as remains would never notice them.
            if self.goes_on >= GOES_ON {
                before = before.zip(self.most).map(|(before, most)| before.min(most));
            }
            self.most = self.most.into_iter().chain(before).reduce(f32::max).map(|most| (most - FORGETS).max(LEAST));
        }
    }

    /// The assistant does not speak. What is played besides, such as a film, says nothing about its voice.
    fn rest(&mut self, heard: f32) {
        self.look_at_the_floor(heard);
        self.played.clear();
        self.lately.clear();
        self.above.clear();
        self.rings = decibels(0.0);
    }

    fn look_at_the_floor(&mut self, heard: f32) {
        // Perfect silence, as some microphones give it at the beginning, says nothing about a room.
        if heard > 2.0 * NOTHING {
            self.floor = (self.floor + FLOOR_RISES).min(decibels(heard));
        }
    }
}

fn decibels(power: f32) -> f32 {
    10.0 * (power + NOTHING).log10()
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
/// Below this sum of all bands, 45 decibels less than that of a usual voice, a block is silent.
const SILENT_BANDS: f32 = -45.0 * BANDS as f32;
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
