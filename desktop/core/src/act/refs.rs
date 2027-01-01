//! Short names for files: `f_1`, `f_2`. The whole path would show the user's name and more, so it never leaves the PC. A name counts
//! until the app ends. But the server remembers it for longer: a conversation for twelve hours, and a task that is paused for a day. So no
//! name is ever given a second time, or a task that goes on after a restart would take another file for its own. And what was made keeps its
//! name over a restart, because "Open" on the card of a task means it.

use rusqlite::{OptionalExtension, params};

use super::{
    paths::{holds, same},
    rules::WHOSE,
    when::FileTime,
};
use crate::settings::Settings;

/// Where the settings keep how many names are given, and how many are set aside at once.
const KEY: &str = "refs";
const BLOCK: usize = 1_000;
/// So long the name of something that was made outlives the app.
const KEPT: FileTime = 2 * 24 * 3_600 * 10_000_000;

pub struct Refs {
    paths: Vec<String>,
    /// So many names were given before the app has started.
    before: usize,
    settings: Settings,
}

impl Refs {
    pub fn new(settings: Settings) -> Self {
        let before = settings.get(KEY).and_then(|number| number.parse().ok()).unwrap_or(0);
        Self { paths: Vec::new(), before, settings }
    }

    /// The short name of a path. The same path always gets the same one.
    pub fn of(&mut self, path: &str) -> String {
        let at = self.paths.iter().position(|known| same(known, path)).unwrap_or_else(|| {
            if self.paths.len().is_multiple_of(BLOCK) {
                self.settings.set(KEY, &(self.before + self.paths.len() + BLOCK).to_string());
            }
            self.paths.push(path.to_owned());
            self.paths.len() - 1
        });
        format!("f_{}", self.before + at + 1)
    }

    /// This was just made. So its name also counts after a new start, for whoever is signed in now.
    pub fn keep(&self, reference: &str, now: FileTime) {
        let (Some(path), whose) = (self.path(reference, now), self.whose()) else { return };
        let database = self.settings.database();
        let _ = database.execute("DELETE FROM made WHERE at < ?1", [now - KEPT]);
        let keep = "INSERT OR REPLACE INTO made (number, whose, at, path) VALUES (?1, ?2, ?3, ?4)";
        let _ = database.execute(keep, params![number_of(reference), whose, now, path]);
    }

    pub fn path(&self, reference: &str, now: FileTime) -> Option<String> {
        let number = number_of(reference)?;
        let here = usize::try_from(number).ok()?.checked_sub(self.before + 1).and_then(|at| self.paths.get(at));
        if here.is_some() {
            return here.cloned();
        }
        let (whose, kept) = (self.whose(), "SELECT path FROM made WHERE number = ?1 AND whose = ?2 AND at >= ?3");
        let found = self.settings.database().query_row(kept, params![number, whose, now - KEPT], |row| row.get(0));
        found.optional().ok().flatten()
    }

    /// Whether something was there under this path once.
    pub fn knows(&self, path: &str) -> bool {
        self.paths.iter().any(|known| same(known, path)) || self.kept().iter().any(|(_, known)| same(known, path))
    }

    /// Something has gone to another place, with everything in it. Whoever says "open it" afterwards means the same file.
    pub fn moved(&mut self, from: &str, to: &str) {
        for path in &mut self.paths {
            follow(path, from, to);
        }
        for (number, mut path) in self.kept() {
            if follow(&mut path, from, to) {
                let moved = "UPDATE made SET path = ?2 WHERE number = ?1";
                let _ = self.settings.database().execute(moved, params![number, path]);
            }
        }
    }

    fn whose(&self) -> String {
        self.settings.get(WHOSE).unwrap_or_default()
    }

    /// What was made by whoever is signed in.
    fn kept(&self) -> Vec<(i64, String)> {
        let whose = self.whose();
        let database = self.settings.database();
        let Ok(mut all) = database.prepare("SELECT number, path FROM made WHERE whose = ?1") else { return Vec::new() };
        let rows = all.query_map([whose], |row| Ok((row.get(0)?, row.get(1)?)));
        rows.map(|rows| rows.flatten().collect()).unwrap_or_default()
    }
}

fn number_of(reference: &str) -> Option<i64> {
    reference.trim().strip_prefix("f_")?.parse().ok()
}

/// Whether this path lay there, and lies elsewhere now.
fn follow(path: &mut String, from: &str, to: &str) -> bool {
    let is_in = holds(from, path);
    if is_in {
        let start = from.trim_end_matches('\\').len();
        *path = format!("{}{}", to.trim_end_matches('\\'), path.get(start..).unwrap_or_default());
    }
    is_in
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_stays_with_its_file() {
        let settings = Settings::in_memory();
        let mut refs = Refs::new(settings.clone());
        assert_eq!(
            (refs.of(r"C:\Down\a.pdf"), refs.of(r"C:\Down"), refs.of(r"c:\down\A.pdf")),
            ("f_1".to_owned(), "f_2".to_owned(), "f_1".to_owned())
        );
        refs.moved(r"C:\Down\a.pdf", r"C:\Docs\b.pdf");
        assert_eq!(refs.path("f_1", 0).as_deref(), Some(r"C:\Docs\b.pdf"));
        refs.of(r"C:\Docs\Sub\c.txt");
        refs.moved(r"C:\Docs", r"D:\Old\Docs");
        assert_eq!(
            (refs.path("f_1", 0).as_deref(), refs.path(" f_3 ", 0).as_deref()),
            (Some(r"D:\Old\Docs\b.pdf"), Some(r"D:\Old\Docs\Sub\c.txt"))
        );
        for wrong in ["f_0", "f_9", "f_", "1", r"C:\Down", "f_-1"] {
            assert_eq!(refs.path(wrong, 0), None, "{wrong}");
        }

        // The app starts again, and a task goes on that knows the names from before.
        let mut later = Refs::new(settings.clone());
        assert_eq!(later.of(r"C:\Down\z.pdf"), "f_1001");
        assert_eq!((later.path("f_1001", 0).as_deref(), later.path("f_1", 0)), (Some(r"C:\Down\z.pdf"), None));
        for number in 0..BLOCK {
            later.of(&format!(r"C:\Down\{number}.pdf"));
        }
        assert_eq!(Refs::new(settings).of(r"C:\Down\z.pdf"), "f_3001", "also after very many");
    }
}
