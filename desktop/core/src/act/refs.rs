//! Short names for files: `f_1`, `f_2`. The whole path would show the user's name and more, so it never leaves the PC. A name counts
//! until the app ends.

use super::paths::{holds, same};

#[derive(Default)]
pub struct Refs(Vec<String>);

impl Refs {
    /// The short name of a path. The same path always gets the same one.
    pub fn of(&mut self, path: &str) -> String {
        let at = self.0.iter().position(|known| same(known, path)).unwrap_or_else(|| {
            self.0.push(path.to_owned());
            self.0.len() - 1
        });
        format!("f_{}", at + 1)
    }

    pub fn path(&self, reference: &str) -> Option<&str> {
        let number: usize = reference.trim().strip_prefix("f_")?.parse().ok()?;
        self.0.get(number.checked_sub(1)?).map(String::as_str)
    }

    /// Whether something was there under this path once.
    pub fn knows(&self, path: &str) -> bool {
        self.0.iter().any(|known| same(known, path))
    }

    /// Something has gone to another place, with everything in it. Whoever says "open it" afterwards means the same file.
    pub fn moved(&mut self, from: &str, to: &str) {
        let start = from.trim_end_matches('\\').len();
        for path in &mut self.0 {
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
        let mut refs = Refs::default();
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
    }
}
