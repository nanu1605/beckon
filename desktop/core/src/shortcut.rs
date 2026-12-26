//! Keyboard shortcuts: how they are written, shown and judged (spec 7.9).

use std::{fmt, sync::LazyLock};

use beckon_protocol::identity::SHORT_NAME;
use serde::{Deserialize, Serialize};

/// The key next to Ctrl, Alt and Shift. It is named after its place on the keyboard, as in the browser
/// (`KeyboardEvent.code`), and that is also what `global-hotkey` understands.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Key(String);

const NAMED: [(&str, &str); 26] = [
    ("Space", "Space"),
    ("Enter", "Enter"),
    ("Backspace", "Backspace"),
    ("Delete", "Delete"),
    ("Insert", "Insert"),
    ("Home", "Home"),
    ("End", "End"),
    ("PageUp", "Page up"),
    ("PageDown", "Page down"),
    ("Tab", "Tab"),
    ("Escape", "Esc"),
    ("ArrowUp", "Up"),
    ("ArrowDown", "Down"),
    ("ArrowLeft", "Left"),
    ("ArrowRight", "Right"),
    ("Minus", "-"),
    ("Equal", "="),
    ("BracketLeft", "["),
    ("BracketRight", "]"),
    ("Semicolon", ";"),
    ("Quote", "'"),
    ("Comma", ","),
    ("Period", "."),
    ("Slash", "/"),
    ("Backquote", "`"),
    ("Backslash", "\\"),
];

impl Key {
    pub fn new(code: &str) -> Option<Self> {
        let letter = |rest: &str| rest.len() == 1 && rest.as_bytes()[0].is_ascii_uppercase();
        let digit = |rest: &str| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit();
        let known = code.strip_prefix("Key").is_some_and(letter)
            || code.strip_prefix("Digit").is_some_and(digit)
            || code.strip_prefix("Numpad").is_some_and(digit)
            || code.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=24).contains(&n))
            || NAMED.iter().any(|(name, _)| *name == code);
        known.then(|| Self(code.to_owned()))
    }

    fn label(&self) -> String {
        if let Some((_, label)) = NAMED.iter().find(|(name, _)| *name == self.0) {
            return (*label).to_owned();
        }
        if let Some(number) = self.0.strip_prefix("Numpad") {
            return format!("Number pad {number}");
        }
        self.0.trim_start_matches("Key").trim_start_matches("Digit").to_owned()
    }

    /// Whether the key alone, or with Shift, types something.
    fn types(&self) -> bool {
        !(self.0.starts_with('F')
            || matches!(self.0.as_str(), "Escape" | "Insert" | "Home" | "End" | "PageUp" | "PageDown"))
            && !self.0.starts_with("Arrow")
    }

    /// Whether the key types a character that one sees. With the right Alt key, it may type another one.
    fn prints(&self) -> bool {
        self.types() && !matches!(self.0.as_str(), "Space" | "Enter" | "Backspace" | "Delete" | "Tab")
    }
}

/// A combination such as Alt + Shift + Space.
#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Shortcut {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
    pub key: Key,
}

impl Shortcut {
    /// Reads the form in which shortcuts are saved, such as `alt+shift+Space`.
    pub fn parse(text: &str) -> Option<Self> {
        let (modifiers, key) = text.rsplit_once('+').unwrap_or(("", text));
        let mut shortcut = Self { ctrl: false, alt: false, shift: false, win: false, key: Key::new(key)? };
        for modifier in modifiers.split('+').filter(|m| !m.is_empty()) {
            let flag = match modifier {
                "ctrl" => &mut shortcut.ctrl,
                "alt" => &mut shortcut.alt,
                "shift" => &mut shortcut.shift,
                "super" => &mut shortcut.win,
                _ => return None,
            };
            if std::mem::replace(flag, true) {
                return None;
            }
        }
        Some(shortcut)
    }

    fn modifiers(&self) -> impl Iterator<Item = (&'static str, &'static str)> {
        [
            (self.ctrl, "ctrl", "Ctrl"),
            (self.alt, "alt", "Alt"),
            (self.shift, "shift", "Shift"),
            (self.win, "super", "Windows"),
        ]
        .into_iter()
        .filter_map(|(on, saved, shown)| on.then_some((saved, shown)))
    }

    /// The form in which shortcuts are saved, and which `global-hotkey` reads.
    pub fn saved(&self) -> String {
        let mut text: String = self.modifiers().flat_map(|(saved, _)| [saved, "+"]).collect();
        text.push_str(&self.key.0);
        text
    }

    pub fn code(&self) -> &str {
        &self.key.0
    }

    /// The keys one by one, as they are written on the keyboard.
    pub fn labels(&self) -> Vec<String> {
        self.modifiers().map(|(_, shown)| shown.to_owned()).chain([self.key.label()]).collect()
    }
}

impl fmt::Display for Shortcut {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.labels().join(" + "))
    }
}

impl fmt::Debug for Shortcut {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.saved())
    }
}

impl TryFrom<String> for Shortcut {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        Self::parse(&text).ok_or_else(|| "not a shortcut".to_owned())
    }
}

impl From<Shortcut> for String {
    fn from(shortcut: Shortcut) -> Self {
        shortcut.saved()
    }
}

/// The keys that the page of the recorder has seen.
#[derive(Debug, Clone, Deserialize)]
pub struct Pressed {
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub win: bool,
    /// The right Alt key of many keyboards. Windows treats it as Ctrl and Alt together.
    #[serde(default)]
    pub alt_graph: bool,
    pub code: String,
    /// What the key types. It tells which letter it is on keyboards with another order of the letters.
    #[serde(default)]
    pub key: String,
}

impl Pressed {
    pub fn shortcut(&self) -> Option<Shortcut> {
        let letter = match self.key.as_bytes() {
            [letter] if letter.is_ascii_alphabetic() && self.code.starts_with("Key") => {
                Some(format!("Key{}", letter.to_ascii_uppercase() as char))
            }
            _ => None,
        };
        Some(Shortcut {
            ctrl: self.ctrl || self.alt_graph,
            alt: self.alt || self.alt_graph,
            shift: self.shift,
            win: self.win,
            key: Key::new(letter.as_deref().unwrap_or(&self.code))?,
        })
    }

    /// Whether this is a key that cannot be part of a shortcut, and not only Ctrl, Alt, Shift or the Windows key.
    pub fn is_unknown(&self) -> bool {
        let modifier = ["Control", "Alt", "Shift", "Meta"].iter().any(|name| self.code.starts_with(name));
        !modifier && self.shortcut().is_none()
    }

    /// Ctrl, Alt and Shift as long as nothing else is pressed.
    pub fn modifiers(&self) -> Vec<String> {
        [(self.ctrl || self.alt_graph, "Ctrl"), (self.alt || self.alt_graph, "Alt"), (self.shift, "Shift")]
            .into_iter()
            .filter(|(on, _)| *on)
            .map(|(_, shown)| shown.to_owned())
            .collect()
    }
}

/// What the recorder says about a shortcut. The text is for people.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "snake_case")]
pub enum Verdict {
    Good,
    /// It can be used, but the user should know this.
    Careful(String),
    Refused(String),
}

/// Combinations that Windows keeps for itself, or that everybody needs.
const OF_WINDOWS: [&str; 14] = [
    "alt+Tab",
    "alt+shift+Tab",
    "ctrl+alt+Tab",
    "ctrl+alt+shift+Tab",
    "alt+Space",
    "alt+Escape",
    "ctrl+Escape",
    "ctrl+shift+Escape",
    "ctrl+alt+Delete",
    "alt+F4",
    "ctrl+KeyC",
    "ctrl+KeyV",
    "ctrl+KeyX",
    "ctrl+KeyZ",
];

static KNOWN: LazyLock<Vec<(&str, &str)>> = LazyLock::new(|| {
    include_str!("../data/known-shortcuts.tsv")
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.split_once('\t'))
        .collect()
});

/// Judges a shortcut by what is known about it. Whether another program has taken it can only be asked from Windows.
pub fn judge(shortcut: &Shortcut) -> Verdict {
    let refused = |text: &str| Verdict::Refused(text.to_owned());
    if shortcut.win {
        return refused("Shortcuts with the Windows key belong to Windows. Use Ctrl, Alt or Shift.");
    }
    if !(shortcut.ctrl || shortcut.alt || shortcut.shift) {
        return refused("Add Ctrl, Alt or Shift, so that the key can still be used for typing.");
    }
    if shortcut.shift && !shortcut.ctrl && !shortcut.alt && shortcut.key.types() {
        return refused("Shift with this key is needed for typing. Add Ctrl or Alt.");
    }
    if OF_WINDOWS.contains(&shortcut.saved().as_str()) || shortcut.code() == "F12" {
        return refused("Windows needs this shortcut itself. Choose another one.");
    }
    let apps = KNOWN.iter().find(|(known, _)| *known == shortcut.saved()).map(|(_, apps)| {
        let names: Vec<_> = apps.split(", ").take(3).collect();
        let list = match names.as_slice() {
            [one] => (*one).to_owned(),
            [first @ .., last] => format!("{} and {last}", first.join(", ")),
            [] => unreachable!("every line of the list names a program"),
        };
        let use_ = if names.len() == 1 { "uses" } else { "use" };
        format!("{list} also {use_} this shortcut. It would then always go to {SHORT_NAME}.")
    });
    // Windows takes the right Alt key of many keyboards for Ctrl and Alt together.
    let right_alt = (shortcut.ctrl && shortcut.alt && shortcut.key.prints()).then_some(
        "On some keyboards, the right Alt key types a special character with this key. That would no longer work.",
    );
    let warnings: Vec<_> = apps.as_deref().into_iter().chain(right_alt).collect();
    if !warnings.is_empty() {
        return Verdict::Careful(warnings.join(" "));
    }
    Verdict::Good
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(text: &str) -> Shortcut {
        Shortcut::parse(text).unwrap_or_else(|| panic!("{text}"))
    }

    #[test]
    fn a_shortcut_is_saved_and_shown_in_its_own_way() {
        let talk = s("alt+shift+Space");
        assert_eq!((talk.saved().as_str(), talk.to_string().as_str()), ("alt+shift+Space", "Alt + Shift + Space"));
        assert_eq!(s("shift+ctrl+KeyM").saved(), "ctrl+shift+KeyM");
        assert_eq!(s("ctrl+alt+shift+Digit4").to_string(), "Ctrl + Alt + Shift + 4");
        assert_eq!(s("ctrl+Numpad4").to_string(), "Ctrl + Number pad 4");
        assert_eq!(talk.labels(), ["Alt", "Shift", "Space"]);
        assert_eq!(serde_json::to_string(&talk).unwrap(), "\"alt+shift+Space\"");
        assert_eq!(serde_json::from_str::<Shortcut>("\"alt+shift+Space\"").unwrap(), talk);
    }

    #[test]
    fn nonsense_is_no_shortcut() {
        for text in [
            "",
            "+",
            "alt+",
            "alt+shift",
            "hyper+KeyA",
            "alt+alt+KeyA",
            "alt+KeyAB",
            "alt+F25",
            "alt+F0",
            "alt+Fn",
            "alt+Keya",
            "alt+MetaLeft",
        ] {
            assert!(Shortcut::parse(text).is_none(), "{text}");
        }
    }

    #[test]
    fn what_was_pressed_becomes_a_shortcut() {
        let pressed = |code: &str, key: &str| Pressed {
            ctrl: false,
            alt: true,
            shift: true,
            win: false,
            alt_graph: false,
            code: code.into(),
            key: key.into(),
        };
        assert_eq!(pressed("Space", " ").shortcut(), Some(s("alt+shift+Space")));
        assert_eq!(pressed("KeyQ", "A").shortcut(), Some(s("alt+shift+KeyA")), "the letter counts, not its place");
        assert_eq!(pressed("KeyM", "ṁ").shortcut(), Some(s("alt+shift+KeyM")));
        assert_eq!(pressed("AltLeft", "Alt").shortcut(), None, "only modifiers so far");
        assert!(!pressed("AltLeft", "Alt").is_unknown() && !pressed("Backslash", "\\").is_unknown());
        assert!(pressed("Pause", "Pause").is_unknown() && pressed("NumpadAdd", "+").is_unknown());
        let right_alt = Pressed { alt: false, alt_graph: true, ..pressed("Space", " ") };
        assert_eq!(right_alt.shortcut(), Some(s("ctrl+alt+shift+Space")));
        assert_eq!(right_alt.modifiers(), ["Ctrl", "Alt", "Shift"]);
    }

    #[test]
    fn the_suggested_shortcuts_are_good_or_nearly() {
        for good in ["alt+shift+Space", "ctrl+alt+shift+Space", "ctrl+alt+shift+Backspace"] {
            assert_eq!(judge(&s(good)), Verdict::Good, "{good}");
        }
        assert!(matches!(judge(&s("ctrl+alt+shift+KeyM")), Verdict::Careful(text) if text.contains("Illustrator")));
    }

    #[test]
    fn a_shortcut_that_would_break_something_is_refused() {
        for bad in [
            "KeyA",
            "F5",
            "shift+KeyA",
            "shift+Space",
            "super+KeyB",
            "alt+Tab",
            "alt+F4",
            "ctrl+KeyC",
            "ctrl+shift+F12",
        ] {
            assert!(matches!(judge(&s(bad)), Verdict::Refused(_)), "{bad}");
        }
        assert_eq!(judge(&s("shift+F7")), Verdict::Good, "Shift with a key that types nothing is fine");
    }

    #[test]
    fn a_shortcut_of_another_program_gets_a_warning_with_its_name() {
        assert!(matches!(judge(&s("ctrl+alt+Space")), Verdict::Careful(text) if text.contains("Claude")));
        assert!(matches!(judge(&s("ctrl+alt+KeyM")), Verdict::Careful(text) if text.starts_with("Word, ")));
        // On Indian keyboards, the right Alt key and 4 type the sign of the rupee.
        assert!(
            matches!(judge(&s("ctrl+alt+Digit4")), Verdict::Careful(text) if text.contains("also use") && text.contains("right Alt key"))
        );
        assert!(matches!(judge(&s("ctrl+alt+KeyU")), Verdict::Careful(text) if text.contains("special character")));
    }
}
