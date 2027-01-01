//! Finds in the sound of the microphone where somebody begins to speak and where they stop (spec 8.3). The model that judges
//! the sound is elsewhere, in `silero`. Here is only what follows from its judgement.

use std::time::Duration;

use crate::echo::Whose;

/// Sound goes through the app in pieces of this length (8.2).
pub const PIECE: Duration = Duration::from_millis(20);
/// Samples in one of them, at 16 kHz.
pub const SAMPLES: usize = 320;

/// From this probability on, somebody speaks.
pub const VOICE: f32 = 0.5;
/// Below this, nobody speaks. In between, it stays as it was, so that a soft end of a word does not count as silence.
const SILENCE: f32 = 0.35;
/// So many judgements in a row have to hold a voice. Each stands for 32 ms, and no click is as long as three of them. In 118
/// recorded sentences, no beginning was missed this way, and only one came too early.
const BEGIN: usize = 3;
/// While the assistant speaks, it has to be quicker, but the assistant's own voice can leave a trace in the microphone. So
/// already a hint of a voice counts for something, and two judgements in a row are enough if it is clearly the user's. A single hint is
/// none: with every one, the assistant gets quieter for a moment, and the user hears that.
const HINT: f32 = 0.4;
const HINTS: usize = 2;
const CLEAR: f32 = 0.8;
const BEGIN_OVER_THE_ASSISTANT: usize = 2;

/// How many pieces a time takes.
pub fn pieces(time: Duration) -> usize {
    usize::try_from(time.as_millis() / PIECE.as_millis()).unwrap_or(usize::MAX)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// Somebody may be talking over the assistant.
    Hint,
    Begun,
    Ended,
}

pub struct SpeechFinder {
    /// So many quiet pieces end what somebody says.
    ends_after: usize,
    speaking: bool,
    /// Judgements in a row with a voice, with one that is surely the user's, and with a hint of one.
    in_a_row: usize,
    surely: usize,
    hints: usize,
    quiet: usize,
    /// Pieces with a voice since the last beginning.
    voiced: usize,
}

impl SpeechFinder {
    pub fn new(silence: Duration) -> Self {
        Self {
            ends_after: pieces(silence).max(1),
            speaking: false,
            in_a_row: 0,
            surely: 0,
            hints: 0,
            quiet: 0,
            voiced: 0,
        }
    }

    /// Takes the next piece: how probable a voice is in it by the last judgement, whether that judgement is a new one,
    /// whether something is played meanwhile, and whose voice it can be.
    pub fn hear(&mut self, voice: f32, new: bool, over_the_assistant: bool, whose: Whose) -> Option<Found> {
        if self.speaking {
            if voice >= VOICE {
                self.voiced += 1;
            }
            self.quiet = if voice < SILENCE { self.quiet + 1 } else { 0 };
            if self.quiet < self.ends_after {
                return None;
            }
            (self.speaking, self.in_a_row, self.surely, self.hints) = (false, 0, 0, 0);
            return Some(Found::Ended);
        }
        if !new {
            return None;
        }
        let sure = if over_the_assistant { CLEAR } else { VOICE };
        // The assistant must neither stop itself nor get quieter because of itself.
        let user = whose == Whose::TheUsers;
        self.in_a_row = if voice >= sure && whose != Whose::Its { self.in_a_row + 1 } else { 0 };
        self.surely = if voice >= sure && user { self.surely + 1 } else { 0 };
        self.hints = if over_the_assistant && voice >= HINT && user { self.hints + 1 } else { 0 };
        if self.in_a_row < BEGIN && !(over_the_assistant && self.surely >= BEGIN_OVER_THE_ASSISTANT) {
            return (self.hints >= HINTS).then_some(Found::Hint);
        }
        (self.speaking, self.quiet, self.voiced) = (true, 0, self.in_a_row);
        Some(Found::Begun)
    }

    pub fn speaking(&self) -> bool {
        self.speaking
    }

    /// Nobody has spoken in the last pieces, as far as this can tell. How long that is.
    pub fn silence(&self) -> Duration {
        PIECE * u32::try_from(self.quiet).unwrap_or(u32::MAX)
    }

    /// How much voice there was since the last beginning. A cough or a door has little.
    pub fn voiced(&self) -> Duration {
        PIECE * u32::try_from(self.voiced).unwrap_or(u32::MAX)
    }

    /// Begins anew, for example when the microphone has been opened again.
    pub fn forget(&mut self) {
        *self = Self {
            ends_after: self.ends_after,
            speaking: false,
            in_a_row: 0,
            surely: 0,
            hints: 0,
            quiet: 0,
            voiced: 0,
        };
    }

    /// Whether a piece with this judgement is quiet, for the server (8.3).
    pub fn is_quiet(voice: f32) -> bool {
        voice < SILENCE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Feeds pieces and says after how many milliseconds something was found.
    fn run(finder: &mut SpeechFinder, over: bool, sound: &[(f32, u32)]) -> Vec<(u32, Found)> {
        let mut at = 0;
        let mut found = Vec::new();
        for (voice, ms) in sound {
            for _ in 0..ms / 20 {
                at += 20;
                found.extend(finder.hear(*voice, true, over, Whose::TheUsers).map(|what| (at, what)));
            }
        }
        found
    }

    #[test]
    fn a_sentence_begins_quickly_and_ends_after_the_silence() {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        assert_eq!(
            run(&mut finder, false, &[(0.05, 200), (0.95, 800), (0.1, 700)]),
            [(260, Found::Begun), (1_600, Found::Ended)]
        );
        assert_eq!(finder.voiced(), Duration::from_millis(800));
        // And the next one, with a pause in the middle that is too short to end it.
        assert_eq!(
            run(&mut finder, false, &[(0.9, 400), (0.1, 500), (0.9, 300), (0.1, 600)]),
            [(60, Found::Begun), (1_800, Found::Ended)]
        );
    }

    #[test]
    fn a_click_is_no_voice_and_a_soft_ending_is_no_silence() {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        assert_eq!(run(&mut finder, false, &[(0.9, 40), (0.1, 200), (0.9, 20), (0.1, 1_000)]), []);
        assert_eq!(run(&mut finder, false, &[(0.9, 200), (0.4, 1_000), (0.1, 580)]), [(60, Found::Begun)]);
        assert_eq!(run(&mut finder, false, &[(0.1, 20)]), [(20, Found::Ended)]);
    }

    #[test]
    fn over_the_assistant_a_hint_counts_and_only_a_clear_voice_is_enough() {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        // What the assistant's voice can leave behind.
        assert_eq!(run(&mut finder, true, &[(0.3, 2_000)]), []);
        assert_eq!(run(&mut finder, true, &[(0.6, 40), (0.9, 20), (0.2, 200)]), [40, 60].map(|at| (at, Found::Hint)));
        assert!(!finder.speaking());
        assert_eq!(run(&mut finder, true, &[(0.9, 300)]), [(40, Found::Begun)]);
        finder.forget();
        // A single one is none, and so is everything that can be its own voice.
        assert_eq!(run(&mut finder, true, &[(0.6, 20), (0.2, 100), (0.9, 20), (0.2, 100)]), []);
        assert!((0..50).all(|_| finder.hear(0.95, true, true, Whose::Its).is_none()) && !finder.speaking());
        // If it is not clear, it takes one more.
        let found: Vec<_> = (0..3).map(|_| finder.hear(0.95, true, true, Whose::Unclear)).collect();
        assert_eq!(found, [None, None, Some(Found::Begun)]);
    }

    #[test]
    fn a_judgement_that_is_repeated_counts_once() {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        // A judgement comes every 32 ms, and a piece every 20.
        let mut found = Vec::new();
        for piece in 1..=10 {
            let new = piece * 20 / 32 > (piece - 1) * 20 / 32;
            found.extend(finder.hear(0.9, new, false, Whose::TheUsers).map(|_| piece * 20));
        }
        assert_eq!(found, [100], "the third one comes after 96 ms");
    }

    #[test]
    fn it_can_begin_anew() {
        let mut finder = SpeechFinder::new(Duration::from_millis(600));
        run(&mut finder, false, &[(0.9, 200)]);
        assert!(finder.speaking());
        finder.forget();
        assert!(!finder.speaking() && finder.voiced().is_zero());
        assert_eq!(run(&mut finder, false, &[(0.1, 2_000)]), []);
    }
}
