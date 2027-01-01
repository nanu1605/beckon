//! Short names for files: `f_1`, `f_2`. The whole path would show the user's name and more, so it never leaves the PC. A name counts
//! until the app ends. But the server remembers it for longer: a conversation for twelve hours, and a task that is paused for a day. So no
//! name is ever given a second time, or a task that goes on after a restart would take another file for its own.

use super::paths::{holds, same};
use crate::settings::Settings;

/// Where the settings keep how many names are given, and how many are set aside at once.
const KEY: &str = "refs";
const BLOCK: usize = 1_000;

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

    pub fn path(&self, reference: &str) -> Option<&str> {
        let number: usize = reference.trim().strip_prefix("f_")?.parse().ok()?;
        self.paths.get(number.checked_sub(self.before + 1)?).map(String::as_str)
    }

    /// Whether something was there under this path once.
    pub fn knows(&self, path: &str) -> bool {
        self.paths.iter().any(|known| same(known, path))
    }

    /// Something has gone to another place, with everything in it. Whoever says "open it" afterwards means the same file.
    pub fn moved(&mut self, from: &str, to: &str) {
        let start = from.trim_end_matches('\\').len();
        for path in &mut self.paths {
            if holds(from, path) {
                *path = format!("{}{}", to.trim_end_matches('\\'), path.get(start..).unwrap_or_default());
            }
        }
    }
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
        assert_eq!(refs.path("f_1"), Some(r"C:\Docs\b.pdf"));
        refs.of(r"C:\Docs\Sub\c.txt");
        refs.moved(r"C:\Docs", r"D:\Old\Docs");
        assert_eq!(
            (refs.path("f_1"), refs.path(" f_3 ")),
            (Some(r"D:\Old\Docs\b.pdf"), Some(r"D:\Old\Docs\Sub\c.txt"))
        );
        for wrong in ["f_0", "f_9", "f_", "1", r"C:\Down", "f_-1"] {
            assert_eq!(refs.path(wrong), None, "{wrong}");
        }

        // The app starts again, and a task goes on that knows the names from before.
        let mut later = Refs::new(settings.clone());
        assert_eq!(later.of(r"C:\Down\z.pdf"), "f_1001");
        assert_eq!((later.path("f_1001"), later.path("f_1")), (Some(r"C:\Down\z.pdf"), None));
        for number in 0..BLOCK {
            later.of(&format!(r"C:\Down\{number}.pdf"));
        }
        assert_eq!(Refs::new(settings).of(r"C:\Down\z.pdf"), "f_3001", "also after very many");
    }
}
