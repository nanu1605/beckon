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
    /// It has worked, and there is something about it that the user has to hear: one window is still open, the file is not attached. The
    /// sentence that the assistant had ready does not say so (7.6).
    #[must_use]
    fn telling(self) -> Self;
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

    fn telling(self) -> Self {
        self.with("tell", true)
    }
}

/// "1 file", "3 files".
pub fn count(number: usize, one: &str, many: &str) -> String {
    if number == 1 { format!("1 {one}") } else { format!("{number} {many}") }
}

/// Signs that turn the direction of writing. With one of them in its name, a program can look like a PDF.
pub fn turns(letter: char) -> bool {
    matches!(letter, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Whatever anybody has written, as it may stand on the card.
pub fn plain(text: &str) -> String {
    text.chars().filter(|letter| !letter.is_control() && !turns(*letter)).collect()
}

/// A text of any length for a question: its beginning and its end.
pub fn ends_of(text: &str, first: usize, last: usize) -> String {
    let letters: Vec<char> = text.chars().collect();
    if letters.len() <= first + last {
        return text.to_owned();
    }
    letters[..first].iter().chain(&['…']).chain(&letters[letters.len() - last..]).collect()
}

/// A long text in pieces, for the list below a question.
pub fn pieces(text: &str, long: usize) -> Vec<String> {
    let letters: Vec<char> = text.chars().collect();
    letters.chunks(long).map(|piece| piece.iter().collect()).collect()
}

/// The sentences of a result are for the assistant, who speaks of "the user" and gets a hint what to do next. This is what the user
/// themselves reads of them. The server does the same for the page "Activity" (`forTheUser`).
pub fn for_the_user(summary: &str) -> String {
    const HINTS: [&str; 6] = ["Ask ", "Offer ", "Look for ", "If it is a website", "After a yes", "Write "];
    const WORDS: [(&str, &str); 18] = [
        ("the user's", "your"),
        ("The user's", "Your"),
        ("the user has", "you have"),
        ("The user has", "You have"),
        ("the user is", "you are"),
        ("The user is", "You are"),
        ("the user does", "you do"),
        ("The user does", "You do"),
        ("the user wants", "you want"),
        ("the user works", "you work"),
        ("the user asks", "you ask"),
        ("the user themselves", "you"),
        ("The user ", "You "),
        ("the user", "you"),
        ("They can ", "You can "),
        ("they can ", "you can "),
        ("they have", "you have"),
        ("for it themselves", "for it yourself"),
    ];
    let mut said: Vec<&str> = summary.split_inclusive(". ").collect();
    while said.len() > 1 && said.last().is_some_and(|last| HINTS.iter().any(|hint| last.starts_with(hint))) {
        said.pop();
    }
    let said = said.concat();
    WORDS.iter().fold(said.trim_end().to_owned(), |said, (theirs, ours)| said.replace(theirs, ours))
}

/// A name in the middle of a sentence. A long one is cut in the middle, because its ending matters too.
pub fn short(name: &str) -> String {
    const MOST: usize = 60;
    let letters: Vec<char> = plain(name).chars().collect();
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
    fn people_read_their_own_version() {
        for (theirs, ours) in [
            ("Opened Notepad.", "Opened Notepad."),
            (
                "There is no app called Canva on this PC. If it is a website, open that instead.",
                "There is no app called Canva on this PC.",
            ),
            (
                "Nothing was set, because the time is missing. Ask the user when.",
                "Nothing was set, because the time is missing.",
            ),
            (
                "The user has not allowed this, so nothing was done: Open the program setup.exe from Downloads?",
                "You have not allowed this, so nothing was done: Open the program setup.exe from Downloads?",
            ),
            (
                "x.txt is not in a folder that the user has allowed. They can add folders in the settings, under Folders.",
                "x.txt is not in a folder that you have allowed. You can add folders in the settings, under Folders.",
            ),
            ("It still plays. The user can stop it there.", "It still plays. You can stop it there."),
            ("Ask the user what it is to be called.", "Ask you what it is to be called."),
        ] {
            assert_eq!(for_the_user(theirs), ours);
        }
    }

    #[test]
    fn a_name_cannot_turn_the_writing_around() {
        assert_eq!(short("invoice \u{202e}fdp.exe"), "invoice fdp.exe");
        assert_eq!(short("क्\u{200d}ष.txt"), "क्\u{200d}ष.txt", "Hindi needs its joiners");
        assert_eq!(ends_of("abcdefgh", 2, 2), "ab…gh");
        assert_eq!(pieces("abcde", 2), ["ab", "cd", "e"]);
    }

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
