//! What the assistant says, on its way to the user's ears (spec 8.1, 8.5). The server sends it faster than it can be spoken,
//! and in pieces. Here it waits until the sound card takes it, and here it is known what the user has really heard: the sound
//! card counts the samples that it has played, and this knows which of them were speech and which only silence.

use std::{collections::VecDeque, sync::Mutex};

/// Time as Windows stamps sound with it: steps of 100 nanoseconds since the PC was started.
pub type Ticks = u64;
const A_SECOND: u64 = 10_000_000;

/// So much has to be there before a sentence begins, and again after it has run dry, so that a hiccup of the connection does
/// not cut it: 80 ms.
const CUSHION_MS: usize = 80;
/// Sound that begins in the middle would click, so it takes 5 ms.
const FADE_MS: usize = 5;
/// While somebody may be starting to speak, the assistant is this loud, 15 decibels less than usual. It gets there within 20 ms, so that it
/// does not sound like a break, stays so for 300 ms, and then takes 150 ms to come back.
const LOW: f32 = 0.178;
const GETS_LOW_MS: usize = 20;
const LOW_MS: usize = 300;
const COMES_BACK_MS: usize = 150;

/// What the user has just heard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum News {
    /// Something begins: the words that were spoken beforehand, or the answer itself.
    Begins { ready: bool },
    /// Everything that has come so far was heard, and more is to come.
    Waits,
    /// The reply was heard to its end.
    Ends,
}

/// Something that the sound card has got. `ready` says which part of the reply it is. Without it, it is silence, or something
/// that nobody wants to hear any more.
struct Stretch {
    samples: usize,
    ready: Option<bool>,
}

#[derive(Default)]
struct Inside {
    /// What the sound card has not got yet, and how much of it belongs to which part of the reply, in their order.
    waiting: VecDeque<i16>,
    parts: VecDeque<(usize, bool)>,
    /// Nothing more comes.
    complete: bool,
    /// The end has been told.
    over: bool,
    paused: bool,
    /// Enough was there to begin, and since then it has never run dry.
    flows: bool,
    /// How loud the next sample is, from 0 to 1.
    volume: f32,
    /// So many more samples are played at a low volume. Afterwards it comes back slowly.
    low: usize,
    comes_back: bool,
    /// Samples of this reply that were heard, and which part of it is heard now.
    heard: usize,
    sounding: Option<bool>,

    /// What the sound card has got and, as far as is known, has not played yet. It begins at `start`.
    given_away: VecDeque<Stretch>,
    /// The speech in it, because it may have to be taken back.
    speech: VecDeque<i16>,
    start: u64,
    /// Everything that the sound card has got since it was started, silence included.
    given: u64,
    /// Where it was when somebody looked the last time, and when that was.
    seen: (u64, Ticks),
    /// It has to forget what it has got.
    cut: bool,
    /// A short sound that has nothing to do with the reply.
    chime: VecDeque<i16>,
}

pub struct Mouth {
    /// Samples a second.
    rate: usize,
    inside: Mutex<Inside>,
}

impl Inside {
    /// Whether speech comes next.
    fn next(&mut self, cushion: usize) -> bool {
        self.flows = !self.waiting.is_empty() && (self.flows || self.complete || self.waiting.len() >= cushion);
        self.flows && !self.paused
    }

    /// How loud the next sample is. It goes from one volume to another in small steps, so that nothing clicks.
    fn next_volume(&mut self, fade: f32, down: f32, back: f32) -> f32 {
        let (to, step) = if self.low > 0 {
            self.low -= 1;
            (LOW, down)
        } else {
            (1.0, if self.comes_back && self.volume >= LOW { back } else { fade })
        };
        self.volume += (to - self.volume).clamp(-step, step);
        self.comes_back &= self.volume < 1.0;
        self.volume
    }

    /// The sound card has played everything up to `position`.
    fn advance(&mut self, position: u64, cushion: usize) -> Vec<News> {
        let mut news = Vec::new();
        let position = position.min(self.given);
        while let Some(first) = self.given_away.front_mut() {
            let now = first.samples.min(usize::try_from(position.saturating_sub(self.start)).unwrap_or(usize::MAX));
            if now == 0 {
                break;
            }
            first.samples -= now;
            self.start += now as u64;
            if let Some(ready) = first.ready {
                self.speech.drain(..now);
                self.heard += now;
                if self.sounding.replace(ready) != Some(ready) {
                    news.push(News::Begins { ready });
                }
            }
            if first.samples == 0 {
                self.given_away.pop_front();
            }
        }
        if self.speech.is_empty() && !self.paused && !self.next(cushion) {
            if self.complete && !self.over {
                (self.over, self.sounding) = (true, None);
                news.push(News::Ends);
            } else if self.sounding.take().is_some() {
                news.push(News::Waits);
            }
        }
        news
    }

    /// The sound card begins anew at 0. What it has got and nobody has heard waits again.
    fn take_back(&mut self, now: Ticks) {
        while let Some(sample) = self.speech.pop_back() {
            self.waiting.push_front(sample);
        }
        for Stretch { samples, ready } in std::mem::take(&mut self.given_away).into_iter().rev() {
            let Some(ready) = ready else { continue };
            match self.parts.front_mut() {
                Some((count, part)) if *part == ready => *count += samples,
                _ => self.parts.push_front((samples, ready)),
            }
        }
        (self.start, self.given, self.seen) = (0, 0, (0, now));
        (self.flows, self.volume, self.cut) = (false, 0.0, false);
    }
}

impl Mouth {
    pub fn new(rate: u32) -> Self {
        Self { rate: rate as usize, inside: Mutex::default() }
    }

    fn inside<T>(&self, work: impl FnOnce(&mut Inside) -> T) -> T {
        work(&mut self.inside.lock().expect("no other thread has failed while it spoke"))
    }

    fn cushion(&self) -> usize {
        self.rate * CUSHION_MS / 1000
    }

    // What the conversation wants.

    /// Adds sound at the end. 16 bits, mono, little-endian. A piece that ends in the middle of a sample cannot come from our
    /// server.
    pub fn add(&self, sound: &[u8], ready: bool) {
        self.inside(|inside| {
            let (samples, _) = sound.as_chunks::<2>();
            if samples.is_empty() {
                return;
            }
            inside.waiting.extend(samples.iter().map(|sample| i16::from_le_bytes(*sample)));
            match inside.parts.back_mut() {
                Some((count, part)) if *part == ready => *count += samples.len(),
                _ => inside.parts.push_back((samples.len(), ready)),
            }
        });
    }

    /// Nothing more comes for this reply.
    pub fn finish(&self) {
        self.inside(|inside| inside.complete = true);
    }

    /// Quieter for a moment. Somebody may be starting to speak. It is heard as soon as the sound card has played what it has
    /// got.
    pub fn lower(&self) {
        self.inside(|inside| {
            (inside.low, inside.comes_back) = (self.rate * LOW_MS / 1000, true);
        });
    }

    /// Silence at once. What was not heard yet stays.
    pub fn pause(&self) {
        self.inside(|inside| {
            inside.paused = true;
            inside.cut |= !inside.speech.is_empty();
        });
    }

    pub fn go_on(&self) {
        self.inside(|inside| inside.paused = false);
    }

    /// Silence at once, and nothing of this reply is left. Says how many milliseconds of it the user has heard. What is added
    /// from now on belongs to another one.
    pub fn hush(&self, now: Ticks) -> u32 {
        let (rate, cushion) = (self.rate, self.cushion());
        self.inside(|inside| {
            // The sound card has gone on playing since somebody has looked.
            let (position, looked) = inside.seen;
            inside.advance(position + now.saturating_sub(looked) * rate as u64 / A_SECOND, cushion);
            let heard = inside.heard;
            let mut given_away = std::mem::take(&mut inside.given_away);
            given_away.iter_mut().for_each(|stretch| stretch.ready = None);
            *inside = Inside {
                given_away,
                start: inside.start,
                given: inside.given,
                seen: inside.seen,
                cut: inside.cut || !inside.speech.is_empty(),
                chime: std::mem::take(&mut inside.chime),
                ..Inside::default()
            };
            u32::try_from(heard * 1000 / rate).unwrap_or(u32::MAX)
        })
    }

    /// Plays a short sound beside everything else.
    pub fn chime(&self, sound: &[i16]) {
        self.inside(|inside| inside.chime = sound.iter().copied().collect());
    }

    // What the sound card does.

    /// Whether speech is played or is about to be. Then the sound card gets a larger supply.
    pub fn speaks(&self) -> bool {
        let cushion = self.cushion();
        self.inside(|inside| inside.next(cushion))
    }

    /// Whether there is anything to play, now or later. If not, the sound card can rest.
    pub fn is_empty(&self) -> bool {
        self.inside(|inside| {
            let began = inside.heard > 0 || !inside.waiting.is_empty() || !inside.speech.is_empty();
            inside.chime.is_empty() && (inside.over || !(began || inside.complete))
        })
    }

    /// Fills what the sound card takes next, and says where in its count that begins.
    pub fn fill(&self, out: &mut [i16]) -> u64 {
        let step = |way: f32, ms: usize| way / ((self.rate * ms / 1000).max(1) as f32);
        let (fade, down) = (step(1.0, FADE_MS), step(1.0 - LOW, GETS_LOW_MS));
        let (back, cushion) = (step(1.0 - LOW, COMES_BACK_MS), self.cushion());
        self.inside(|inside| {
            let at = inside.given;
            let mut done = 0;
            while done < out.len() {
                let rest = &mut out[done..];
                let (samples, ready) = if inside.next(cushion) {
                    let (left, ready) = inside.parts.front_mut().expect("every sample belongs to a part");
                    let samples = rest.len().min(*left);
                    let part = *ready;
                    *left -= samples;
                    if *left == 0 {
                        inside.parts.pop_front();
                    }
                    for slot in &mut rest[..samples] {
                        let sample = inside.waiting.pop_front().unwrap_or(0);
                        inside.speech.push_back(sample);
                        *slot = scaled(sample, inside.next_volume(fade, down, back));
                    }
                    (samples, Some(part))
                } else {
                    rest.fill(0);
                    inside.volume = 0.0;
                    (rest.len(), None)
                };
                match inside.given_away.back_mut() {
                    Some(last) if last.ready == ready => last.samples += samples,
                    _ => inside.given_away.push_back(Stretch { samples, ready }),
                }
                inside.given += samples as u64;
                done += samples;
            }
            let count = out.len().min(inside.chime.len());
            for (slot, sample) in out.iter_mut().zip(inside.chime.drain(..count)) {
                *slot = slot.saturating_add(sample);
            }
            at
        })
    }

    /// The sound card has played everything up to `position`, at the time `at`.
    pub fn played(&self, position: u64, at: Ticks) -> Vec<News> {
        let cushion = self.cushion();
        self.inside(|inside| {
            inside.seen = (position, at);
            inside.advance(position, cushion)
        })
    }

    /// Whether the sound card has to forget what it has got. Afterwards, `cut` has to be called.
    pub fn wants_silence(&self) -> bool {
        self.inside(|inside| inside.cut)
    }

    /// The sound card has stopped after it had played everything up to `position`, and has forgotten the rest. It begins
    /// anew at 0.
    pub fn cut(&self, position: u64, now: Ticks) -> Vec<News> {
        let cushion = self.cushion();
        self.inside(|inside| {
            let news = inside.advance(position, cushion);
            inside.take_back(now);
            news
        })
    }

    /// There is no sound card any more. Another one goes on with what nobody has heard.
    pub fn moved(&self, now: Ticks) {
        self.inside(|inside| inside.take_back(now));
    }

    /// There is none at all. The user can read the reply, so it counts as over as soon as all of it is there.
    pub fn nobody_plays(&self) -> Vec<News> {
        self.inside(|inside| {
            let mut news = Vec::new();
            if let Some((_, ready)) = inside.parts.pop_back() {
                news.push(News::Begins { ready });
            }
            inside.parts.clear();
            inside.waiting.clear();
            // Minutes later, on a headset that was plugged in, nobody would know what it means.
            inside.chime.clear();
            if inside.complete && !inside.over {
                inside.over = true;
                news.push(News::Ends);
            }
            news
        })
    }
}

#[expect(clippy::cast_possible_truncation, reason = "it never gets louder than it was")]
fn scaled(sample: i16, volume: f32) -> i16 {
    if volume >= 1.0 { sample } else { (f32::from(sample) * volume) as i16 }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 1000 samples a second, so that a sample is a millisecond. A fade has 5 of them, and the cushion 80.
    const RATE: u32 = 1_000;
    const MS: Ticks = A_SECOND / 1_000;

    fn sound(samples: impl IntoIterator<Item = i16>) -> Vec<u8> {
        samples.into_iter().flat_map(i16::to_le_bytes).collect()
    }

    fn loud(ms: usize) -> Vec<u8> {
        sound(vec![1_000; ms])
    }

    /// A sound card that has 50 ms in advance and looks every 10 ms.
    struct Card {
        mouth: Mouth,
        now: Ticks,
        /// What it was started with, and what it has got since.
        begun: Ticks,
        got: Vec<i16>,
        /// All that came out of it.
        out: Vec<i16>,
        news: Vec<(u64, News)>,
    }

    impl Card {
        fn new() -> Self {
            Self { mouth: Mouth::new(RATE), now: 0, begun: 0, got: Vec::new(), out: Vec::new(), news: Vec::new() }
        }

        fn position(&self) -> usize {
            usize::try_from((self.now - self.begun) / MS).unwrap().min(self.got.len())
        }

        fn note(&mut self, news: Vec<News>) {
            let now = self.now / MS;
            self.news.extend(news.into_iter().map(|one| (now, one)));
        }

        fn supply(&mut self) {
            let news = self.mouth.played(self.position() as u64, self.now);
            self.note(news);
            let ahead = if self.mouth.speaks() { 50 } else { 20 };
            let mut more = vec![77; (self.position() + ahead).saturating_sub(self.got.len())];
            assert_eq!(self.mouth.fill(&mut more), self.got.len() as u64);
            self.got.extend(more);
        }

        fn run(&mut self, ms: u64) {
            for _ in 0..ms / 10 {
                if self.mouth.wants_silence() {
                    self.silence();
                }
                self.supply();
                self.now += 10 * MS;
            }
        }

        fn silence(&mut self) {
            let position = self.position();
            self.out.extend(self.got.drain(..position));
            self.got.clear();
            let news = self.mouth.cut(position as u64, self.now);
            self.note(news);
            self.begun = self.now;
        }

        fn told(&mut self) -> Vec<(u64, News)> {
            std::mem::take(&mut self.news)
        }

        /// Milliseconds that could be heard so far.
        fn heard(&self) -> usize {
            self.out.iter().chain(&self.got[..self.position()]).filter(|sample| **sample != 0).count()
        }
    }

    #[test]
    fn it_waits_for_a_cushion_then_speaks_and_tells_what_is_heard_and_when() {
        let mut card = Card::new();
        card.run(100);
        card.mouth.add(&loud(60), true);
        card.run(100);
        assert_eq!((card.heard(), card.told()), (0, vec![]), "60 ms are not enough yet");
        card.mouth.add(&loud(40), true);
        card.run(200);
        // The sound card had some silence in advance.
        assert_eq!(card.told(), [(220, News::Begins { ready: true }), (310, News::Waits)]);
        assert_eq!(card.heard(), 100);
        assert!(!card.mouth.is_empty());
        // The answer itself comes a moment later.
        card.mouth.add(&loud(100), false);
        card.mouth.finish();
        card.run(200);
        assert_eq!(card.told(), [(420, News::Begins { ready: false }), (510, News::Ends)]);
        assert!(card.mouth.is_empty());
        assert_eq!(card.mouth.hush(card.now), 200);
        card.run(100);
        assert_eq!((card.heard(), card.told()), (200, vec![]));
    }

    #[test]
    fn from_the_first_words_to_the_answer_without_a_gap_is_told_too() {
        let mut card = Card::new();
        card.mouth.add(&loud(50), true);
        card.mouth.add(&loud(50), false);
        card.mouth.finish();
        card.run(200);
        let news: Vec<News> = card.told().into_iter().map(|(_, one)| one).collect();
        assert_eq!(news, [News::Begins { ready: true }, News::Begins { ready: false }, News::Ends]);
        assert_eq!(card.heard(), 100);
    }

    #[test]
    fn a_reply_that_was_heard_before_its_end_was_known_still_ends_once() {
        let mut card = Card::new();
        card.mouth.add(&loud(100), false);
        card.run(200);
        card.told();
        card.mouth.finish();
        card.run(100);
        assert_eq!(card.told(), [(200, News::Ends)]);
        // Shorter than the cushion, and complete: nobody waits for more.
        card.mouth.hush(card.now);
        card.mouth.add(&loud(30), false);
        card.mouth.finish();
        card.run(100);
        assert_eq!(card.heard(), 130);
        // And one without any sound.
        card.mouth.hush(card.now);
        card.told();
        card.mouth.finish();
        card.run(20);
        assert_eq!(card.told().len(), 1);
    }

    #[test]
    fn it_falls_silent_at_once_and_goes_on_where_it_was_heard_last() {
        let mut card = Card::new();
        // Loud enough that a fade leaves something of it.
        card.mouth.add(&sound(1_001..=2_000), false);
        card.run(300);
        card.told();
        card.mouth.pause();
        assert!(card.mouth.wants_silence());
        card.run(500);
        assert_eq!(card.heard(), 300, "nothing after the moment of the pause");
        assert_eq!(card.told(), [], "it is not waiting for the server");
        card.mouth.go_on();
        card.mouth.finish();
        card.run(1_000);
        assert_eq!(card.heard(), 1_000, "nothing is lost and nothing comes twice");
        assert_eq!(card.told().last().unwrap().1, News::Ends);
        let went_on = card.got.iter().position(|sample| *sample != 0).unwrap();
        assert_eq!(card.got[went_on + 4], 1_305, "after a fade of 5 ms it is as loud as before");
        assert_eq!(card.got[went_on], 1_301 / 5);
        assert_eq!(card.mouth.hush(card.now), 1_000);
    }

    #[test]
    fn it_gets_quieter_at_once_and_comes_back_slowly() {
        let mut card = Card::new();
        card.mouth.add(&loud(2_000), false);
        card.run(300);
        card.mouth.lower();
        card.run(100);
        // Another sign that somebody speaks: it stays quiet for longer.
        card.mouth.lower();
        card.run(1_000);
        let quiet = card.got.iter().filter(|sample| (170..180).contains(*sample)).count();
        assert!((375..=460).contains(&quiet), "{quiet} ms");
        let coming_back = card.got.iter().filter(|sample| (180..1_000).contains(*sample)).count();
        assert!((160..=180).contains(&coming_back), "{coming_back} ms, with the 20 on the way down");
        assert_eq!(card.got[1_000], 1_000);
        card.mouth.finish();
        card.run(1_000);
        assert_eq!((card.heard(), card.mouth.hush(card.now)), (2_000, 2_000), "nothing is lost");
        // The next reply is as loud as always.
        card.mouth.add(&loud(100), false);
        card.mouth.finish();
        card.run(300);
        assert!(card.got.iter().rev().filter(|sample| **sample == 1_000).count() > 1_000 + 90);
    }

    #[test]
    fn after_a_hush_nothing_of_it_is_left_and_another_reply_can_begin_at_once() {
        let mut card = Card::new();
        card.mouth.add(&loud(1_000), false);
        card.run(300);
        // Somebody interrupts between two looks at the sound card.
        card.now += 4 * MS;
        assert_eq!(card.mouth.hush(card.now), 304);
        card.mouth.add(&sound(vec![70; 100]), true);
        card.mouth.finish();
        card.told();
        // The sound card had 50 ms of the old reply, and takes something of the new one before it is told to stop.
        card.supply();
        card.run(200);
        assert_eq!(card.heard(), 304 + 100);
        assert_eq!(card.got.iter().filter(|sample| **sample == 70).count(), 100 - 4, "without the fade");
        let news: Vec<News> = card.told().into_iter().map(|(_, one)| one).collect();
        assert_eq!(news, [News::Begins { ready: true }, News::Ends]);
        assert_eq!(card.mouth.hush(card.now), 100);
        assert_eq!(card.mouth.hush(card.now), 0, "a second time there is nothing");
    }

    #[test]
    fn another_loudspeaker_goes_on_with_what_nobody_has_heard() {
        let mut card = Card::new();
        card.mouth.add(&sound(1_001..=1_400), true);
        card.mouth.add(&sound(1_401..=1_600), false);
        card.mouth.finish();
        card.run(210);
        card.supply();
        card.told();
        card.mouth.moved(card.now);
        let position = card.position();
        card.out.extend(card.got.drain(..position));
        card.got.clear();
        card.begun = card.now;
        card.run(600);
        assert_eq!(card.heard(), 600);
        let news: Vec<News> = card.told().into_iter().map(|(_, one)| one).collect();
        assert_eq!(news, [News::Begins { ready: false }, News::Ends]);
        assert_eq!(card.mouth.hush(card.now), 600);
    }

    #[test]
    fn without_any_loudspeaker_the_reply_is_over_when_it_is_complete() {
        let mouth = Mouth::new(RATE);
        mouth.add(&loud(100), true);
        assert_eq!(mouth.nobody_plays(), [News::Begins { ready: true }]);
        mouth.add(&loud(100), false);
        mouth.finish();
        assert_eq!(mouth.nobody_plays(), [News::Begins { ready: false }, News::Ends]);
        assert_eq!(mouth.nobody_plays(), []);
        assert!(mouth.is_empty());
        assert_eq!(mouth.hush(0), 0);
        // A chime does not wait for a loudspeaker either.
        mouth.chime(&[500; 30]);
        mouth.nobody_plays();
        assert!(mouth.is_empty());
    }

    #[test]
    fn a_chime_is_heard_beside_the_reply_and_does_not_count() {
        let mut card = Card::new();
        card.mouth.chime(&[500; 30]);
        assert!(!card.mouth.is_empty());
        card.run(60);
        assert_eq!((card.heard(), card.told()), (30, vec![]));
        assert!(card.mouth.is_empty());
        card.mouth.add(&loud(100), false);
        card.mouth.finish();
        card.mouth.chime(&[i16::MAX; 100]);
        card.run(200);
        assert!(card.got.contains(&i16::MAX), "it does not turn over");
        assert_eq!(card.mouth.hush(card.now), 100);
    }

    /// Many random walks: every sample is heard once and in order, whatever happens in between.
    #[test]
    fn nothing_is_lost_or_played_twice() {
        let mut seed = 1_u64;
        let mut dice = move |sides: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % sides
        };
        for _ in 0..200 {
            let mut card = Card::new();
            let mut said = 0;
            for _ in 0..12 {
                let more = if dice(5) == 0 { 0 } else { i16::try_from(dice(180)).unwrap() };
                card.mouth.add(&sound(said + 1..=said + more), dice(2) == 0);
                said += more;
                card.run(dice(20) * 10);
                match dice(6) {
                    0 => card.mouth.pause(),
                    1 | 2 => card.mouth.go_on(),
                    3 => card.silence(),
                    _ => card.now += dice(9) * MS,
                }
            }
            card.mouth.go_on();
            card.mouth.finish();
            card.run(3_000);
            let whole: Vec<i16> = card.out.iter().chain(&card.got).copied().filter(|sample| *sample != 0).collect();
            let ends = card.told().iter().filter(|(_, one)| *one == News::Ends).count();
            assert_eq!((ends, i16::try_from(card.mouth.hush(card.now)).unwrap()), (1, said));
            // A fade makes the first samples after each silence smaller. All others are there, once and in their order.
            let mut last = 0;
            for sample in whole {
                assert!(sample <= last + 1 + 5, "{sample} after {last}");
                last = last.max(sample);
            }
            assert_eq!(last, said);
        }
    }
}
