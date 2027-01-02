//! Finds out whether somebody speaks over the assistant (spec 8.5).
//!
//! What a loudspeaker plays never goes away completely: a cheap one distorts it, and the walls send it back. What stays behind sounds
//! like a voice, because it is one. So the speech detection alone cannot say who speaks, and the assistant got quieter or stopped because
//! of itself. But in every range of tones, it is known what was played a moment ago, and how much of it usually stays behind in this
//! room. Whoever speaks over the assistant is heard in the gaps of its voice: more is left there than it can explain.
//!
//! In 16 made-up rooms with real voices, among them a loudspeaker that distorts, a microphone that changes its own loudness, bare walls
//! and a fan, this was compared with what was there before. Whoever changes a number here has to try both sides: how often the assistant
//! stops because of itself, and how long the user has to speak until it stops. The results are in
//! `docs/decisions/0011-phase-2-working-choices.md`.

use std::collections::VecDeque;

use crate::echo::{BANDS, Bands};

/// In a room, sound fades by this much in a block, in decibels, or faster.
const FADES: f32 = 0.8;
/// What is hardly louder than the room itself explains nothing. Its noise can get louder, and that is noticed after a while.
const OVER_THE_NOISE: f32 = 9.0;
const NOISE_RISES: f32 = 0.02;
/// Below this, the assistant is silent, and so is a range of tones below the second one.
const SPEAKS: f32 = -50.0;
const HAS_TONES: f32 = -62.0;
/// Only what has just been played says how much stays behind, and not what still rings.
const FRESH: f32 = 10.0;
/// How much usually stays behind is an average, and it counts this many times how far it mostly is away from it. A band is known after
/// some blocks. Of more than the last ones in `REMEMBERS`, only a little counts.
const SPREAD: f32 = 1.6;
const LEAST_SPREAD: f32 = 2.0;
const KNOWN: f32 = 15.0;
const REMEMBERS: f32 = 800.0;
/// A single moment says little: no band counts for more than this, and no moment for more than twice the limit.
const MOST_OF_A_BAND: f32 = 18.0;
const MOST_OF_A_MOMENT: f32 = 2.0;
/// It learns only from what was this many blocks ago. Until then, somebody who speaks would have been noticed, and their voice is not
/// learned as if it were the assistant's.
const LATER: usize = 40;
/// After so many blocks of the assistant's voice, 1.5 s, enough is known to say anything.
const LEARNS: usize = 150;
/// And the speech detection has to have heard a voice in so many of the last blocks. Otherwise it is a cup on the table.
const VOICE_OF: u32 = 40;
const VOICES: u32 = 6;
/// Each time it was wrong in this room, more is needed from then on: so many more blocks with a voice, and so much more that is not
/// explained. After a minute of the assistant's voice without a mistake, one of them is forgiven.
const MORE_VOICES: u32 = 4;
const MORE_LEFT: f32 = 0.35;
const MOST_WRONG: u16 = 3;
const A_MINUTE: usize = 6_000;

/// Now and then, the canceller loses the way of the echo, and has to find it again: the loudspeaker has started anew, and Windows plays some
/// thousandths of a second earlier or later. For a second or so, nearly the whole voice of the assistant is left then. That shows in the
/// bands in which the microphone hears just as much as it always does of this voice: hardly anything is taken away there any more. In
/// this time, only what the microphone itself hears counts, and there has to be more than this voice explains.
const AS_ALWAYS: f32 = 6.0;
const HARDLY_TAKEN: f32 = 4.0;
const PART_TAKEN: f32 = 0.5;
const USUALLY_TAKEN: f32 = 4.0;
const ALMOST_ALL: f32 = 0.75;
const LATELY: usize = 8;
/// What was left meanwhile still counts for so many blocks in what was heard last. So it lasts that much longer.
const FINDS_IT: usize = 40;

/// How much was left that the assistant's voice does not explain, on average over some blocks: a short time for a loud voice, and a longer
/// one for a soft one.
struct Look {
    blocks: usize,
    /// It is somebody from here on, or from so many times the most that was usual in this room. That is slowly forgotten, and it has a
    /// ceiling, so that somebody with a soft voice, who was not noticed, does not make it deaf to them.
    least: f32,
    times: f32,
    usual: f32,
    /// So many times more is needed, because it was wrong before.
    care: f32,
    last: VecDeque<f32>,
}

const FORGETS: f32 = 0.9995;
const MOST_USUAL: f32 = 3.0;

impl Look {
    fn new(blocks: usize, least: f32, times: f32) -> Self {
        Self { blocks, least, times, usual: 0.5, care: 1.0, last: VecDeque::with_capacity(blocks + 1) }
    }

    fn limit(&self) -> f32 {
        self.least.max(self.usual * self.times) * self.care
    }

    #[expect(clippy::cast_precision_loss, reason = "a small number")]
    fn average(&self) -> f32 {
        self.last.iter().sum::<f32>() / self.blocks as f32
    }

    fn add(&mut self, unexplained: f32) -> f32 {
        self.last.push_back(unexplained.min(self.limit() * MOST_OF_A_MOMENT));
        if self.last.len() > self.blocks {
            self.last.pop_front();
        }
        self.average()
    }

    fn learn(&mut self, average: f32) {
        self.usual = (self.usual * FORGETS).max(average.min(self.least * MOST_USUAL));
    }
}

/// What usually stays behind in one band, compared with what was played, in decibels.
#[derive(Clone, Copy, Default)]
struct Usual {
    average: f32,
    /// The average of the squares of how far it was away from that.
    spread: f32,
    count: f32,
}

impl Usual {
    fn learn(&mut self, left: f32) {
        self.count += 1.0;
        let part = self.count.recip().max(REMEMBERS.recip());
        let mut away = left - self.average;
        if self.count > 10.0 {
            away = away.clamp(-15.0, 15.0);
        }
        self.average += part * away;
        self.spread += part * (away * away * (1.0 - part) - self.spread);
    }

    /// Hardly ever more than this stays behind. As long as nothing is known, that is as much as was played.
    fn most(&self) -> f32 {
        if self.count < KNOWN { 0.0 } else { self.average + SPREAD * self.spread.sqrt().max(LEAST_SPREAD) }
    }
}

/// What was there a moment ago, until something is learned from it.
struct Moment {
    /// How much was left in each band, and how much the microphone heard, where that says something.
    left: [Option<f32>; BANDS],
    heard: [Option<f32>; BANDS],
    averages: Option<[f32; 2]>,
    heard_average: f32,
    /// How much the canceller took away, and whether it had lost the way.
    taken: Option<Taken>,
    lost: bool,
}

#[derive(Clone, Copy)]
struct Taken {
    average: f32,
    few: f32,
}

pub struct Over {
    usual: [Usual; BANDS],
    looks: [Look; 2],
    /// The same for the microphone itself, before anything is taken away.
    usually_heard: [Usual; BANDS],
    heard: Look,
    /// How much the canceller takes away of the assistant's voice, and how much it was in the last blocks.
    usually_taken: Usual,
    taken: VecDeque<Option<Taken>>,
    /// For how many more blocks nobody trusts the canceller.
    lost: usize,
    /// How loud the room is by itself. Nothing as long as nothing was heard.
    noise: Option<Bands>,
    /// How loud what was played can still be in the room.
    rings: Bands,
    lately: VecDeque<Moment>,
    /// For how many blocks the assistant has spoken, and in which of the last ones there was a voice: one bit for each.
    spoken: usize,
    voices: u64,
    /// How often it was wrong, and how long the assistant had spoken when that was the last time.
    wrong: u16,
    wrong_at: usize,
}

impl Default for Over {
    fn default() -> Self {
        Self {
            usual: [Usual::default(); BANDS],
            looks: [Look::new(16, 0.8, 2.0), Look::new(40, 0.9, 1.3)],
            usually_heard: [Usual::default(); BANDS],
            heard: Look::new(16, 0.8, 1.3),
            usually_taken: Usual::default(),
            taken: VecDeque::with_capacity(LATELY + 1),
            lost: 0,
            noise: None,
            rings: [f32::MIN; BANDS],
            lately: VecDeque::with_capacity(LATER + 1),
            spoken: 0,
            voices: 0,
            wrong: 0,
            wrong_at: 0,
        }
    }
}

impl Over {
    /// The assistant does not speak, so nobody speaks over it.
    pub fn rest(&mut self, heard: &Bands) {
        self.look_at_the_noise(heard);
        self.forget_the_moment();
    }

    /// What was heard just now belongs to nothing that comes.
    pub fn forget_the_moment(&mut self) {
        self.rings = [f32::MIN; BANDS];
        self.lately.clear();
        self.looks.iter_mut().for_each(|look| look.last.clear());
        self.heard.last.clear();
        self.taken.clear();
        (self.lost, self.voices) = (0, 0);
    }

    /// How much was not explained just now, over a short time and a longer one, and how much is enough.
    pub fn how_sure(&self) -> [(f32, f32); 2] {
        self.looks.each_ref().map(|look| (look.average(), look.limit()))
    }

    /// The assistant has fallen silent, and then there was nobody.
    pub fn was_wrong(&mut self) {
        self.take_care(self.wrong + 1);
    }

    fn take_care(&mut self, wrong: u16) {
        (self.wrong, self.wrong_at) = (wrong.min(MOST_WRONG), self.spoken);
        let care = 1.0 + MORE_LEFT * f32::from(self.wrong);
        self.looks.iter_mut().chain([&mut self.heard]).for_each(|look| look.care = care);
    }

    /// It was somebody after all.
    pub fn was_right(&mut self) {
        self.take_care(self.wrong.saturating_sub(1));
    }

    /// Takes the next block while the assistant speaks: how loud what it says arrives in each band, how loud the microphone is there, how
    /// loud it is after the first step of the canceller, and whether the speech detection hears a voice. `sounds_like_it` says whether what
    /// is left goes up and down like what was played. Says whether somebody speaks over the assistant.
    pub fn hear(
        &mut self,
        arrives: &Bands,
        heard: &Bands,
        left: &Bands,
        voice: bool,
        sounds_like_it: impl FnOnce() -> bool,
    ) -> bool {
        self.look_at_the_noise(left);
        let noise = self.noise.unwrap_or(*left);
        for (rings, arrives) in self.rings.iter_mut().zip(arrives) {
            *rings = arrives.max(*rings - FADES);
        }
        let speaks = self.rings.iter().any(|rings| *rings > SPEAKS);
        self.spoken += usize::from(speaks);
        if self.wrong > 0 && self.spoken - self.wrong_at > A_MINUTE {
            self.take_care(self.wrong - 1);
        }
        self.voices = self.voices << 1 | u64::from(voice);

        let unexplained = self.unexplained(left, &self.usual, &noise);
        let heard_average = self.heard.add(self.unexplained(heard, &self.usually_heard, &noise));
        let says_something =
            |band: usize| speaks && self.rings[band] > HAS_TONES && arrives[band] > self.rings[band] - FRESH;
        let over_the_noise = |band: usize, loud: f32| {
            (says_something(band) && loud > noise[band] + OVER_THE_NOISE).then(|| loud - self.rings[band])
        };
        let lefts = std::array::from_fn(|band| over_the_noise(band, left[band]));
        let heards: [Option<f32>; BANDS] = std::array::from_fn(|band| over_the_noise(band, heard[band]));
        let taken = self.taken_from(heard, left, &heards);
        self.taken.push_back(taken);
        if self.taken.len() > LATELY {
            self.taken.pop_front();
        }
        self.lost = if self.has_lost_the_way() && sounds_like_it() { FINDS_IT } else { self.lost.saturating_sub(1) };
        let lost = self.lost > 0;
        let limits = [self.looks[0].limit(), self.looks[1].limit()];
        let averages = [self.looks[0].add(unexplained), self.looks[1].add(unexplained)];
        let knows = self.spoken > LEARNS;
        let has_voice =
            (self.voices & ((1 << VOICE_OF) - 1)).count_ones() >= VOICES + MORE_VOICES * u32::from(self.wrong);
        let over = knows
            && has_voice
            && averages.iter().zip(limits).any(|(average, limit)| *average > limit)
            && (!lost || heard_average > self.heard.limit());

        // When somebody is noticed, the assistant falls silent, and what was there just before waits. If it goes on, it was wrong, and learns
        // from that. If not, it was the user, and nothing is learned of them.
        if arrives.iter().all(|band| *band < HAS_TONES) {
            return over;
        }
        if self.lately.len() >= LATER
            && let Some(before) = self.lately.pop_front()
        {
            self.learn(&before);
        }
        let averages = (speaks && self.spoken > LEARNS).then_some(averages);
        self.lately.push_back(Moment { left: lefts, heard: heards, averages, heard_average, taken, lost });
        over
    }

    /// How much more there is than the assistant's voice and the room explain, on average over the bands.
    #[expect(clippy::cast_precision_loss, reason = "a small number")]
    fn unexplained(&self, sound: &Bands, usual: &[Usual; BANDS], noise: &Bands) -> f32 {
        let more = |band: usize| {
            let explained = (self.rings[band] + usual[band].most()).max(noise[band] + OVER_THE_NOISE);
            (sound[band] - explained).clamp(0.0, MOST_OF_A_BAND)
        };
        (0..BANDS).map(more).sum::<f32>() / BANDS as f32
    }

    /// How much the canceller takes away in the bands in which the microphone hears as much of the assistant as always, and in which part of
    /// them that is hardly anything. `heards` is how much it hears there now, compared with what was played.
    fn taken_from(&self, heard: &Bands, left: &Bands, heards: &[Option<f32>; BANDS]) -> Option<Taken> {
        let as_always = |band: &usize| {
            let usual = &self.usually_heard[*band];
            usual.count >= KNOWN && heards[*band].is_some_and(|now| (now - usual.average).abs() < AS_ALWAYS)
        };
        let hardly = HARDLY_TAKEN.max(self.usually_taken.average * PART_TAKEN);
        let (mut many, mut sum, mut few) = (0.0, 0.0, 0.0);
        for band in (0..BANDS).filter(as_always) {
            let taken = (heard[band] - left[band]).max(0.0);
            (many, sum, few) = (many + 1.0, sum + taken, few + f32::from(u8::from(taken < hardly)));
        }
        (many >= 2.0).then_some(Taken { average: sum / many, few: few / many })
    }

    /// Whoever speaks leaves most bands alone, and there the canceller goes on as before. If it has lost the way, it takes away hardly
    /// anything anywhere.
    #[expect(clippy::cast_precision_loss, reason = "a small number")]
    fn has_lost_the_way(&self) -> bool {
        let (many, few) = self.taken.iter().flatten().fold((0, 0.0), |(many, few), taken| (many + 1, few + taken.few));
        let usual = &self.usually_taken;
        many >= LATELY / 4 && usual.count >= KNOWN && usual.average > USUALLY_TAKEN && few / (many as f32) > ALMOST_ALL
    }

    fn learn(&mut self, moment: &Moment) {
        let all = |usual: &mut [Usual; BANDS], now: &[Option<f32>; BANDS]| {
            usual
                .iter_mut()
                .zip(now)
                .filter_map(|(usual, now)| Some((usual, (*now)?)))
                .for_each(|(usual, now)| usual.learn(now));
        };
        all(&mut self.usually_heard, &moment.heard);
        self.heard.learn(moment.heard_average);
        // What is left while the canceller looks for the way says nothing about later.
        if moment.lost {
            return;
        }
        all(&mut self.usual, &moment.left);
        if let Some(taken) = moment.taken {
            self.usually_taken.learn(taken.average);
        }
        if let Some(averages) = moment.averages {
            self.looks.iter_mut().zip(averages).for_each(|(look, average)| look.learn(average));
        }
    }

    fn look_at_the_noise(&mut self, heard: &Bands) {
        // Perfect silence, as some microphones give it at the beginning, says nothing about a room.
        if heard.iter().all(|band| *band < -80.0) {
            return;
        }
        let noise = self.noise.get_or_insert(*heard);
        for (noise, heard) in noise.iter_mut().zip(heard) {
            *noise = (*noise + NOISE_RISES).min(*heard);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two people and a room. Each of them has other tones in every syllable, and is silent in the others.
    struct Scene {
        over: Over,
        seed: u32,
        at: usize,
    }

    impl Scene {
        fn new() -> Self {
            let mut over = Over::default();
            over.rest(&[-60.0; BANDS]);
            Self { over, seed: 3, at: 0 }
        }

        /// From -1 to 1.
        fn dice(&mut self) -> f32 {
            self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f32::from(u16::try_from(self.seed >> 16).unwrap()) / 32_768.0 - 1.0
        }

        /// How loud somebody is now, whose syllables have so many blocks.
        fn says(&self, syllable: usize, loud: f32) -> Bands {
            let syllable = self.at / syllable;
            std::array::from_fn(|band| if (syllable * 7 + band * 5) % 9 < 4 { loud } else { -90.0 })
        }

        /// The assistant speaks for so many blocks, and perhaps somebody else. So much less of it stays behind, and it varies by 4
        /// decibels. Says after how many blocks that was noticed.
        fn run(&mut self, blocks: usize, less: f32, user: Option<f32>, voice: bool) -> Option<usize> {
            for block in 0..blocks {
                self.at += 1;
                let played = self.says(14, -6.0);
                let user_is_silent = user.is_none();
                let user = user.map_or([-90.0; BANDS], |loud| self.says(19, loud));
                let dice = self.dice();
                let with = |less: f32| -> Bands {
                    std::array::from_fn(|band| (played[band] - less + 4.0 * dice).max(user[band]).max(-60.0 + dice))
                };
                let (heard, left) = (with(1.0), with(less));
                if self.over.hear(&played, &heard, &left, voice, || user_is_silent) {
                    return Some(block);
                }
            }
            None
        }
    }

    #[test]
    fn what_stays_behind_in_a_room_is_nobody_and_whoever_speaks_over_it_is_noticed() {
        // A lot stays behind between bare walls, and hardly anything from a quiet loudspeaker.
        for less in [3.0, 12.0, 30.0] {
            let mut scene = Scene::new();
            assert_eq!(scene.run(3_000, less, None, true), None, "{less}");
            let noticed = scene.run(200, less, Some(-14.0), true);
            assert!(noticed.is_some_and(|blocks| blocks < 40), "{less}: {noticed:?}");
        }
    }

    #[test]
    fn while_the_canceller_looks_for_the_way_of_the_echo_only_the_microphone_counts() {
        let mut scene = Scene::new();
        assert_eq!(scene.run(2_000, 20.0, None, true), None);
        let limits = scene.over.how_sure().map(|(_, limit)| limit);
        // Windows plays a little later, and for a second nothing is taken away any more.
        assert_eq!(scene.run(100, 1.0, None, true), None);
        assert_eq!(scene.run(1_000, 20.0, None, true), None);
        assert!(
            scene.over.how_sure().iter().zip(limits).all(|((_, now), before)| *now <= before),
            "nothing is learned of that"
        );
        // Somebody who is about as loud as the assistant is heard even then.
        assert_eq!(scene.run(60, 1.0, None, true), None);
        let noticed = scene.run(200, 1.0, Some(-2.0), true);
        assert!(noticed.is_some_and(|blocks| blocks < 60), "{noticed:?}");
    }

    #[test]
    fn a_sound_that_is_no_voice_is_nobody() {
        let mut scene = Scene::new();
        scene.run(1_000, 12.0, None, false);
        assert_eq!(scene.run(200, 12.0, Some(-14.0), false), None);
    }

    #[test]
    fn nothing_is_learned_of_somebody_who_was_noticed() {
        let mut scene = Scene::new();
        scene.run(1_000, 12.0, None, true);
        for _ in 0..10 {
            let noticed = scene.run(200, 12.0, Some(-14.0), true);
            assert!(noticed.is_some_and(|blocks| blocks < 40), "{noticed:?}");
            // The assistant falls silent, and the user goes on.
            for _ in 0..50 {
                scene.at += 1;
                let user = scene.says(19, -14.0);
                let user = user.map(|band| band.max(-60.0));
                scene.over.hear(&[-90.0; BANDS], &user, &user, true, || false);
            }
            scene.over.rest(&[-60.0; BANDS]);
            assert_eq!(scene.run(300, 12.0, None, true), None);
        }
    }

    #[test]
    fn whoever_was_wrong_needs_more_and_is_forgiven_after_a_while() {
        let mut scene = Scene::new();
        scene.run(1_000, 12.0, None, true);
        let limits = |scene: &Scene| scene.over.how_sure().map(|(_, limit)| limit);
        let before = limits(&scene);
        for _ in 0..5 {
            scene.over.was_wrong();
        }
        let after = limits(&scene);
        assert!(after[0] > before[0] * 2.0 && after[0] < before[0] * 2.1, "{before:?} {after:?}");
        // It is not deaf even then.
        let mut noticed = None;
        for _ in 0..3 {
            noticed = noticed.or(scene.run(200, 12.0, Some(-6.0), true));
        }
        assert!(noticed.is_some());
        scene.over.rest(&[-60.0; BANDS]);
        assert_eq!(scene.run(20_000, 12.0, None, true), None);
        assert!(limits(&scene)[0] <= before[0], "{before:?} {:?}", limits(&scene));
    }
}
