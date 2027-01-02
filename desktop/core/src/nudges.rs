//! What the assistant offers by itself (spec 13.8): short, useful and rare. This decides what comes and when. Whoever knows the PC tells it
//! how things are, and shows what comes of it. It also picks the phrases of "Try saying" (16.1), because both begin with what the user has
//! never used.

use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::{
    act::when::{FileTime, Local},
    settings::Settings,
};

pub const KEY: &str = "hints";
const SECOND: FileTime = 10_000_000;
const MINUTE: FileTime = 60 * SECOND;
const DAY: FileTime = 24 * 60 * MINUTE;

/// Between two of them. A reminder that comes up can't wait so long.
const APART: FileTime = 45 * MINUTE;
/// From here on, a drive is nearly full, and a folder needs sorting.
const FULL: u8 = 90;
const MANY: usize = 200;
/// So long before its time a reminder is named, and only if it was set longer before than this.
const SOON: i64 = 10 * 60;
const LONG_BEFORE: i64 = 30 * 60;
/// So many days before its end, the trial is named. Once, and nothing is offered for sale (13.8).
const LAST_DAYS: i64 = 2;

/// The user can say of each that they never want to see it again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Trial,
    Reminder,
    Disk,
    Downloads,
    Tip,
}

impl Kind {
    /// So long it stays away after "Not now".
    fn rests(self) -> FileTime {
        match self {
            Self::Disk => 3 * DAY,
            Self::Downloads => 7 * DAY,
            Self::Trial | Self::Reminder | Self::Tip => DAY,
        }
    }
}

/// What a click on the main button does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Does {
    /// The same as if the user had typed it.
    Say(String),
    Open(At),
}

/// A page of the main window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum At {
    Memory,
    Routines,
    Reminders,
    Research,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Hint {
    pub id: u32,
    #[serde(skip)]
    pub kind: Kind,
    pub text: String,
    pub button: Option<String>,
    /// Something needs attention.
    pub warns: bool,
    /// The user may say that they never want to see this kind again.
    pub may_end: bool,
    #[serde(skip)]
    pub does: Option<Does>,
}

/// How things are now.
#[derive(Clone, Debug, Default)]
pub struct Facts {
    /// The drive of Windows, such as "C:", and how full it is.
    pub disk: Option<(String, u8)>,
    /// How many files lie in Downloads. Nothing if the assistant may not look there.
    pub downloads: Option<usize>,
    /// The next reminders: which one and when, in how many seconds, at which time of the clock, and what it is about.
    pub reminders: Vec<Soon>,
    /// In how many days the trial ends, and on which day of the week.
    pub trial: Option<(i64, String)>,
}

#[derive(Clone, Debug)]
pub struct Soon {
    pub key: String,
    pub in_seconds: i64,
    pub clock: String,
    pub text: String,
}

/// Something that somebody may not know yet. It counts for an action that they have never used.
struct Tip {
    action: &'static str,
    text: &'static str,
    button: Option<&'static str>,
    does: Option<TipDoes>,
}

enum TipDoes {
    Say(&'static str),
    Open(At),
}

const TIPS: [Tip; 10] = [
    Tip {
        action: "screen.explain",
        text: "I can look at your screen and explain what is on it.",
        button: Some("Try it"),
        does: Some(TipDoes::Say("What is on my screen?")),
    },
    Tip {
        action: "files.find",
        text: "I can find a file, even if you only remember roughly when you saved it.",
        button: Some("Show my latest files"),
        does: Some(TipDoes::Say("Show me the files that I have saved last.")),
    },
    Tip {
        action: "reminders",
        text: "Say “Remind me at five to call the bank”, and I do.",
        button: Some("Show reminders"),
        does: Some(TipDoes::Open(At::Reminders)),
    },
    Tip {
        action: "routines",
        text: "One phrase can start several things at once, such as your work day.",
        button: Some("Show routines"),
        does: Some(TipDoes::Open(At::Routines)),
    },
    Tip {
        action: "memory",
        text: "I can remember things for you, such as the size of your shoes.",
        button: Some("Show what I remember"),
        does: Some(TipDoes::Open(At::Memory)),
    },
    Tip {
        action: "web.research_report",
        text: "I can research a topic and write a report about it, with its sources.",
        button: Some("Show reports"),
        does: Some(TipDoes::Open(At::Research)),
    },
    Tip {
        action: "pc.slow",
        text: "When the PC feels slow, ask me why.",
        button: Some("Ask now"),
        does: Some(TipDoes::Say("What is slowing down my PC?")),
    },
    Tip {
        action: "type_text",
        text: "Say “Type what I say”, and I write for you in any app.",
        button: None,
        does: None,
    },
    Tip { action: "clipboard", text: "Copy a text and ask me to sum it up.", button: None, does: None },
    Tip {
        action: "undo_last",
        text: "If I have moved or deleted the wrong file, say “Undo that”.",
        button: None,
        does: None,
    },
];

/// Phrases to try, with the action behind each.
const PHRASES: [(&str, &str); 24] = [
    ("screen.explain", "What is on my screen?"),
    ("web.search_play", "Play some lo-fi on YouTube"),
    ("reminders", "Remind me in 20 minutes to stretch"),
    ("files.find", "Show me my latest downloads"),
    ("web.live_answer", "What is the weather like today?"),
    ("system.volume", "Set the volume to 30"),
    ("pc.status", "How is my PC doing?"),
    ("create.note", "Make a note: buy a new charger"),
    ("app.open", "Open the calculator"),
    ("pc.slow", "What is slowing down my PC?"),
    ("reminders", "Set a timer for ten minutes"),
    ("files.find", "Which are my largest files?"),
    ("system.screenshot", "Take a screenshot"),
    ("memory", "Remember that my car is due for service in March"),
    ("app.minimise", "Show the desktop"),
    ("start_task", "Sort my Downloads folder by type"),
    ("system.brightness", "Make the screen a little darker"),
    ("web.live_answer", "What is the gold price today?"),
    ("create.email_draft", "Draft an email that I am ill today"),
    ("memory", "What do you remember about me?"),
    ("web.open", "Open Gmail"),
    ("start_task", "Research the best laptops under 80,000 rupees and write a report"),
    ("system.media", "Pause the music"),
    ("system.bluetooth", "Turn Bluetooth off"),
];

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// The day of the last ones by the clock of the user, and how many came on it.
    day: String,
    shown: u8,
    last: FileTime,
    /// Kinds that never come again, and those that rest until a time.
    off: BTreeSet<Kind>,
    rest: HashMap<Kind, FileTime>,
    /// Tips that were shown.
    told: BTreeSet<String>,
    /// Actions that were used.
    used: BTreeSet<String>,
    /// Where the next phrases begin.
    phrase: usize,
}

pub struct Nudges {
    settings: Settings,
    kept: Kept,
    now: Option<Hint>,
    number: u32,
    /// Reminders that come in the next hour: in how many seconds, when they were first seen. One that was set just now needs no nudge.
    first_seen: HashMap<String, i64>,
}

impl Nudges {
    pub fn new(settings: Settings) -> Self {
        let mut nudges = Self { settings, kept: Kept::default(), now: None, number: 0, first_seen: HashMap::new() };
        nudges.open_again();
        nudges
    }

    /// Somebody else can have signed in, and what they know and do not want to hear again is their own (`rules::belongs_to`).
    pub fn open_again(&mut self) {
        self.kept = self.settings.get(KEY).and_then(|saved| serde_json::from_str(&saved).ok()).unwrap_or_default();
    }

    /// Looks whether there is something to say. `most` is how many the user wants in a day, and `offset` how far their clock is ahead of UTC.
    /// To be called about once a minute, also when nothing may come now: `may` says that.
    pub fn look(&mut self, facts: &Facts, most: u8, may: bool, now: FileTime, offset: i64) -> Option<Hint> {
        for one in &facts.reminders {
            self.first_seen.entry(one.key.clone()).or_insert(one.in_seconds);
        }
        self.first_seen.retain(|key, _| facts.reminders.iter().any(|one| one.key == *key));
        let day = Local::at(now, offset).written()[..10].to_owned();
        if self.kept.day != day {
            (self.kept.day, self.kept.shown) = (day, 0);
        }
        if !may || self.now.is_some() || self.kept.shown >= most {
            return None;
        }
        // A clock that was set back must not keep them away for years.
        let waits = (0..APART).contains(&(now - self.kept.last));
        let hint = self.pick(facts, waits, now)?;
        self.kept.shown += 1;
        self.kept.last = now;
        if hint.kind == Kind::Reminder {
            // It is not named twice, and the next one may be.
            self.first_seen.retain(|key, _| facts.reminders.iter().any(|one| one.key == *key && one.in_seconds > SOON));
            for one in facts.reminders.iter().filter(|one| one.in_seconds <= SOON) {
                self.first_seen.insert(one.key.clone(), 0);
            }
        }
        self.save();
        self.now = Some(hint.clone());
        Some(hint)
    }

    fn pick(&mut self, facts: &Facts, waits: bool, now: FileTime) -> Option<Hint> {
        let rests =
            |kind: Kind| self.kept.off.contains(&kind) || self.kept.rest.get(&kind).is_some_and(|until| now < *until);
        let soon = facts.reminders.iter().find(|one| {
            let early = self.first_seen.get(&one.key).is_some_and(|first| *first >= LONG_BEFORE);
            early && (60..=SOON).contains(&one.in_seconds)
        });
        if let Some(one) = soon.filter(|_| !rests(Kind::Reminder)) {
            let text = format!("Reminder at {}: {}", one.clock, one.text);
            return Some(self.hint(Kind::Reminder, text, None, false));
        }
        if waits {
            return None;
        }
        if let Some((days, day)) = facts.trial.as_ref().filter(|(days, _)| (0..=LAST_DAYS).contains(days))
            && !rests(Kind::Trial)
        {
            let when = if *days == 0 { "today".to_owned() } else { format!("on {day}") };
            self.kept.off.insert(Kind::Trial);
            let text = format!("Your free trial ends {when}. Nothing is charged by itself.");
            return Some(self.hint(Kind::Trial, text, None, false));
        }
        if let Some((name, percent)) = facts.disk.as_ref().filter(|(_, percent)| *percent >= FULL)
            && !rests(Kind::Disk)
        {
            let does = ("Yes, take a look", Does::Say("Which are my ten largest files?".to_owned()));
            let text = format!("Your {name} drive is {percent}% full. Shall I take a look?");
            return Some(self.hint(Kind::Disk, text, Some(does), true));
        }
        if let Some(many) = facts.downloads.filter(|many| *many > MANY)
            && !rests(Kind::Downloads)
        {
            let does = ("Yes, sort it", Does::Say("Sort my Downloads folder by type.".to_owned()));
            let text = format!("Your Downloads folder has {many} files. Want me to sort it?");
            return Some(self.hint(Kind::Downloads, text, Some(does), false));
        }
        if rests(Kind::Tip) {
            return None;
        }
        let Kept { used, told, .. } = &self.kept;
        let tip = TIPS.iter().find(|tip| !used.contains(tip.action) && !told.contains(tip.action))?;
        self.kept.told.insert(tip.action.to_owned());
        // One of these a day is enough.
        self.kept.rest.insert(Kind::Tip, now + Kind::Tip.rests());
        let does = tip.button.zip(tip.does.as_ref()).map(|(button, does)| {
            let does = match does {
                TipDoes::Say(words) => Does::Say((*words).to_owned()),
                TipDoes::Open(page) => Does::Open(*page),
            };
            (button, does)
        });
        Some(self.hint(Kind::Tip, tip.text.to_owned(), does, false))
    }

    fn hint(&mut self, kind: Kind, text: String, does: Option<(&str, Does)>, warns: bool) -> Hint {
        self.number += 1;
        let (button, does) = does.map_or((None, None), |(button, does)| (Some(button.to_owned()), Some(does)));
        // The notice about the trial comes only once anyway.
        Hint { id: self.number, kind, text, button, warns, may_end: kind != Kind::Trial, does }
    }

    /// The user has pressed the main button. Returns what it does.
    pub fn yes(&mut self, id: u32, now: FileTime) -> Option<Does> {
        let hint = self.now.take_if(|hint| hint.id == id)?;
        self.rest(hint.kind, now);
        hint.does
    }

    /// "Not now", or it was there for long enough and nobody wanted it.
    pub fn later(&mut self, id: u32, now: FileTime) {
        if let Some(hint) = self.now.take_if(|hint| hint.id == id) {
            self.rest(hint.kind, now);
        }
    }

    fn rest(&mut self, kind: Kind, now: FileTime) {
        // The next reminder is another one.
        if kind != Kind::Reminder {
            self.kept.rest.insert(kind, now + kind.rests());
            self.save();
        }
    }

    /// "Don't show this again".
    pub fn never(&mut self, id: u32) {
        if let Some(hint) = self.now.take_if(|hint| hint.id == id) {
            self.kept.off.insert(hint.kind);
            self.save();
        }
    }

    /// Something else is going on now, and it goes without a word of the user.
    pub fn gone(&mut self) {
        self.now = None;
    }

    /// How many kinds the user never wants to see again. The notice about the trial is none that they have switched off.
    pub fn switched_off(&self) -> usize {
        self.kept.off.iter().filter(|kind| **kind != Kind::Trial).count()
    }

    pub fn all_again(&mut self) {
        self.kept.off.retain(|kind| *kind == Kind::Trial);
        self.kept.rest.clear();
        self.save();
    }

    /// The assistant has done this for the user.
    pub fn used(&mut self, action: &str) {
        if self.kept.used.insert(action.to_owned()) {
            self.save();
        }
    }

    /// Three phrases to try. They begin with what was never used, and are others the next time.
    pub fn phrases(&mut self) -> Vec<&'static str> {
        let begin = self.kept.phrase % PHRASES.len();
        let turned = PHRASES.iter().cycle().skip(begin).take(PHRASES.len()).enumerate();
        let (new, known): (Vec<_>, Vec<_>) = turned.partition(|(_, (action, _))| !self.kept.used.contains(*action));
        let mut seen = BTreeSet::new();
        let picked: Vec<_> =
            new.into_iter().chain(known).filter(|(_, (action, _))| seen.insert(*action)).take(3).collect();
        let next = picked.iter().map(|(at, _)| at + 1).max().unwrap_or(0);
        self.kept.phrase = (begin + next) % PHRASES.len();
        self.save();
        picked.into_iter().map(|(_, (_, phrase))| *phrase).collect()
    }

    /// Nobody is signed in any more. What they do not want to hear again stays, because they can come back.
    pub fn forget(&mut self) {
        self.now = None;
        self.first_seen.clear();
    }

    fn save(&self) {
        if let Ok(text) = serde_json::to_string(&self.kept) {
            self.settings.set(KEY, &text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::act::when::from_unix;

    /// 28 December 2026, 10:00 in India
    const MORNING: i64 = 1_798_432_200;
    const INDIA: i64 = 19_800;

    fn at(minutes: i64) -> FileTime {
        from_unix(MORNING + minutes * 60)
    }

    fn full() -> Facts {
        Facts { disk: Some(("C:".to_owned(), 91)), downloads: Some(340), ..Facts::default() }
    }

    fn look(nudges: &mut Nudges, facts: &Facts, minutes: i64) -> Option<Hint> {
        nudges.look(facts, 3, true, at(minutes), INDIA)
    }

    #[test]
    fn they_are_rare_and_the_most_useful_comes_first() {
        let mut nudges = Nudges::new(Settings::in_memory());
        let first = look(&mut nudges, &full(), 0).unwrap();
        assert_eq!(first.text, "Your C: drive is 91% full. Shall I take a look?");
        assert_eq!((first.button.as_deref(), first.warns, first.may_end), (Some("Yes, take a look"), true, true));
        assert_eq!(look(&mut nudges, &full(), 60), None, "one is still there");
        assert_eq!(nudges.yes(first.id, at(1)), Some(Does::Say("Which are my ten largest files?".to_owned())));
        assert_eq!(nudges.yes(first.id, at(1)), None, "only once");
        assert_eq!(look(&mut nudges, &full(), 40), None, "too soon after the last one");
        let second = look(&mut nudges, &full(), 50).unwrap();
        assert!(second.text.contains("340 files"), "{}", second.text);
        nudges.later(second.id, at(51));
        let third = look(&mut nudges, &full(), 100).unwrap();
        assert_eq!(third.kind, Kind::Tip);
        nudges.later(third.id, at(101));
        assert_eq!(look(&mut nudges, &full(), 300), None, "three in a day are enough");
        // 15 hours later it is another day, and only the tip is new: the others rest for some days.
        let next = look(&mut nudges, &full(), 24 * 60 + 102).unwrap();
        assert!(next.kind == Kind::Tip && next.text != third.text);
    }

    #[test]
    fn nothing_comes_when_it_does_not_suit_and_it_is_not_lost() {
        let mut nudges = Nudges::new(Settings::in_memory());
        assert_eq!(nudges.look(&full(), 3, false, at(0), INDIA), None);
        assert_eq!(nudges.look(&full(), 0, true, at(0), INDIA), None);
        assert!(look(&mut nudges, &full(), 1).is_some());
        // The clock was set back by a year.
        nudges.gone();
        assert!(look(&mut nudges, &full(), -365 * 24 * 60).is_some());
    }

    #[test]
    fn what_the_user_never_wants_to_see_again_stays_away_until_they_want_all_of_them_back() {
        let settings = Settings::in_memory();
        let mut nudges = Nudges::new(settings.clone());
        let disk = look(&mut nudges, &full(), 0).unwrap();
        nudges.never(disk.id);
        drop(nudges);
        let mut nudges = Nudges::new(settings);
        assert_eq!(nudges.switched_off(), 1);
        for day in 1..30 {
            let hint = look(&mut nudges, &full(), day * 24 * 60);
            assert!(hint.as_ref().is_none_or(|hint| hint.kind != Kind::Disk));
            nudges.gone();
        }
        nudges.all_again();
        assert_eq!(look(&mut nudges, &full(), 40 * 24 * 60).unwrap().kind, Kind::Disk);
    }

    #[test]
    fn a_reminder_is_named_shortly_before_its_time_unless_it_was_only_just_set() {
        let mut nudges = Nudges::new(Settings::in_memory());
        let soon = |key: &str, minutes: i64| Soon {
            key: key.to_owned(),
            in_seconds: minutes * 60,
            clock: "4:00 PM".to_owned(),
            text: "call the bank".to_owned(),
        };
        let facts = |all: &[Soon]| Facts { reminders: all.to_vec(), ..full() };
        let disk = look(&mut nudges, &facts(&[soon("bank", 40)]), 0).unwrap();
        nudges.later(disk.id, at(1));
        assert_eq!(look(&mut nudges, &facts(&[soon("bank", 20), soon("tea", 8)]), 20), None, "tea was set just now");
        let bank = look(&mut nudges, &facts(&[soon("bank", 9)]), 31).unwrap();
        assert_eq!((bank.text.as_str(), bank.button), ("Reminder at 4:00 PM: call the bank", None));
        nudges.gone();
        assert_eq!(look(&mut nudges, &facts(&[soon("bank", 8)]), 32), None, "once is enough");
    }

    #[test]
    fn the_end_of_the_trial_is_named_once() {
        let settings = Settings::in_memory();
        let mut nudges = Nudges::new(settings.clone());
        let facts = |days: i64| Facts { trial: Some((days, "Friday".to_owned())), ..Facts::default() };
        assert_eq!(look(&mut nudges, &facts(3), 0).unwrap().kind, Kind::Tip);
        nudges.gone();
        let hint = look(&mut nudges, &facts(2), 24 * 60).unwrap();
        assert_eq!(hint.text, "Your free trial ends on Friday. Nothing is charged by itself.");
        assert!(!hint.may_end);
        nudges.gone();
        assert_ne!(look(&mut Nudges::new(settings), &facts(1), 48 * 60).unwrap().kind, Kind::Trial);
    }

    #[test]
    fn tips_and_phrases_are_about_what_was_never_used() {
        let mut nudges = Nudges::new(Settings::in_memory());
        nudges.used("screen.explain");
        let tip = look(&mut nudges, &Facts::default(), 0).unwrap();
        assert!(tip.text.contains("find a file"), "{}", tip.text);
        let first = nudges.phrases();
        assert_eq!(
            first,
            ["Play some lo-fi on YouTube", "Remind me in 20 minutes to stretch", "Show me my latest downloads"]
        );
        assert!(nudges.phrases().iter().all(|phrase| !first.contains(phrase)));
        for (action, _) in PHRASES {
            nudges.used(action);
        }
        let mut all = BTreeSet::new();
        for _ in 0..PHRASES.len() {
            let three = nudges.phrases();
            assert_eq!(three.len(), 3);
            all.extend(three);
        }
        assert_eq!(all.len(), PHRASES.len(), "each of them has its turn");
        // When every tip was shown, there is none any more.
        for day in 1..30 {
            nudges.gone();
            look(&mut nudges, &Facts::default(), day * 24 * 60);
        }
        nudges.gone();
        assert_eq!(look(&mut nudges, &Facts::default(), 40 * 24 * 60), None);
    }

    #[test]
    fn each_tip_and_phrase_belongs_to_an_action() {
        let known = beckon_protocol::actions::ACTION_IDS;
        for action in TIPS.iter().map(|tip| tip.action).chain(PHRASES.iter().map(|(action, _)| *action)) {
            assert!(known.contains(&action), "{action}");
        }
    }
}
