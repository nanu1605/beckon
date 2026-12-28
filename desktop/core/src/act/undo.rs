//! What was where, so that a move, a rename or a trip to the Recycle Bin can be taken back for 30 days (spec 10.7).

use rusqlite::{OptionalExtension, params};

use super::{pc::Moved, rules::WHOSE, when::FileTime};
use crate::settings::Settings;

const KEPT: FileTime = 30 * 24 * 3_600 * 10_000_000;

/// The log of one PC. It is kept in the database of the app.
pub struct UndoLog {
    settings: Settings,
    /// A few letters of this installation.
    here: String,
}

/// Whose list it is: that of the person who is signed in (`rules::belongs_to`). Nobody can undo what somebody else has done here.
fn whose(settings: &Settings) -> String {
    settings.get(WHOSE).unwrap_or_default()
}

impl UndoLog {
    pub fn new(settings: Settings) -> Self {
        let here = settings.installation().chars().filter(char::is_ascii_alphanumeric).take(6).collect();
        Self { settings, here }
    }

    /// How an entry is called in results and in the page "Activity": `u_12_a4Xb7c`. The page also shows what was done on the PC that the
    /// user had before, and what has the same number here is something else.
    fn name_of(&self, number: i64) -> String {
        format!("u_{number}_{}", self.here)
    }

    fn number_of(&self, id: &str) -> Option<i64> {
        let (number, here) = id.strip_prefix("u_")?.split_once('_')?;
        if here == self.here { number.parse().ok() } else { None }
    }

    /// Writes down what was moved in one go. Nothing if it could not be written: then nobody may say that it can be undone.
    pub fn add(&self, moved: &[Moved], now: FileTime) -> Option<String> {
        if moved.is_empty() {
            return None;
        }
        let (items, whose) = (serde_json::to_string(moved).ok()?, whose(&self.settings));
        let database = self.settings.database();
        let _ = database.execute("DELETE FROM undo WHERE at < ?1", [now - KEPT]);
        let new = "INSERT INTO undo (whose, at, items) VALUES (?1, ?2, ?3)";
        database.execute(new, params![whose, now, items]).ok()?;
        Some(self.name_of(database.last_insert_rowid()))
    }

    pub fn get(&self, id: &str, now: FileTime) -> Option<Vec<Moved>> {
        let whose = whose(&self.settings);
        let found: Option<String> = self
            .settings
            .database()
            .query_row(
                "SELECT items FROM undo WHERE number = ?1 AND at >= ?2 AND whose = ?3",
                params![self.number_of(id)?, now - KEPT, whose],
                |row| row.get(0),
            )
            .optional()
            .ok()?;
        serde_json::from_str(&found?).ok()
    }

    /// The last thing that can still be undone.
    pub fn last(&self, now: FileTime) -> Option<String> {
        let whose = whose(&self.settings);
        let last = "SELECT number FROM undo WHERE at >= ?1 AND whose = ?2 ORDER BY number DESC LIMIT 1";
        let number = self.settings.database().query_row(last, params![now - KEPT, whose], |row| row.get(0));
        let number = number.optional().ok().flatten();
        number.map(|number| self.name_of(number))
    }

    /// Those of these entries that can still be undone, for the page.
    pub fn open(&self, now: FileTime) -> Vec<String> {
        let whose = whose(&self.settings);
        let database = self.settings.database();
        let all = "SELECT number FROM undo WHERE at >= ?1 AND whose = ?2";
        let Ok(mut all) = database.prepare(all) else { return Vec::new() };
        let numbers = all.query_map(params![now - KEPT, whose], |row| row.get(0));
        numbers.map(|numbers| numbers.flatten().map(|number| self.name_of(number)).collect()).unwrap_or_default()
    }

    /// What is `left` could not go back yet. Nothing left means that it is undone.
    pub fn undone(&self, id: &str, left: &[Moved]) {
        let Some(number) = self.number_of(id) else { return };
        let database = self.settings.database();
        let _ = match serde_json::to_string(left) {
            Ok(items) if !left.is_empty() => {
                database.execute("UPDATE undo SET items = ?2 WHERE number = ?1", params![number, items])
            }
            _ => database.execute("DELETE FROM undo WHERE number = ?1", [number]),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::act::pc::Item;

    fn moved(from: &str, to: &str) -> Moved {
        let now =
            Item { path: to.to_owned(), folder: false, size: 1, changed: 2, created: 3, identity: None, cloud: false };
        Moved { from: from.to_owned(), now }
    }

    #[test]
    fn it_can_be_undone_for_thirty_days_and_once() {
        const DAY: FileTime = 24 * 3_600 * 10_000_000;
        let (log, now) = (UndoLog::new(Settings::in_memory()), 1_000 * DAY);
        assert_eq!(log.last(now), None);
        let first = log.add(&[moved(r"C:\a", r"C:\b")], now).unwrap();
        let second = log.add(&[moved(r"C:\c", r"C:\d"), moved(r"C:\e", r"C:\f")], now + DAY).unwrap();
        assert_eq!(log.add(&[], now), None);
        assert_eq!((log.last(now + DAY).as_ref(), log.open(now + DAY).len()), (Some(&second), 2));
        // One of the two is in use, so it can be tried again.
        log.undone(&second, &[moved(r"C:\e", r"C:\f")]);
        assert_eq!(log.get(&second, now + DAY).unwrap().len(), 1);
        log.undone(&second, &[]);
        assert_eq!((log.get(&second, now + DAY), log.last(now + DAY)), (None, Some(first.clone())));
        assert!(log.get(&first, now + 30 * DAY).is_some());
        assert!(log.get(&first, now + 31 * DAY).is_none() && log.open(now + 31 * DAY).is_empty());
        for wrong in ["", "u_", "u_x", "12", "u_99", "u_1", "u_1_other"] {
            assert_eq!(log.get(wrong, now), None, "{wrong}");
        }
        let elsewhere = UndoLog::new(Settings::in_memory());
        assert_ne!(elsewhere.add(&[moved(r"C:\a", r"C:\b")], now), Some(first), "another PC counts from one too");
    }
}
