//! Reminders and timers on this PC (action 30). The server knows them all, and tells what comes in the next days. From then on, the PC
//! shows them by itself, also without a connection and after a restart.

use std::time::Duration;

use beckon_protocol::protocol::{ReminderKind, UpcomingReminder};
use serde::{Deserialize, Serialize};

use super::when::{FileTime, Local, to_unix};
use crate::{link::written, nudges::Soon, settings::Settings};

pub(super) const KEY: &str = "reminders";
const SECOND: FileTime = 10_000_000;
/// Older ones are no news any more.
const MISSED: FileTime = 24 * 3_600 * SECOND;
/// Up to here, it came on time.
const ON_TIME: FileTime = 120 * SECOND;
/// The server may tell of one again before it knows that it was shown.
const MOST_SHOWN: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Waiting {
    id: String,
    timer: bool,
    text: String,
    /// As the server has written it, to tell one time of a repeated reminder from the next.
    due_at: String,
    /// By the clock of this PC, which may be wrong. What counts is how far it is from now.
    at: FileTime,
}

/// What is to be shown now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Due {
    pub id: String,
    pub due_at: String,
    pub title: String,
    pub text: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    waiting: Vec<Waiting>,
    /// Those that were shown: the id, the time as the server has written it, and by the clock of this PC.
    shown: Vec<(String, String, FileTime)>,
    /// The last ones of these, because the user may put one off.
    #[serde(default)]
    last: Vec<Waiting>,
}

/// Whether this one was shown. If it was put off without a connection, the server and this PC write down the same time by two clocks.
fn is_it(one: &Waiting, id: &str, due_at: &str, at: FileTime) -> bool {
    one.id == id && (one.due_at == due_at || (one.at - at).abs() < 10 * SECOND)
}

pub struct Reminders {
    settings: Settings,
    kept: Kept,
}

impl Reminders {
    pub fn new(settings: Settings) -> Self {
        let kept = settings.get(KEY).and_then(|saved| serde_json::from_str(&saved).ok()).unwrap_or_default();
        Self { settings, kept }
    }

    /// The server has told what comes. Whatever is not in it was cancelled, or is done.
    pub fn hear(&mut self, all: &[UpcomingReminder], now: FileTime) {
        let waiting = all.iter().map(|one| Waiting {
            id: one.reminder_id.clone(),
            timer: one.kind == ReminderKind::Timer,
            text: one.text.clone(),
            due_at: one.due_at.clone(),
            at: now + one.in_seconds.saturating_mul(SECOND),
        });
        self.kept.waiting =
            waiting.filter(|one| !self.kept.shown.iter().any(|(id, due_at, at)| is_it(one, id, due_at, *at))).collect();
        self.save();
    }

    /// The user wants to hear of it again later. The server is told as well, and what it says next counts.
    pub fn snooze(&mut self, id: &str, minutes: i64, now: FileTime) {
        let at = now + minutes * 60 * SECOND;
        // The one that has just come, and not the next time of one that comes every day.
        let shown = self.kept.last.iter().rev().find(|one| one.id == id);
        if let Some(shown) = shown.or_else(|| self.kept.waiting.iter().find(|one| one.id == id)) {
            // It is another time of the same reminder, or it would count as shown.
            let since_1970 = Duration::from_secs(to_unix(at).try_into().unwrap_or_default());
            let again = Waiting { at, due_at: written(since_1970), ..shown.clone() };
            self.kept.waiting.push(again);
        }
        self.save();
    }

    /// The clock of the PC was set to another time, for example because it was wrong. What comes in ten minutes still comes in ten minutes.
    pub fn moved(&mut self, by: FileTime) {
        for one in self.kept.waiting.iter_mut().chain(&mut self.kept.last) {
            one.at += by;
        }
        for (_, _, at) in &mut self.kept.shown {
            *at += by;
        }
        self.save();
    }

    /// The user has signed out. Nothing of them stays.
    pub fn forget(&mut self) {
        self.kept = Kept::default();
        self.settings.remove(KEY);
    }

    /// The reminders of the next hours, for a nudge before the first of them (13.8). A timer needs none. `offset` is as in [`Self::due`].
    pub fn soon(&self, now: FileTime, offset: i64) -> Vec<Soon> {
        const HOURS: FileTime = 3 * 3_600 * SECOND;
        let coming = self.kept.waiting.iter().filter(|one| !one.timer && (now..now + HOURS).contains(&one.at));
        coming
            .map(|one| Soon {
                key: format!("{} {}", one.id, one.due_at),
                in_seconds: (one.at - now) / SECOND,
                clock: Local::at(one.at, offset).clock(),
                text: one.text.clone(),
            })
            .collect()
    }

    /// When the next one is due.
    pub fn next(&self) -> Option<FileTime> {
        self.kept.waiting.iter().map(|one| one.at).min()
    }

    /// Everything that is due, once. `offset` is how far the user's clock is ahead of UTC.
    pub fn due(&mut self, now: FileTime, offset: i64) -> Vec<Due> {
        let (due, waiting): (Vec<Waiting>, Vec<Waiting>) =
            std::mem::take(&mut self.kept.waiting).into_iter().partition(|one| one.at <= now);
        self.kept.waiting = waiting;
        if due.is_empty() {
            return Vec::new();
        }
        self.kept.shown.extend(due.iter().map(|one| (one.id.clone(), one.due_at.clone(), one.at)));
        let too_many = self.kept.shown.len().saturating_sub(MOST_SHOWN);
        self.kept.shown.drain(..too_many);
        self.kept.last.retain(|one| !due.iter().any(|new| new.id == one.id));
        self.kept.last.extend(due.iter().cloned());
        let too_many = self.kept.last.len().saturating_sub(MOST_SHOWN);
        self.kept.last.drain(..too_many);
        self.save();
        let mut due: Vec<Waiting> = due.into_iter().filter(|one| now - one.at < MISSED).collect();
        due.sort_by_key(|one| one.at);
        due.into_iter()
            .map(|one| {
                let late = (now - one.at > ON_TIME).then(|| {
                    let clock = Local::at(one.at, offset);
                    if clock.date == Local::at(now, offset).date {
                        format!(" (at {})", clock.clock())
                    } else {
                        format!(" (yesterday at {})", clock.clock())
                    }
                });
                let title = match (one.timer, late) {
                    (true, None) => "Time's up".to_owned(),
                    (false, None) => "Reminder".to_owned(),
                    (true, Some(when)) => format!("Missed timer{when}"),
                    (false, Some(when)) => format!("Missed reminder{when}"),
                };
                let text = if one.text.is_empty() { "Your timer has ended.".to_owned() } else { one.text };
                Due { id: one.id, due_at: one.due_at, title, text }
            })
            .collect()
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

    /// 28 December 2026, 15:30 in India
    const NOW: i64 = 1_798_452_000;
    const INDIA: i64 = 19_800;

    fn one(id: &str, kind: ReminderKind, text: &str, in_seconds: i64) -> UpcomingReminder {
        UpcomingReminder {
            reminder_id: id.to_owned(),
            kind,
            text: text.to_owned(),
            due_at: format!("due {in_seconds}"),
            in_seconds,
        }
    }

    fn at(seconds: i64) -> FileTime {
        from_unix(NOW + seconds)
    }

    #[test]
    fn the_ones_of_the_next_hours_are_known_and_no_timer() {
        let mut all = Reminders::new(Settings::in_memory());
        let told = [
            one("tea", ReminderKind::Timer, "", 300),
            one("bank", ReminderKind::Reminder, "Call the bank", 1_800),
            one("rent", ReminderKind::Reminder, "Pay the rent", 86_400),
        ];
        all.hear(&told, at(0));
        let soon = all.soon(at(60), INDIA);
        assert_eq!((soon.len(), soon[0].in_seconds, soon[0].text.as_str()), (1, 1_740, "Call the bank"));
        assert_eq!(soon[0].clock, "4:00 PM");
    }

    #[test]
    fn they_come_on_time_and_once() {
        let mut all = Reminders::new(Settings::in_memory());
        let told = [one("tea", ReminderKind::Timer, "", 300), one("bank", ReminderKind::Reminder, "Call the bank", 60)];
        all.hear(&told, at(0));
        assert_eq!(all.next(), Some(at(60)));
        assert!(all.due(at(59), INDIA).is_empty());
        let due = all.due(at(61), INDIA);
        assert_eq!((due.len(), due[0].title.as_str(), due[0].text.as_str()), (1, "Reminder", "Call the bank"));
        // The server has not heard of it yet, and tells it once more.
        all.hear(
            &[one("tea", ReminderKind::Timer, "", 300), one("bank", ReminderKind::Reminder, "Call the bank", 60)],
            at(0),
        );
        let due = all.due(at(301), INDIA);
        assert_eq!((due.len(), due[0].title.as_str(), due[0].text.as_str()), (1, "Time's up", "Your timer has ended."));
        assert_eq!(all.next(), None);
        // The next day it is due again.
        let next = UpcomingReminder {
            due_at: "tomorrow".to_owned(),
            ..one("bank", ReminderKind::Reminder, "Call the bank", 10)
        };
        all.hear(&[next], at(400));
        assert_eq!(all.due(at(410), INDIA).len(), 1);
    }

    #[test]
    fn they_survive_a_restart_and_a_missed_one_says_when_it_was() {
        let settings = Settings::in_memory();
        Reminders::new(settings.clone()).hear(
            &[
                one("old", ReminderKind::Reminder, "x", -90_000),
                one("night", ReminderKind::Reminder, "Lock the shop", -64_800),
                one("noon", ReminderKind::Timer, "Rice", -7_200),
                one("later", ReminderKind::Reminder, "y", 60),
            ],
            at(0),
        );
        let mut after = Reminders::new(settings.clone());
        let titles: Vec<String> = after.due(at(1), INDIA).into_iter().map(|due| due.title).collect();
        assert_eq!(
            titles,
            ["Missed reminder (yesterday at 9:30 PM)", "Missed timer (at 1:30 PM)"],
            "the oldest one is no news any more"
        );
        assert_eq!(after.next(), Some(at(60)));
        after.forget();
        assert_eq!(Reminders::new(settings).next(), None);
    }

    #[test]
    fn one_that_was_put_off_comes_again_also_without_a_connection() {
        let settings = Settings::in_memory();
        let mut all = Reminders::new(settings.clone());
        all.hear(&[one("bank", ReminderKind::Reminder, "Call the bank", 5)], at(0));
        assert_eq!(all.due(at(5), INDIA).len(), 1);
        all.snooze("bank", 10, at(20));
        all.snooze("unknown", 10, at(20));
        let mut after = Reminders::new(settings);
        assert_eq!(after.next(), Some(at(620)));
        assert_eq!(after.due(at(620), INDIA)[0].text, "Call the bank");
        // The server has moved it as well.
        after.snooze("bank", 10, at(700));
        after.hear(
            &[UpcomingReminder {
                due_at: "later".to_owned(),
                ..one("bank", ReminderKind::Reminder, "Call the bank", 600)
            }],
            at(702),
        );
        assert_eq!((after.next(), after.due(at(1_400), INDIA).len(), after.next()), (Some(at(1_302)), 1, None));
    }

    #[test]
    fn one_for_every_day_comes_every_day_and_is_put_off_alone() {
        let mut all = Reminders::new(Settings::in_memory());
        let day = |number: i64| UpcomingReminder {
            due_at: format!("day {number}"),
            ..one("tablets", ReminderKind::Reminder, "Tablets", number * 86_400 + 60)
        };
        all.hear(&[day(0), day(1), day(2)], at(0));
        assert_eq!(all.due(at(60), INDIA).len(), 1);
        all.snooze("tablets", 10, at(70));
        let comes: Vec<usize> =
            [669, 670, 86_460, 2 * 86_400 + 60].map(|second| all.due(at(second), INDIA).len()).to_vec();
        assert_eq!(comes, [0, 1, 1, 1], "today again, and tomorrow at its time");
        assert_eq!(all.next(), None);
    }

    #[test]
    fn one_that_was_put_off_and_shown_without_a_connection_is_not_shown_once_more() {
        let mut all = Reminders::new(Settings::in_memory());
        all.hear(&[one("bank", ReminderKind::Reminder, "Call the bank", 5)], at(0));
        all.due(at(5), INDIA);
        all.snooze("bank", 10, at(20));
        assert_eq!(all.due(at(620), INDIA).len(), 1);
        // The connection is back, and the server has read only that it was put off. It writes the time in its own way.
        let late = UpcomingReminder {
            due_at: "2026-12-28T10:10:20.123Z".to_owned(),
            ..one("bank", ReminderKind::Reminder, "Call the bank", -1_140)
        };
        all.hear(std::slice::from_ref(&late), at(1_761));
        assert_eq!(all.next(), None);
        // Another time of it is another one.
        all.hear(&[UpcomingReminder { in_seconds: 600, ..late }], at(1_761));
        assert_eq!(all.next(), Some(at(2_361)));
    }

    #[test]
    fn a_clock_that_is_set_changes_nothing_about_when_it_comes() {
        let mut all = Reminders::new(Settings::in_memory());
        all.hear(
            &[one("timer", ReminderKind::Timer, "", 600), one("later", ReminderKind::Reminder, "x", 7_200)],
            at(0),
        );
        // Windows sets the clock five and a half hours forward, after a minute.
        let jump = 19_800 * SECOND;
        all.moved(jump);
        assert!(all.due(at(60) + jump, INDIA).is_empty());
        assert_eq!(all.due(at(600) + jump, INDIA)[0].title, "Time's up");
        // And back.
        all.moved(-jump);
        assert_eq!(all.next(), Some(at(7_200)));
    }

    #[test]
    fn what_was_cancelled_never_comes() {
        let mut all = Reminders::new(Settings::in_memory());
        all.hear(&[one("a", ReminderKind::Reminder, "x", 5)], at(0));
        all.hear(&[], at(1));
        assert_eq!((all.next(), all.due(at(9), INDIA).len()), (None, 0));
    }
}
