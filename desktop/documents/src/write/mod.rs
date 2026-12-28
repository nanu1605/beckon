//! Writes the files of `create.spreadsheet` and `create.document` (actions 19 and 20).

mod calc;
pub mod docx;
pub mod pdf;
mod shape;
pub mod xlsx;

use serde::Deserialize;

/// What cannot be written, in words that the assistant can pass on.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused(pub String);

impl<E: std::error::Error> From<E> for Refused {
    fn from(error: E) -> Self {
        Self(error.to_string())
    }
}

/// `create.document`, as the action list describes it.
#[derive(Debug, Deserialize)]
pub struct Document {
    pub title: String,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Block {
    Heading {
        text: String,
    },
    Paragraph {
        text: String,
    },
    BulletList {
        items: Vec<String>,
    },
    NumberedList {
        items: Vec<String>,
    },
    /// The first row holds the headings.
    Table {
        rows: Vec<Vec<String>>,
    },
    PageBreak,
    /// Each entry is a name and a link.
    Sources {
        items: Vec<String>,
    },
}

/// The name of a source and its link. Only links to web pages become links.
fn source(entry: &str) -> (String, Option<String>) {
    let at = ["https://", "http://"].iter().filter_map(|s| entry.find(s)).min();
    let Some(at) = at else { return (entry.trim().to_owned(), None) };
    let link: String =
        entry[at..].chars().take_while(|c| !c.is_whitespace() && !matches!(c, '<' | '>' | '"' | ')' | ']')).collect();
    let link = link.trim_end_matches(['.', ',', ';']).to_owned();
    let name = entry.replacen(&link, "", 1);
    let name = name
        .trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(c, '-' | '–' | '—' | ':' | '(' | ')' | '[' | ']' | ',' | '.' | '|' | '<' | '>')
        })
        .to_owned();
    (if name.is_empty() { link.clone() } else { name }, Some(link))
}

/// A stretch of text that looks the same.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Span {
    text: String,
    bold: bool,
    link: Option<String>,
}

/// Models like to write **bold** and [name](link), also where nobody asked for it. Everything else stays as it was written.
fn spans(text: &str) -> Vec<Span> {
    let text = clean(text);
    let mut all: Vec<Span> = Vec::new();
    let mut add = |text: &str, bold: bool, link: Option<&str>| {
        if !text.is_empty() {
            all.push(Span { text: text.to_owned(), bold, link: link.map(str::to_owned) });
        }
    };
    for (i, part) in text.split("**").enumerate() {
        // The last mark may have no partner.
        let bold = i % 2 == 1 && text.matches("**").count() > i;
        if i % 2 == 1 && !bold {
            add("**", false, None);
        }
        let mut rest = part;
        while let Some(at) = rest.find("](http") {
            let (Some(open), Some(close)) = (rest[..at].rfind('['), rest[at..].find(')')) else { break };
            add(&rest[..open], bold, None);
            add(&rest[open + 1..at], bold, Some(&rest[at + 2..at + close]));
            rest = &rest[at + close + 1..];
        }
        add(rest, bold, None);
    }
    all
}

const fn is_devanagari(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{097F}' | '\u{A8E0}'..='\u{A8FF}' | '\u{1CD0}'..='\u{1CFF}' | '\u{200C}' | '\u{200D}' | '\u{25CC}')
}

/// The widths of the columns of a table. Each one gets what its longest word needs, and the rest goes to the ones with much text.
fn share(least: &[f32], most: &[f32], width: f32) -> Vec<f32> {
    let least: Vec<f32> = least.iter().map(|l| l.min(width / 2.0)).collect();
    let (low, high): (f32, f32) = (least.iter().sum(), most.iter().sum());
    if high <= width {
        return most.iter().map(|m| m + (width - high) / most.len() as f32).collect();
    }
    if low >= width {
        return least.iter().map(|l| l * width / low).collect();
    }
    let part = (width - low) / (high - low);
    least.iter().zip(most).map(|(l, m)| l + (m - l) * part).collect()
}

/// Letters that no file format takes, such as the ones below the space. The rest stays as it is.
fn clean(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .filter(|c| !matches!(c, '\u{FFFE}' | '\u{FFFF}'))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bold_words_and_links_in_a_text() {
        let show = |t: &str| {
            spans(t)
                .iter()
                .map(|s| {
                    format!(
                        "{}{}{}",
                        if s.bold { "!" } else { "" },
                        s.text,
                        s.link.as_ref().map_or(String::new(), |l| format!("<{l}>"))
                    )
                })
                .collect::<Vec<_>>()
                .join("|")
        };
        assert_eq!(show("a **b c** d"), "a |!b c| d");
        assert_eq!(show("2 ** 3"), "2 |**| 3");
        assert_eq!(show("see [x](https://y.z/a) now"), "see |x<https://y.z/a>| now");
        assert_eq!(show("**कुल: ₹5**"), "!कुल: ₹5");
        assert_eq!(show("a [b] (c)"), "a [b] (c)");
    }

    #[test]
    fn sources_are_taken_apart() {
        assert_eq!(
            source("RBI, annual report: https://rbi.org.in/a?b=1."),
            ("RBI, annual report".into(), Some("https://rbi.org.in/a?b=1".into()))
        );
        assert_eq!(source("https://x.in"), ("https://x.in".into(), Some("https://x.in".into())));
        assert_eq!(
            source("[The Hindu](https://thehindu.com/x)"),
            ("The Hindu".into(), Some("https://thehindu.com/x".into()))
        );
        assert_eq!(source("Interview with Asha"), ("Interview with Asha".into(), None));
        assert_eq!(source("file:///C:/x"), ("file:///C:/x".into(), None));
    }
}
