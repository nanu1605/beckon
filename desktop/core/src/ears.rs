//! What becomes of the sound of the microphone before the conversation gets it (spec 8.1, 8.3): it is brought to one format,
//! the assistant's own voice is taken out, a quiet voice is made louder, and each moment is judged whether somebody speaks.

use std::collections::VecDeque;

use crate::{
    echo::{Echo, Room, Whose},
    gain::{Gain, WANTED_DB, decibels},
    mouth::Ticks,
    rate::{BLOCK, BLOCK_TIME, Converter},
    silero::{Silero, WINDOW},
    speech::{SAMPLES, VOICE},
};

/// This much quieter than a usual voice, nobody speaks to the PC: a television next door, or a voice in the street.
const FAR_AWAY_DB: f32 = WANTED_DB - 26.0;
/// While the assistant speaks, it has to be louder than what the canceller can leave behind.
const OVER_IT_DB: f32 = WANTED_DB - 14.0;
/// As long as the canceller still learns, a voice is only a hint, and stops nobody.
const A_HINT: f32 = 0.6;
/// The assistant's last word can still be heard in the room for so long: half a second. Bluetooth alone takes a quarter of a second.
const RINGS: Ticks = 5_000_000;
/// Only a clear voice says how loud somebody speaks.
const CLEAR: f32 = 0.8;
/// The microphone waits up to 40 ms until it is known what was played at the same time.
const WAITS: usize = 4;

/// 20 ms of what was heard.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Piece {
    pub sound: Vec<i16>,
    /// The microphone gave perfect silence. A real one always has a little noise.
    pub dead: bool,
    /// How probable a voice is by the last judgement, and whether that has come with this piece.
    pub voice: f32,
    pub new: bool,
    /// Something is played, or was just now: the assistant's voice, or a film.
    pub over: bool,
    pub whose: Whose,
    /// Whether the microphone hears that. As long as it is not known, the voice can be that of the film.
    pub room: Room,
    /// When its last sample was recorded.
    pub ends: Ticks,
}

#[derive(Default)]
pub struct Ears {
    converter: Option<Converter>,
    /// Blocks that wait for what was played, whether they are perfect silence, and when they begin.
    waiting: VecDeque<([f32; BLOCK], bool, Ticks)>,
    echo: Echo,
    /// When the assistant's voice was played the last time, and when the last block was heard. The microphone may have been closed between.
    spoke: Option<Ticks>,
    now: Ticks,
    gain: Gain,
    /// The microphone and the loudspeaker for which the two know their way.
    devices: [String; 2],
    model: Silero,
    /// What the model has not judged yet.
    unheard: Vec<f32>,
    /// A piece that is not complete yet. It keeps the last judgement.
    piece: Piece,
    /// The model has heard a voice, whoever it is.
    has_voice: bool,
}

impl Ears {
    /// The microphone was opened again, and what came before does not count any more.
    pub fn begin_anew(&mut self) {
        self.converter = None;
        self.waiting.clear();
        self.echo.begin_anew();
        self.model.reset();
        self.unheard.clear();
        self.piece = Piece::default();
        self.has_voice = false;
    }

    /// Which microphone it is. What was learned about the last one counts as long as it stays the same.
    pub fn use_microphone(&mut self, id: &str) {
        if self.devices[0] != id {
            self.devices[0] = id.into();
            self.gain = Gain::default();
            self.echo = Echo::default();
        }
    }

    pub fn use_speaker(&mut self, id: &str) {
        if self.devices[1] != id {
            self.devices[1] = id.into();
            self.echo = Echo::default();
        }
    }

    /// Everything that is played, with `rate` samples a second. The first one is heard at `at`. `anew` says that the loudspeaker
    /// has just begun, or has forgotten what it had not played yet.
    pub fn echo(&mut self, samples: &[f32], rate: u32, at: Ticks, anew: bool) {
        self.echo.play(samples, rate, at, anew);
    }

    /// The assistant has fallen silent because somebody seemed to speak over it, and then there was nobody.
    pub fn nobody_spoke(&mut self) {
        self.echo.was_not_talked_over();
    }

    /// Somebody has spoken over it, and went on when it was silent.
    pub fn somebody_spoke(&mut self) {
        self.echo.was_talked_over();
    }

    /// How much more was heard over the assistant than it explains, each time of how much there has to be. For the log.
    pub fn how_sure(&self) -> String {
        // Only signs that the log takes.
        let [short, long] = self.echo.how_sure().map(|(average, limit)| format!("{average:.1} of {limit:.1}"));
        format!("{:?} {short} - {long}", self.echo.room())
    }

    /// Takes sound of any length in one channel, with `rate` samples a second. `at` is when the first one was recorded.
    /// `speaks` says that the assistant's voice is among what is played.
    pub fn hear(&mut self, samples: &[f32], rate: u32, at: Ticks, speaks: bool) -> Vec<Piece> {
        // Another device can have another rate.
        let converter = match &mut self.converter {
            Some(converter) if converter.from() == rate => converter,
            converter => converter.insert(Converter::new(rate)),
        };
        converter.convert(samples, at, |block, dead, at| self.waiting.push_back((*block, dead, at)));
        let mut pieces = Vec::new();
        while let Some((_, _, at)) = self.waiting.front()
            && (self.waiting.len() > WAITS || self.echo.is_ready(*at))
            && let Some((block, dead, at)) = self.waiting.pop_front()
        {
            self.now = at;
            if speaks {
                self.spoke = Some(at);
            }
            pieces.extend(self.take(block, dead, at));
        }
        pieces
    }

    /// Judges the next 10 ms. Every second time, a piece is complete.
    fn take(&mut self, mut block: [f32; BLOCK], dead: bool, at: Ticks) -> Option<Piece> {
        let (heard, before) = (block, self.echo.room());
        self.echo.remove(&mut block, at, self.can_hear_itself());
        // It is clear only now that the voice came from the loudspeaker.
        if self.echo.room() == Room::Echoes && before != Room::Echoes {
            self.model.reset();
            self.unheard.clear();
            (self.piece.voice, self.piece.new) = (0.0, false);
        }
        // Without an echo, there is nothing to take away, and the canceller would only take parts of the user's voice. As long
        // as that is not known, nobody but the assistant itself must not be heard. If somebody is much louder than it, that is
        // the user, and what is taken away would be theirs.
        let itself = self.can_hear_itself();
        let untouched = match self.echo.room() {
            Room::Silent => true,
            Room::Unknown => !itself || self.echo.is_topped(),
            Room::Echoes => itself && self.echo.is_topped(),
        };
        if untouched {
            block = heard;
        }
        self.gain.apply(&mut block);
        self.unheard.extend_from_slice(&block);
        while let Some(window) = self.unheard.first_chunk::<WINDOW>() {
            let voice = self.model.hear(window);
            self.unheard.drain(..WINDOW);
            self.has_voice = voice >= VOICE && self.is_near(untouched);
            self.piece.voice = self.judge(voice, untouched);
            self.piece.new = true;
        }
        let over_it = if itself && self.echo.room() != Room::Silent {
            self.echo.is_talked_over(self.has_voice)
        } else {
            self.echo.is_not_talked_over();
            false
        };
        if over_it {
            self.piece.whose = Whose::OverIt;
        } else if self.piece.whose != Whose::OverIt {
            let can_be_its_own = itself && !untouched && self.echo.sounds();
            self.piece.whose = if can_be_its_own { Whose::Unclear } else { Whose::TheUsers };
        }
        let piece = &mut self.piece;
        piece.dead = dead && (piece.sound.is_empty() || piece.dead);
        (piece.over, piece.room) = (self.echo.sounds(), self.echo.room());
        #[expect(clippy::cast_possible_truncation, reason = "no sample is louder than 1")]
        piece.sound.extend(block.iter().map(|sample| (sample * 32_768.0).round() as i16));
        if piece.sound.len() < SAMPLES {
            return None;
        }
        piece.ends = at + BLOCK_TIME;
        let next = Piece { voice: piece.voice, ..Piece::default() };
        Some(std::mem::replace(piece, next))
    }

    /// Whether the assistant's own voice can be in the microphone.
    fn can_hear_itself(&self) -> bool {
        self.spoke.is_some_and(|spoke| self.now.saturating_sub(spoke) < RINGS)
    }

    /// Whether it is loud enough for somebody who speaks to the PC.
    fn is_near(&self, untouched: bool) -> bool {
        // Before the user has said anything, a quiet microphone has to be good enough too.
        let least = if self.can_hear_itself() && self.gain.is_known() { OVER_IT_DB } else { FAR_AWAY_DB };
        decibels(self.echo.power(untouched)) + self.gain.db() >= least
    }

    /// What the model takes for a voice can be one that is far away, or what is left of the assistant's own, or of a film.
    fn judge(&mut self, voice: f32, untouched: bool) -> f32 {
        let (over, itself, room) = (self.echo.sounds(), self.can_hear_itself(), self.echo.room());
        if !self.is_near(untouched) {
            return 0.0;
        }
        let (power, known) = (self.echo.power(untouched), self.gain.is_known());
        // The assistant must never stop itself. A film may be heard once too often, if the user is heard over it.
        if over && !untouched && (self.echo.is_left_over() || itself && self.echo.has_taken_all()) {
            return 0.0;
        }
        // Perhaps the headset was pulled out a moment ago.
        if over && untouched && itself && self.echo.hears_it() {
            return 0.0;
        }
        if voice >= CLEAR && (!over || room == Room::Silent && !itself || room == Room::Echoes && !known) {
            self.gain.learn(power);
        }
        if over && !self.echo.is_topped() && !self.echo.knows_the_way() && (itself || room == Room::Echoes) {
            return voice.min(A_HINT);
        }
        voice
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    use crate::{
        echo,
        rate::{RATE, ticks},
        silero::tests::{quiet, say, say_as},
        speech::{Found, SpeechFinder},
    };

    /// The made-up voice at another rate, as a device would give it.
    #[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a test")]
    fn at_rate(sound: &[i16], rate: u32) -> Vec<f32> {
        let step = f64::from(RATE) / f64::from(rate);
        (0..(sound.len() as f64 / step) as usize - 2)
            .map(|i| {
                let place = i as f64 * step;
                let (before, part) = (place as usize, place.fract() as f32);
                let sample = |i: usize| f32::from(sound[i.min(sound.len() - 1)]) / 32_768.0;
                sample(before) * (1.0 - part) + sample(before + 1) * part
            })
            .collect()
    }

    /// Lets the ears hear something in parts of `size`, from one second on, and says when a voice was first noticed.
    fn listen(ears: &mut Ears, sound: &[f32], rate: u32, size: usize) -> (Vec<Piece>, Option<u64>) {
        let mut pieces = Vec::new();
        for (index, part) in sound.chunks(size).enumerate() {
            pieces.extend(ears.hear(part, rate, 10_000_000 + ticks(index * size, rate), false));
        }
        let first = pieces.iter().find(|piece| piece.voice >= 0.5).map(|piece| (piece.ends - 10_000_000) / 10_000);
        (pieces, first)
    }

    #[test]
    fn every_format_of_a_device_gives_the_same_pieces_and_times() {
        let sound = [quiet(600), say("aiueo", 0.3), quiet(500)].concat();
        for (rate, size) in
            [(16_000, 160), (48_000, 480), (48_000, 1_056), (44_100, 448), (22_050, 1_000), (96_000, 96)]
        {
            let mut ears = Ears::default();
            let (pieces, first) = listen(&mut ears, &at_rate(&sound, rate), rate, size);
            assert!(pieces.iter().all(|piece| piece.sound.len() == SAMPLES && !piece.dead));
            assert!((97..=100).contains(&pieces.len()), "{rate}: {} pieces for 2 s", pieces.len());
            let steady = pieces.windows(2).all(|pair| (195_000..=205_000).contains(&(pair[1].ends - pair[0].ends)));
            assert!(steady, "{rate}: a piece every 20 ms");
            let first = first.unwrap();
            assert!((620..=700).contains(&first), "{rate}: a voice at 600 ms, noticed at {first}");
            let judged = pieces.iter().filter(|piece| piece.new).count();
            assert!((60..=63).contains(&judged), "{rate}: {judged} judgements");
        }
    }

    #[test]
    fn perfect_silence_is_noticed_and_a_new_start_forgets_the_voice() {
        let mut ears = Ears::default();
        let (pieces, _) = listen(&mut ears, &vec![0.0; 48_000], 48_000, 480);
        assert!(pieces.iter().all(|piece| piece.dead));
        let (pieces, first) = listen(&mut ears, &at_rate(&say("aiueo", 0.3), 48_000), 48_000, 480);
        assert!(first.is_some() && pieces.iter().skip(1).all(|piece| !piece.dead));
        ears.begin_anew();
        let (pieces, first) = listen(&mut ears, &at_rate(&quiet(300), 48_000), 48_000, 480);
        assert!(first.is_none() && pieces[0].voice < 0.1);
    }

    #[test]
    fn a_value_that_is_no_number_does_not_make_it_deaf() {
        let mut ears = Ears::default();
        listen(&mut ears, &[&at_rate(&quiet(300), 48_000)[..], &[f32::NAN, f32::INFINITY]].concat(), 48_000, 480);
        let (_, first) = listen(&mut ears, &at_rate(&[quiet(300), say("aiue", 0.3)].concat(), 48_000), 48_000, 480);
        assert!((310..=400).contains(&first.unwrap()), "{first:?}");
    }

    #[test]
    fn a_change_of_the_device_in_the_middle_does_not_matter() {
        let mut ears = Ears::default();
        listen(&mut ears, &at_rate(&quiet(500), 48_000), 48_000, 480);
        let (_, first) = listen(&mut ears, &at_rate(&[quiet(300), say("aiue", 0.3)].concat(), 44_100), 44_100, 441);
        assert!((310..=400).contains(&first.unwrap()), "{first:?}");
    }

    /// A room in which a loudspeaker plays, and a microphone hears it 15 ms later than the sound card says, from all walls.
    struct Room {
        ears: Ears,
        /// How the walls answer, for 150 ms.
        walls: Vec<f32>,
        played: Vec<f32>,
        now: usize,
        /// The microphone gives something. Some begin with perfect silence.
        awake: bool,
    }

    #[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, reason = "a test")]
    impl Room {
        fn new() -> Self {
            let mut seed = 7_u32;
            let mut noise = || {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 16) as f32 / 32_768.0 - 1.0
            };
            let mut walls: Vec<f32> = (0..2_400).map(|i| noise() * 0.12 * (-(i as f32) / 500.0).exp()).collect();
            walls[0] = 0.5;
            Self {
                ears: Ears::default(),
                walls: [vec![0.0; 240], walls].concat(),
                played: Vec::new(),
                now: 0,
                awake: true,
            }
        }

        /// The assistant says something, while the user says something too, both at 16 kHz. Returns the pieces that were
        /// heard.
        fn pass(&mut self, assistant: &[i16], user: &[i16]) -> Vec<Piece> {
            self.play(assistant, assistant.len(), user)
        }

        /// The same with any sound, of which the assistant says only the beginning. As soon as somebody speaks over it, it falls silent.
        fn play(&mut self, assistant: &[i16], says: usize, user: &[i16]) -> Vec<Piece> {
            let as_heard = |sound: &[i16], i: usize| sound.get(i).map_or(0.0, |sample| f32::from(*sample) / 32_768.0);
            let length = assistant.len().max(user.len()) / BLOCK * BLOCK;
            let start = self.played.len();
            self.played.extend((0..length).map(|i| as_heard(assistant, i)));
            // What the sound card gets has more samples, and 40 ms of it are always there in advance.
            let given: Vec<f32> = (0..length * 3 / 2)
                .map(|i| {
                    let place = i as f32 / 1.5;
                    let (a, b) = (as_heard(assistant, place as usize), as_heard(assistant, place as usize + 1));
                    a + (b - a) * place.fract()
                })
                .collect();
            let (mut pieces, mut says) = (Vec::<Piece>::new(), says);
            for step in 0..length / BLOCK + 4 {
                if step * BLOCK < says && pieces.last().is_some_and(|piece| piece.whose == Whose::OverIt) {
                    says = step * BLOCK;
                    self.played[start + says..].fill(0.0);
                }
                if let Some(part) = given.chunks(240).nth(step) {
                    let silent = step * BLOCK >= says
                        && says < assistant.len()
                        && pieces.iter().any(|piece| piece.whose == Whose::OverIt);
                    let part = if silent { &[0.0; 240][..part.len()] } else { part };
                    self.ears.echo(part, 24_000, 10_000_000 + ticks(self.now + step * BLOCK, RATE), step == 0);
                }
                let Some(step) = step.checked_sub(4) else { continue };
                let block: Vec<f32> = (0..BLOCK)
                    .map(|i| {
                        let at = step * BLOCK + i;
                        let back = |(delay, wall): (usize, &f32)| {
                            (start + at).checked_sub(delay).map_or(0.0, |place| self.played[place] * wall)
                        };
                        let echo: f32 = self.walls.iter().enumerate().map(back).sum();
                        if self.awake { echo + as_heard(user, at) + as_heard(&quiet(1), at % 16) } else { 0.0 }
                    })
                    .collect();
                let speaks = step * BLOCK < says;
                pieces.extend(self.ears.hear(&block, RATE, 10_000_000 + ticks(self.now + step * BLOCK, RATE), speaks));
            }
            self.now += length;
            pieces
        }
    }

    #[test]
    fn the_assistant_does_not_hear_itself_and_still_hears_the_user() {
        let mut room = Room::new();
        // The user first, so that the loudness of the voice is known.
        room.pass(&[], &[quiet(300), say("oiaeu", 0.1), quiet(700)].concat());
        let reply = say("aeiouaeiouaeiouaeiou", 0.4);
        let pieces = room.pass(&reply, &[]);
        assert!(pieces.iter().skip(2).all(|piece| piece.over));
        // In no moment, it takes its own voice for that of the user.
        assert!(pieces.iter().all(|piece| piece.voice < 0.8));
        // It learns in the first moments what the room does. Afterwards, there is hardly ever a hint of a voice.
        let hints: Vec<f32> = pieces.iter().skip(50).map(|piece| piece.voice).filter(|voice| *voice >= 0.4).collect();
        assert!(hints.len() <= 4 && hints.iter().all(|voice| *voice < 0.8), "{hints:?}");
        // Now the user talks over it.
        let pieces = room.pass(&reply, &[quiet(1_000), say("iuoea", 0.25)].concat());
        let first = pieces.iter().position(|piece| piece.voice >= 0.8).unwrap() * 20;
        assert!((1_020..=1_240).contains(&first), "a voice at 1000 ms, heard at {first}");
        // Half a second after the last word, its echo is gone.
        room.pass(&reply, &[]);
        let pieces = room.pass(&[], &quiet(700));
        assert!(pieces[10].over && !pieces[30].over);
    }

    /// What the conversation makes of these pieces while the assistant speaks: a beginning stops it.
    fn found(pieces: &[Piece]) -> Vec<(usize, Found)> {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        let mut all = Vec::new();
        for (index, piece) in pieces.iter().enumerate() {
            if let Some(what) = finder.hear(piece.voice, piece.new, piece.over, piece.whose) {
                all.push((index * 20, what));
                if what == Found::Begun {
                    finder.forget();
                }
            }
        }
        all
    }

    #[test]
    #[expect(clippy::cast_precision_loss, reason = "a test")]
    fn the_assistant_does_not_stop_because_of_itself_and_the_user_still_stops_it() {
        let question = [quiet(300), say("oiaeuoiaeu", 0.1), quiet(700)].concat();
        let reply = say("aeiouieaouaeoiuaeiouo", 0.4);
        // How loud the loudspeaker is, how long the walls answer, in samples, and how loud the room itself is: a laptop, a quieter
        // loudspeaker between bare walls, and one beside a fan.
        for (loud, tail, db) in [(0.5, 500.0, -62.0), (0.3, 1_200.0, -58.0), (0.3, 800.0, -48.0)] {
            let mut room = Room::new();
            for (i, wall) in room.walls.iter_mut().enumerate().skip(241) {
                // In `Room`, the answer of the walls fades as in a small one.
                *wall *= ((i - 240) as f32 * (1.0 / 500.0 - 1.0 / tail)).exp();
            }
            room.walls.iter_mut().for_each(|wall| *wall *= loud);
            room.play(&crate::chimes::of(crate::talk::Chime::Listening, RATE), 0, &mixed(&question, &noise(2_700, db)));
            for _ in 0..2 {
                let alone = found(&room.pass(&reply, &noise(reply.len() / 16, db)));
                assert_eq!(alone, [], "it stops itself");
                room.pass(&[], &mixed(&question, &noise(2_700, db)));
            }
            // Several times in a row, with other words, and each time the user asks something right after it. What was learned from their
            // voice must not make it harder from one time to the next.
            for (words, begins) in [("iuoeai", 1_500), ("oaeiuo", 900), ("iuoeai", 1_500)] {
                let words = [quiet(begins), say_as(210.0, 1.17, words, 0.35), quiet(1_700 - begins)].concat();
                let over = found(&room.pass(&reply, &mixed(&words, &noise(2_780, db))));
                let begun = over.iter().find(|(at, what)| *at >= begins && *what == Found::Begun);
                assert!(begun.is_some_and(|(at, _)| *at <= begins + 900), "the user, from {begins} ms on: {over:?}");
                room.pass(&[], &mixed(&question, &noise(2_700, db)));
            }
        }
    }

    #[test]
    fn whoever_speaks_as_soon_as_the_microphone_opens_again_is_heard_at_once() {
        let mut room = Room::new();
        room.walls.iter_mut().for_each(|wall| *wall *= 0.3);
        room.pass(&say("aeiouaeiouaeiou", 0.4), &[]);
        // It was closed in the middle of a word, and a second later it is opened again.
        room.ears.begin_anew();
        room.now += 16_000;
        let pieces = room.pass(&[], &[quiet(100), say("iuoeai", 0.2)].concat());
        assert!(pieces.iter().all(|piece| piece.whose == Whose::TheUsers));
        assert!(found(&pieces).first().is_some_and(|(at, _)| *at < 300));
        // The log takes what is written down when somebody speaks over the assistant.
        let sure = room.ears.how_sure();
        assert!(sure.len() <= 60 && sure.chars().all(|c| c.is_ascii_alphanumeric() || "._- ".contains(c)), "{sure}");
    }

    #[test]
    fn a_question_over_a_film_does_not_make_the_assistant_deaf() {
        let film = say("eaoiueaoiueaoiueaoiu", 0.05);
        let question = [quiet(300), say("oiaeuoiaeu", 0.15), quiet(1_500)].concat();
        let mut room = Room::new();
        room.walls.iter_mut().for_each(|wall| *wall *= 0.6);
        for _ in 0..2 {
            room.play(&film, 0, &question);
        }
        let words = [quiet(1_500), say_as(210.0, 1.17, "iuoeaiuoeaiu", 0.35)].concat();
        let over = found(&room.pass(&say("aeiouieaouaeoiuaeiouo", 0.4), &words));
        let begun = over.iter().find(|(at, what)| *at >= 1_500 && *what == Found::Begun);
        assert!(begun.is_some_and(|(at, _)| *at <= 2_400), "the user, from 1500 ms on: {over:?}");
    }

    #[test]
    fn with_a_headset_a_film_takes_nothing_of_the_voice_and_a_loudspeaker_is_noticed() {
        let film = say("aeiouaeiouaeiouaeiou", 0.4);
        let words = [quiet(1_500), say("iuoeaiuoeaiuoea", 0.1)].concat();
        let mut headset = Room::new();
        headset.walls.fill(0.0);
        let pieces = headset.play(&film, 0, &words);
        // For a second, it is not clear yet whether the voice belongs to the film.
        let clear = pieces.iter().position(|piece| piece.over && piece.room != echo::Room::Unknown).unwrap();
        assert!((45..=105).contains(&clear) && pieces[clear].room == echo::Room::Silent, "clear after {clear} pieces");
        assert!(pieces[clear..].iter().all(|piece| piece.room == echo::Room::Silent));
        // Until then and afterwards, everything arrives as it was said, only louder.
        let alone = listen(&mut Ears::default(), &at_rate(&words, RATE), RATE, BLOCK).0;
        for (index, (piece, alone)) in pieces.iter().zip(&alone).enumerate() {
            let power = |piece: &Piece| piece.sound.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>();
            assert!(power(piece) > power(alone) * 0.5, "piece {index}: {} instead of {}", power(piece), power(alone));
        }
        // The microphone hears the same film from a loudspeaker.
        let mut room = Room::new();
        let pieces = room.play(&film, 0, &[]);
        let clear = pieces.iter().position(|piece| piece.room != echo::Room::Unknown).unwrap();
        assert!((40..=100).contains(&clear), "clear after {clear} pieces");
        // From now on, hardly anything of it counts as a voice, and never enough for a word.
        let voices = |pieces: &[Piece]| pieces.iter().filter(|piece| piece.voice >= 0.5).count();
        assert!(pieces[clear..].iter().all(|piece| piece.room == echo::Room::Echoes));
        assert!(voices(&pieces[clear..]) < 6, "{}", voices(&pieces[clear..]));
        // When the microphone is opened again, that is still known.
        room.ears.begin_anew();
        let pieces = room.play(&film, 0, &[]);
        assert!(pieces.iter().all(|piece| piece.room == echo::Room::Echoes));
        assert!(voices(&pieces) < 6, "{}", voices(&pieces));
    }

    #[test]
    fn a_headset_that_is_pulled_out_is_noticed_at_once_while_the_assistant_speaks() {
        let reply = say("aeiouaeiouaeiouaeiou", 0.4);
        let mut room = Room::new();
        let walls = std::mem::replace(&mut room.walls, vec![0.0]);
        room.pass(&[], &[quiet(300), say("oiaeuoiaeu", 0.1), quiet(700)].concat());
        let pieces = room.pass(&reply, &quiet(3_600));
        assert_eq!(pieces.last().unwrap().room, echo::Room::Silent);
        room.pass(&[], &quiet(800));
        // Now the loudspeaker plays, and Windows says nothing about it.
        room.walls = walls;
        let pieces = room.pass(&reply, &[]);
        let clear = pieces.iter().position(|piece| piece.room == echo::Room::Echoes).unwrap();
        assert!(clear <= 40, "clear after {clear} pieces");
        assert!(pieces[clear..].iter().all(|piece| piece.room == echo::Room::Echoes && piece.voice < 0.8));
        // And the headset again. That takes longer, but the user is not cut off by it.
        room.walls = vec![0.0];
        for _ in 0..4 {
            room.pass(&reply, &quiet(3_600));
        }
        assert_eq!(room.pass(&reply, &quiet(3_600)).last().unwrap().room, echo::Room::Silent);
    }

    /// Even noise, as that of a fan or of a weak microphone, so many decibels under full scale.
    #[expect(clippy::cast_possible_truncation, reason = "a test")]
    fn noise(ms: usize, db: f64) -> Vec<i16> {
        let mut seed = 5_u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from(seed >> 16) / 32_768.0 - 1.0
        };
        (0..ms * 16).map(|_| (next() * 3.0_f64.sqrt() * 10.0_f64.powf(db / 20.0) * 32_768.0) as i16).collect()
    }

    /// How often the assistant would be stopped: two clear judgements in a row.
    fn stops(pieces: &[Piece]) -> usize {
        let judged: Vec<f32> = pieces.iter().filter(|piece| piece.new).map(|piece| piece.voice).collect();
        judged.windows(2).filter(|pair| pair[0] >= 0.8 && pair[1] >= 0.8).count()
    }

    fn mixed(a: &[i16], b: &[i16]) -> Vec<i16> {
        a.iter().zip(b).map(|(a, b)| a.saturating_add(*b)).collect()
    }

    #[test]
    fn a_noisy_room_a_quiet_loudspeaker_and_a_quick_question_are_no_headset() {
        let question = [quiet(200), say("oiaeuoiaeu", 0.1), quiet(700)].concat();
        let reply = say("aeiouaeiouaeiouaeiou", 0.4);
        // The user speaks right after the sound with which the app begins to listen. The assistant is 10 decibels louder than
        // the room in the first case, and quieter than it in the second.
        for (loud, db) in [(0.2, -50.0), (0.02, -55.0)] {
            let mut room = Room::new();
            room.walls.iter_mut().for_each(|wall| *wall *= loud);
            room.play(&crate::chimes::of(crate::talk::Chime::Listening, RATE), 0, &mixed(&question, &noise(2_700, db)));
            for turn in 1..=4 {
                let pieces = room.pass(&reply, &noise(3_600, db));
                assert_eq!(stops(&pieces), 0, "loudspeaker {loud}, reply {turn}");
                room.pass(&[], &mixed(&question, &noise(2_700, db)));
            }
        }
    }

    #[test]
    fn with_a_headset_the_user_is_heard_at_once_even_over_the_first_words() {
        // The microphone hears a little of what the headset plays, less than the noise of the room.
        let mut room = Room::new();
        room.walls.iter_mut().for_each(|wall| *wall *= 0.003);
        let question = [quiet(600), say("oiaeuoiaeu", 0.1), quiet(700)].concat();
        room.pass(&[], &mixed(&question, &noise(3_000, -62.0)));
        let words = [quiet(1_100), say("iuoeaiuoea", 0.1), quiet(1_000)].concat();
        let pieces = room.pass(&say("aeiouaeiouaeiouaeiou", 0.4), &mixed(&words, &noise(3_600, -62.0)));
        let first = pieces.iter().position(|piece| piece.voice >= 0.8).unwrap() * 20;
        assert!((1_120..=1_300).contains(&first), "a voice at 1100 ms, heard at {first}");
    }

    #[test]
    fn a_louder_volume_is_nobody_who_speaks_over_the_assistant() {
        let mut room = Room::new();
        let louder = |room: &mut Room, times: f32| room.walls.iter_mut().for_each(|wall| *wall *= times);
        let says_a_word = |room: &mut Room| {
            room.pass(&say("aei", 0.4), &noise(600, -62.0));
            room.ears.echo.is_topped()
        };
        louder(&mut room, 0.05);
        room.pass(&say("aeiouaeiouaeiouaeiou", 0.4), &noise(4_600, -62.0));
        // The user turns up the volume from one word to the next, and once more before the next question.
        louder(&mut room, 5.0);
        assert!((0..4).all(|_| !says_a_word(&mut room)));
        louder(&mut room, 4.0);
        room.ears.begin_anew();
        assert!((0..4).all(|_| !says_a_word(&mut room)));
    }

    #[test]
    fn a_microphone_that_begins_with_perfect_silence_is_no_headset() {
        let film = say("aeiouaeiou", 0.4);
        let mut room = Room::new();
        room.awake = false;
        let mut pieces = room.play(&film, 0, &[]);
        assert!(pieces.iter().all(|piece| piece.dead));
        room.awake = true;
        pieces.extend(room.play(&[film.clone(), film].concat(), 0, &[]));
        assert!(pieces.iter().all(|piece| piece.room != echo::Room::Silent));
        assert_eq!(pieces.last().unwrap().room, echo::Room::Echoes);
    }

    #[test]
    fn a_headset_that_is_pulled_out_is_noticed_beside_a_fan_too() {
        let reply = say("aeiouaeiouaeiouaeiou", 0.4);
        let mut room = Room::new();
        let walls = std::mem::replace(&mut room.walls, vec![0.0]);
        assert_eq!(room.pass(&reply, &noise(3_600, -45.0)).last().unwrap().room, echo::Room::Silent);
        room.walls = walls.iter().map(|wall| wall * 0.15).collect();
        let pieces = room.pass(&reply, &noise(3_600, -45.0));
        let clear = pieces.iter().position(|piece| piece.room == echo::Room::Echoes).unwrap();
        assert!(clear <= 125, "clear after {clear} pieces");
    }

    #[test]
    fn with_a_headset_the_user_is_heard_at_once_also_while_somebody_types() {
        let mut room = Room::new();
        room.walls = vec![0.0];
        // A key every 160 ms, much louder than the room.
        let keys = |ms: usize| -> Vec<i16> {
            let mut sound = noise(ms, -62.0);
            sound.chunks_mut(160 * 16).for_each(|part| part[..80].iter_mut().for_each(|sample| *sample *= 60));
            sound
        };
        let question = [quiet(600), say("oiaeuoiaeu", 0.1), quiet(700)].concat();
        room.pass(&[], &mixed(&question, &keys(3_000)));
        let words = [quiet(1_300), say("iuoeaiuoea", 0.1), quiet(1_000)].concat();
        let pieces = room.pass(&say("aeiouaeiouaeiouaeiou", 0.4), &mixed(&words, &keys(3_600)));
        let first = pieces.iter().position(|piece| piece.voice >= 0.8).unwrap() * 20;
        assert!((1_320..=1_500).contains(&first), "a voice at 1300 ms, heard at {first}");
    }

    #[test]
    fn with_a_headset_whoever_begins_right_after_the_assistant_is_heard_at_once() {
        let mut room = Room::new();
        room.walls = vec![0.0];
        let question = [quiet(600), say("oiaeuoiaeu", 0.1), quiet(700)].concat();
        let reply = say("aeiouaeiouaeiouaeiou", 0.4);
        room.pass(&[], &mixed(&question, &noise(3_000, -62.0)));
        assert_eq!(room.pass(&reply, &noise(3_600, -62.0)).last().unwrap().room, echo::Room::Silent);
        // The user goes on speaking while the assistant has already begun.
        for begins in [200, 350, 500, 650] {
            room.pass(&[], &mixed(&question, &noise(3_000, -62.0)));
            let words = [quiet(begins), say("iuoeaiuoea", 0.1), quiet(1_800 - begins)].concat();
            let pieces = room.pass(&reply, &mixed(&words, &noise(3_600, -62.0)));
            let first = pieces.iter().position(|piece| piece.voice >= 0.8).unwrap() * 20;
            assert!(first <= begins + 350, "a voice at {begins} ms, heard at {first}");
            assert!(pieces.iter().all(|piece| piece.room == echo::Room::Silent), "a voice at {begins} ms");
        }
    }

    #[test]
    fn a_quiet_film_from_the_loudspeaker_is_found_before_it_counts_as_the_user() {
        let film = say("aeiouaeiouaeiouaeiou", 0.4);
        // It is 7 decibels louder at the microphone than the fan.
        for seed in 0..4 {
            let mut room = Room::new();
            room.walls.iter_mut().for_each(|wall| *wall *= 0.12);
            let pieces = room.play(&film[seed * 2_000..], 0, &noise(3_600, -48.0)[seed * 2_000..]);
            let clear = pieces.iter().position(|piece| piece.room == echo::Room::Echoes);
            assert!(clear.is_some_and(|clear| clear < 100), "film {seed}: clear after {clear:?} pieces");
        }
    }

    #[test]
    fn a_quiet_microphone_is_made_louder_and_what_is_far_away_does_not_count() {
        let mut ears = Ears::default();
        let words = at_rate(&[quiet(300), say("aiueoaiueoaiueoaiueo", 0.01), quiet(300)].concat(), 48_000);
        let (pieces, first) = listen(&mut ears, &words, 48_000, 480);
        assert!(first.is_some());
        let power = |piece: &Piece| piece.sound.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>() / 320.0;
        let loudest = |pieces: &[Piece]| pieces.iter().map(power).fold(0.0, f64::max).sqrt();
        assert!(loudest(&pieces[150..]) > 3.0 * loudest(&pieces[15..30]), "it gets louder while somebody speaks");
        // The same voice from the next room.
        let far: Vec<f32> = words.iter().map(|sample| sample * 0.02).collect();
        let (pieces, _) = listen(&mut ears, &far, 48_000, 480);
        assert!(pieces.iter().all(|piece| piece.voice < 0.1));
        // Another microphone begins without what was learned about this one.
        ears.use_microphone("another one");
        let (pieces, _) = listen(&mut ears, &words, 48_000, 480);
        assert!(loudest(&pieces[150..]) > 3.0 * loudest(&pieces[15..30]));
    }
}
