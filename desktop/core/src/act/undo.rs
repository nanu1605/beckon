//! What was where, so that a move, a rename or a trip to the Recycle Bin can be taken back for 30 days (spec 10.7).

use rusqlite::{OptionalExtension, params};

use super::{
    paths::{holds, same},
    pc::Moved,
    rules::WHOSE,
    when::FileTime,
};
use crate::settings::Settings;

const KEPT: FileTime = 30 * 24 * 3_600 * 10_000_000;

/// The log of one PC. It is kept in the database of the app.
pub struct UndoLog {
    settings: Settings,
    /// A few letters of this installation.
    here: String,
}

impl UndoLog {
    pub fn new(settings: Settings) -> Self {
        let here = settings.installation().chars().filter(char::is_ascii_alphanumeric).take(6).collect();
        Self { settings, here }
    }

    /// Whose list it is: that of the person who is signed in (`rules::belongs_to`). Nobody can undo what somebody else has done here.
    pub fn whose(&self) -> String {
        self.settings.get(WHOSE).unwrap_or_default()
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

    /// Writes down what was moved in one go, and by whom. Nothing if it could not be written: then nobody may say that it can be undone.
    pub fn add(&self, whose: &str, moved: &[Moved], now: FileTime) -> Option<String> {
        if moved.is_empty() {
            return None;
        }
        let items = serde_json::to_string(moved).ok()?;
        let database = self.settings.database();
        let _ = database.execute("DELETE FROM undo WHERE at < ?1", [now - KEPT]);
        let new = "INSERT INTO undo (whose, at, items) VALUES (?1, ?2, ?3)";
        database.execute(new, params![whose, now, items]).ok()?;
        Some(self.name_of(database.last_insert_rowid()))
    }

    /// What was moved, and when.
    pub fn get(&self, id: &str, now: FileTime) -> Option<(FileTime, Vec<Moved>)> {
        let whose = self.whose();
        let found: Option<(FileTime, String)> = self
            .settings
            .database()
            .query_row(
                "SELECT at, items FROM undo WHERE number = ?1 AND at >= ?2 AND whose = ?3",
                params![self.number_of(id)?, now - KEPT, whose],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()?;
        let (at, items) = found?;
        Some((at, serde_json::from_str(&items).ok()?))
    }

    /// Something lies elsewhere now, with everything in it. What was done with it before can still be undone, from where it is.
    pub fn follow(&self, whose: &str, old: &str, new: &str) {
        let database = self.settings.database();
        let all: Vec<(i64, String)> = {
            let Ok(mut all) = database.prepare("SELECT number, items FROM undo WHERE whose = ?1") else { return };
            let rows = all.query_map(params![whose], |row| Ok((row.get(0)?, row.get(1)?)));
            rows.map(|rows| rows.flatten().collect()).unwrap_or_default()
        };
        let start = old.trim_end_matches('\\').len();
        let moved = |path: &mut String| {
            let is_in = holds(old, path);
            if is_in {
                *path = format!("{}{}", new.trim_end_matches('\\'), path.get(start..).unwrap_or_default());
            }
            is_in
        };
        for (number, items) in all {
            let Ok(mut items) = serde_json::from_str::<Vec<Moved>>(&items) else { continue };
            // The folder that something came from can have another name by now, too. But what lay exactly at its old place is something else,
            // for example the same invoice once more: that place stays the one to go back to.
            let is_other = items.iter_mut().fold(false, |other, one| {
                moved(&mut one.now.path) | (!same(old, &one.from) && moved(&mut one.from)) | other
            });
            if let Some(items) = is_other.then(|| serde_json::to_string(&items).ok()).flatten() {
                let _ = database.execute("UPDATE undo SET items = ?2 WHERE number = ?1", params![number, items]);
            }
        }
    }

    /// The last thing that can still be undone.
    pub fn last(&self, now: FileTime) -> Option<String> {
        let whose = self.whose();
        let last = "SELECT number FROM undo WHERE at >= ?1 AND whose = ?2 ORDER BY number DESC LIMIT 1";
        let number = self.settings.database().query_row(last, params![now - KEPT, whose], |row| row.get(0));
        let number = number.optional().ok().flatten();
        number.map(|number| self.name_of(number))
    }

    /// Those of these entries that can still be undone, for the page.
    pub fn open(&self, now: FileTime) -> Vec<String> {
        let whose = self.whose();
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
        let first = log.add("", &[moved(r"C:\a", r"C:\b")], now).unwrap();
        let second = log.add("", &[moved(r"C:\c", r"C:\d"), moved(r"C:\e", r"C:\f")], now + DAY).unwrap();
        assert_eq!(log.add("", &[], now), None);
        assert_eq!((log.last(now + DAY).as_ref(), log.open(now + DAY).len()), (Some(&second), 2));
        // One of the two is in use, so it can be tried again.
        log.undone(&second, &[moved(r"C:\e", r"C:\f")]);
        assert_eq!(log.get(&second, now + DAY).unwrap().1.len(), 1);
        log.undone(&second, &[]);
        assert_eq!((log.get(&second, now + DAY), log.last(now + DAY)), (None, Some(first.clone())));
        assert!(log.get(&first, now + 30 * DAY).is_some());
        assert!(log.get(&first, now + 31 * DAY).is_none() && log.open(now + 31 * DAY).is_empty());
        for wrong in ["", "u_", "u_x", "12", "u_99", "u_1", "u_1_other"] {
            assert_eq!(log.get(wrong, now), None, "{wrong}");
        }
        let elsewhere = UndoLog::new(Settings::in_memory());
        assert_ne!(elsewhere.add("", &[moved(r"C:\a", r"C:\b")], now), Some(first), "another PC counts from one too");
    }
}
