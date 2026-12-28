//! What an action says about itself (spec 10.1): what really happened, in one plain sentence, from which the assistant speaks.

use beckon_protocol::protocol::{ActionResult, ResultCode};
use serde_json::{Map, Value};

/// An action, or a part of one: what it brings, or the result that ends it.
pub type Or<T> = Result<T, ActionResult>;

/// It is done.
pub fn done(summary: impl Into<String>) -> ActionResult {
    ActionResult { ok: true, code: ResultCode::Done, summary: summary.into(), data: Map::new(), undo_id: None }
}

/// It is not done, or not known to be.
pub fn not(code: ResultCode, summary: impl Into<String>) -> ActionResult {
    debug_assert!(code != ResultCode::Done, "only `done` is done");
    ActionResult { ok: false, code, summary: summary.into(), data: Map::new(), undo_id: None }
}

/// Adds to what a result holds.
pub trait With: Sized {
    #[must_use]
    fn with(self, name: &str, value: impl Into<Value>) -> Self;
    #[must_use]
    fn with_undo(self, id: Option<String>) -> Self;
}

impl With for ActionResult {
    fn with(mut self, name: &str, value: impl Into<Value>) -> Self {
        self.data.insert(name.to_owned(), value.into());
        self
    }

    fn with_undo(mut self, id: Option<String>) -> Self {
        self.undo_id = id;
        self
    }
}

/// "1 file", "3 files".
pub fn count(number: usize, one: &str, many: &str) -> String {
    if number == 1 { format!("1 {one}") } else { format!("{number} {many}") }
}

/// A name in the middle of a sentence. A long one is cut in the middle, because its ending matters too.
pub fn short(name: &str) -> String {
    const MOST: usize = 60;
    let letters: Vec<char> = name.chars().filter(|letter| !letter.is_control()).collect();
    if letters.len() <= MOST {
        return letters.into_iter().collect();
    }
    let (first, last) = (&letters[..MOST - 20], &letters[letters.len() - 19..]);
    first.iter().chain(&['…']).chain(last).collect()
}

/// "a, b and c"
pub fn listed(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [all @ .., last] => format!("{} and {last}", all.join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentences_are_put_together_as_people_say_them() {
        assert_eq!((count(1, "file", "files"), count(0, "file", "files")), ("1 file".to_owned(), "0 files".to_owned()));
        let names = |all: &[&str]| listed(&all.iter().map(|&name| name.to_owned()).collect::<Vec<_>>());
        assert_eq!(
            [names(&[]), names(&["a"]), names(&["a", "b"]), names(&["a", "b", "c"])],
            ["", "a", "a and b", "a, b and c"]
        );
        let long = format!("{}.pdf", "a".repeat(200));
        assert_eq!(short(&long).chars().count(), 60);
        assert!(short(&long).ends_with(".pdf"));
        assert_eq!(short("Invoice\n0412.pdf"), "Invoice0412.pdf");
        assert_eq!(done("Opened Word.").with("level", 30).data["level"], 30);
    }
}
