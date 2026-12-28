//! Reads the text of a document for `files.read` (action 18).
//!
//! Everything here runs in a process of its own (see `child.rs`), because a bad file may use up the memory or never end.
//! What comes out is plain text with a little Markdown: "#" for headings, "-" for list items, " | " between the cells of a row.

pub mod child;
mod lines;
mod ooxml;
mod pdf;
mod slides;
mod table;
mod text;
mod word;

use serde::{Deserialize, Serialize};

/// The limits of spec 10.3, action 18. They are configuration values.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Limits {
    pub pages: usize,
    pub words: usize,
    /// What one part of a zipped Office file may unpack to.
    pub part_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self { pages: 50, words: 30_000, part_bytes: 64 << 20 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    Text,
    Pdf,
    Word,
    Excel,
    PowerPoint,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Text {
    pub text: String,
    /// There was more than the limits allow.
    pub cut: bool,
    /// How many pages, slides or sheets the file has.
    pub parts: usize,
    /// Pages that are only a picture, or whose letters nobody can make out.
    pub unreadable: Vec<usize>,
    /// Some text was left out, because it is Hindi in a typeface from before Unicode. See [`is_old_hindi`].
    pub old_hindi: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Problem {
    /// It opens only with a password.
    Locked,
    /// It is damaged, or it is not what its name says.
    Damaged,
    /// It holds no text: a scan, or a file that is not made of text.
    NoText,
    /// All its text is Hindi in a typeface from before Unicode.
    OldHindi,
    /// It would unpack to more than the limits allow.
    TooLarge,
}

/// Typefaces from before Unicode, which many offices and publishers in India still use. In them, Hindi is stored as English
/// signs: a file that shows "भारत सरकार" holds "Hkkjr ljdkj". That is no text for anybody.
pub(crate) fn is_old_hindi(font: &str) -> bool {
    let name: String = font.chars().filter(char::is_ascii_alphabetic).collect::<String>().to_ascii_lowercase();
    [
        "krutidev",
        "devlys",
        "chanakya",
        "shusha",
        "shivaji",
        "akruti",
        "shreedev",
        "dvttsurekh",
        "dvbttsurekh",
        "dvottsurekh",
        "dvttyogesh",
        "dvbttyogesh",
        "kundli",
    ]
    .iter()
    .any(|old| name.contains(old))
}

/// What the file is. The first bytes count, not the name: an old `.doc` renamed to `.docx` would only look damaged.
pub fn kind(name: &str, bytes: &[u8]) -> Option<Kind> {
    let end = name.rsplit_once('.').map(|(_, end)| end.to_ascii_lowercase()).unwrap_or_default();
    let zipped = bytes.starts_with(b"PK\x03\x04");
    // A password turns an Office file into the older kind of container, which also holds the files of Office 97.
    let container = bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
    match end.as_str() {
        "docx" | "docm" | "dotx" if zipped || container => Some(Kind::Word),
        "pptx" | "pptm" | "ppsx" if zipped || container => Some(Kind::PowerPoint),
        "xlsx" | "xlsm" | "xlsb" | "xls" if zipped || container => Some(Kind::Excel),
        "pdf" if bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") => Some(Kind::Pdf),
        "txt" | "md" | "csv" | "json" | "log" | "tsv" => Some(Kind::Text),
        _ => None,
    }
}

/// Reads a document. Each part goes to `see` as soon as it is ready: for a PDF page by page, for everything else at once.
pub fn read(kind: Kind, bytes: Vec<u8>, limits: Limits, see: &mut dyn FnMut(&str)) -> Result<Text, Problem> {
    let mut out = match kind {
        Kind::Pdf => return pdf::read(bytes, limits, see),
        Kind::Text => text::read(&bytes)?,
        Kind::Word => word::read(&bytes, limits)?,
        Kind::Excel => table::read(&bytes, limits)?,
        Kind::PowerPoint => slides::read(&bytes, limits)?,
    };
    shorten(&mut out, limits.words);
    if out.text.trim().is_empty() {
        return Err(if out.old_hindi { Problem::OldHindi } else { Problem::NoText });
    }
    see(&out.text);
    Ok(out)
}

/// Cuts after so many words. A file of one endless "word" is cut as well.
fn shorten(out: &mut Text, words: usize) {
    let (mut count, mut inside, mut end) = (0, false, None);
    for (at, c) in out.text.char_indices() {
        if c.is_whitespace() {
            inside = false;
        } else if !inside {
            inside = true;
            count += 1;
            if count > words {
                end = Some(at);
                break;
            }
        }
        if at > words * 12 {
            end = Some(at);
            break;
        }
    }
    if let Some(end) = end {
        out.text.truncate(end);
        out.cut = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_typefaces_of_hindi() {
        assert!(
            ["ABCDEF+KrutiDev010", "Kruti Dev 010", "DevLys 010 Bold", "WalkmanChanakya-905", "DV-TTSurekh"]
                .into_iter()
                .all(is_old_hindi)
        );
        assert!(!["Mangal", "Nirmala UI", "Mukta-Regular", "Kokila", "Times New Roman"].into_iter().any(is_old_hindi));
    }

    #[test]
    fn long_texts_are_cut_at_a_word() {
        let mut out = Text { text: "one two three four".into(), ..Text::default() };
        shorten(&mut out, 2);
        assert_eq!((out.text.as_str(), out.cut), ("one two ", true));
    }
}
