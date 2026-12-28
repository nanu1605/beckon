//! Word files (.docx).

use super::ooxml::{Package, Step, walk};
use super::{Limits, Problem, Text, is_old_hindi};
use std::collections::HashMap;

/// How far lists and headings are told apart: what a style, or a list, says about its paragraphs.
#[derive(Default)]
struct Styles {
    heading: HashMap<String, usize>,
    list: HashMap<String, (String, usize)>,
    /// Whether the typeface of a style is one from before Unicode. The name "" stands for the whole file.
    old: HashMap<String, bool>,
}

fn styles(xml: &str) -> Styles {
    let mut all = Styles::default();
    let (mut id, mut normal, mut parent) = (String::new(), String::new(), HashMap::new());
    let mut level = 0;
    let _ = walk(xml, |step| match step {
        Step::Open(e) => match e.name() {
            "style" => {
                id = e.get("styleId").unwrap_or_default();
                if e.get("default").as_deref() == Some("1") && e.get("type").as_deref() == Some("paragraph") {
                    normal.clone_from(&id);
                }
            }
            "basedOn" => {
                parent.insert(id.clone(), e.get("val").unwrap_or_default());
            }
            // Whatever the language of Word, the names of its own headings are English in the file.
            "name" => {
                let name = e.get("val").unwrap_or_default().to_ascii_lowercase();
                if let Some(n) = name.strip_prefix("heading ").and_then(|n| n.parse().ok()) {
                    all.heading.insert(id.clone(), n);
                } else if name == "title" {
                    all.heading.insert(id.clone(), 1);
                }
            }
            "outlineLvl" => {
                if let Some(n) = e.get("val").and_then(|v| v.parse::<usize>().ok()).filter(|n| *n < 9) {
                    all.heading.entry(id.clone()).or_insert(n + 1);
                }
            }
            "rFonts" => {
                if let Some(font) = e.get("ascii") {
                    all.old.insert(id.clone(), is_old_hindi(&font));
                }
            }
            "ilvl" => level = e.get("val").and_then(|v| v.parse().ok()).unwrap_or(0),
            "numId" => {
                all.list.insert(id.clone(), (e.get("val").unwrap_or_default(), std::mem::take(&mut level)));
            }
            _ => {}
        },
        Step::Close(_) | Step::Text(_) => {}
    });
    // A style takes over what it does not say itself. The number of steps is limited, because a file may let them go in circles.
    for style in parent.keys() {
        let mut at = style;
        for _ in 0..10 {
            let Some(next) = parent.get(at) else { break };
            if let (None, Some(level)) = (all.heading.get(style), all.heading.get(next).copied()) {
                all.heading.insert(style.clone(), level);
            }
            if let (None, Some(list)) = (all.list.get(style), all.list.get(next).cloned()) {
                all.list.insert(style.clone(), list);
            }
            if let (None, Some(old)) = (all.old.get(style), all.old.get(next).copied()) {
                all.old.insert(style.clone(), old);
            }
            at = next;
        }
    }
    if let Some(old) = all.old.get(&normal).copied() {
        all.old.insert(String::new(), old);
    }
    all
}

#[derive(Clone, Default)]
struct Level {
    kind: String,
    text: String,
    start: usize,
}

/// The lists of the file: which signs or numbers stand before their items.
#[derive(Default)]
struct Lists {
    levels: HashMap<String, Vec<Level>>,
    count: HashMap<String, Vec<Option<usize>>>,
}

impl Lists {
    fn new(xml: &str) -> Self {
        let mut shapes: HashMap<String, Vec<Level>> = HashMap::new();
        let mut levels: HashMap<String, Vec<Level>> = HashMap::new();
        let (mut shape, mut list) = (None::<String>, None::<String>);
        let mut level = 0;
        let _ = walk(xml, |step| match step {
            Step::Open(e) => {
                let value = |name| e.get(name).unwrap_or_default();
                match e.name() {
                    "abstractNum" => (shape, list) = (Some(value("abstractNumId")), None),
                    "num" => (shape, list) = (None, Some(value("numId"))),
                    "abstractNumId" => {
                        if let Some(list) = &list {
                            levels.insert(list.clone(), shapes.get(&value("val")).cloned().unwrap_or_default());
                        }
                    }
                    "lvl" | "lvlOverride" => level = value("ilvl").parse::<usize>().unwrap_or(0).min(8),
                    "numFmt" | "lvlText" | "start" | "startOverride" => {
                        let Some(all) = shape
                            .as_ref()
                            .map(|s| shapes.entry(s.clone()).or_default())
                            .or_else(|| list.as_ref().and_then(|l| levels.get_mut(l)))
                        else {
                            return;
                        };
                        if all.len() <= level {
                            all.resize(level + 1, Level { start: 1, ..Level::default() });
                        }
                        match e.name() {
                            "numFmt" => all[level].kind = value("val"),
                            "lvlText" => all[level].text = value("val"),
                            _ => all[level].start = value("val").parse().unwrap_or(1),
                        }
                    }
                    _ => {}
                }
            }
            Step::Close(_) | Step::Text(_) => {}
        });
        Self { levels, count: HashMap::new() }
    }

    /// What stands before the next item of a list: "- ", "2. " or "4.1.3 ".
    fn next(&mut self, list: &str, level: usize) -> String {
        let level = level.min(8);
        let indent = "  ".repeat(level);
        let Some(shape) = self
            .levels
            .get(list)
            .filter(|l| l.get(level).is_some_and(|l| !matches!(l.kind.as_str(), "bullet" | "none" | "")))
        else {
            return if list == "0" { String::new() } else { format!("{indent}- ") };
        };
        let count = self.count.entry(list.to_owned()).or_insert_with(|| vec![None; 9]);
        let start = |i: usize| shape.get(i).map_or(1, |l| l.start);
        count[level] = Some(count[level].map_or_else(|| start(level), |n| n.saturating_add(1)));
        count[level + 1..].fill(None);
        let mut text = shape[level].text.clone();
        for (i, count) in count.iter().enumerate().take(level + 1) {
            let n = count.unwrap_or_else(|| start(i));
            text =
                text.replace(&format!("%{}", i + 1), &number(n, shape.get(i).map_or("decimal", |l| l.kind.as_str())));
        }
        format!("{indent}{text} ")
    }
}

fn number(n: usize, kind: &str) -> String {
    let letters = |first: u8| {
        let (n, times) = ((n.max(1) - 1) % 26, (n.max(1) - 1) / 26 + 1);
        char::from(first + u8::try_from(n).unwrap_or(0)).to_string().repeat(times.min(5))
    };
    match kind {
        "lowerLetter" => letters(b'a'),
        "upperLetter" => letters(b'A'),
        "lowerRoman" => roman(n).to_lowercase(),
        "upperRoman" => roman(n),
        "hindiNumbers" => n.to_string().bytes().filter_map(|b| char::from_u32(u32::from(b) - 0x30 + 0x966)).collect(),
        _ => n.to_string(),
    }
}

fn roman(mut n: usize) -> String {
    let mut out = String::new();
    if n > 3999 {
        return n.to_string();
    }
    for (value, letters) in [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ] {
        while n >= value {
            out += letters;
            n -= value;
        }
    }
    out
}

/// One stretch of text: the document itself, a cell of a table, or a text box.
#[derive(Default)]
struct Frame {
    done: String,
    line: String,
    before: String,
}

impl Frame {
    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.line);
        let before = std::mem::take(&mut self.before);
        if !line.trim().is_empty() {
            self.done += &before;
            self.done += line.trim();
            self.done.push('\n');
        }
    }
}

/// A part with paragraphs: the document, a header, or the notes at its foot. The second value tells whether some of its text was
/// left out, because it is in a typeface from before Unicode.
fn paragraphs(xml: &str, styles: &Styles, lists: &mut Lists) -> Result<(String, bool), Problem> {
    let mut frames = vec![Frame::default()];
    // What is open and must not be read: deleted text, commands of fields, and the second telling of a text box for old programs.
    let mut skip = 0_usize;
    let (mut in_run, mut in_text, mut hidden) = (false, false, false);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut list: Option<(Option<String>, usize)> = None;
    let mut note: Option<String> = None;
    let usual = styles.old.get("").copied().unwrap_or(false);
    let (mut old_paragraph, mut old_run, mut left_out) = (usual, usual, false);
    walk(xml, |step| {
        const SKIPPED: [&str; 8] =
            ["del", "moveFrom", "delText", "instrText", "delInstrText", "Fallback", "pPrChange", "rPrChange"];
        match step {
            Step::Open(e) if skip > 0 || SKIPPED.contains(&e.name()) => {
                // Only what can be nested in itself has to be counted.
                if skip == 0 || SKIPPED.contains(&e.name()) {
                    skip += 1;
                }
            }
            Step::Close(name) if skip > 0 => {
                if SKIPPED.contains(&name) {
                    skip -= 1;
                }
            }
            Step::Open(e) => {
                let Some(frame) = frames.last_mut() else { return };
                match e.name() {
                    "p" => old_paragraph = usual,
                    "r" => (in_run, hidden, old_run) = (true, false, old_paragraph),
                    "rFonts" if in_run => old_run = e.get("ascii").map_or(old_run, |font| is_old_hindi(&font)),
                    "rStyle" if in_run => {
                        old_run = e.get("val").and_then(|id| styles.old.get(&id).copied()).unwrap_or(old_run)
                    }
                    "vanish" if in_run => hidden = e.is_on(),
                    "t" => in_text = true,
                    "tab" | "ptab" if in_run && !hidden => frame.line.push('\t'),
                    "br" | "cr" if in_run && !hidden => {
                        frame.line.push(if e.get("type").is_some() { ' ' } else { '\n' })
                    }
                    "noBreakHyphen" if in_run && !hidden => frame.line.push('-'),
                    "footnoteReference" | "endnoteReference" if in_run => {
                        frame.line += &format!("[{}]", e.get("id").unwrap_or_default())
                    }
                    "pStyle" => {
                        let id = e.get("val").unwrap_or_default();
                        old_paragraph = styles.old.get(&id).copied().unwrap_or(old_paragraph);
                        if let Some(level) = styles.heading.get(&id) {
                            frame.before = "#".repeat((*level).clamp(1, 6)) + " ";
                        }
                        if let Some((id, level)) = styles.list.get(&id) {
                            list = Some((Some(id.clone()), *level));
                        }
                    }
                    "outlineLvl" => {
                        if let Some(n) = e.get("val").and_then(|v| v.parse::<usize>().ok()).filter(|n| *n < 6) {
                            frame.before = "#".repeat(n + 1) + " ";
                        }
                    }
                    "ilvl" => {
                        let level = e.get("val").and_then(|v| v.parse().ok()).unwrap_or(0);
                        list = Some((list.take().and_then(|(id, _)| id), level));
                    }
                    "numId" => list = Some((e.get("val"), list.take().map_or(0, |(_, level)| level))),
                    "tbl" => frame.end_line(),
                    "tr" => rows.push(Vec::new()),
                    "tc" | "txbxContent" => frames.push(Frame::default()),
                    // The line above the notes counts as a note too, but has a type.
                    "footnote" | "endnote" => {
                        note = e.get("type").is_none().then(|| e.get("id").unwrap_or_default());
                        frames.push(Frame::default());
                    }
                    _ => {}
                }
            }
            Step::Close(name) => match name {
                "r" => in_run = false,
                "t" => in_text = false,
                "pPr" => {
                    if let Some((Some(id), level)) = list.take()
                        && let Some(frame) = frames.last_mut()
                    {
                        let sign = lists.next(&id, level);
                        // A numbered heading keeps its number: "## 4.2 Payment".
                        frame.before += sign.trim_start_matches(if frame.before.is_empty() { '\0' } else { ' ' });
                    }
                }
                "p" => frames.last_mut().into_iter().for_each(Frame::end_line),
                "tc" if frames.len() > 1 => {
                    let mut cell = frames.pop().unwrap_or_default();
                    cell.end_line();
                    if let Some(row) = rows.last_mut() {
                        row.push(cell.done.trim().replace('\n', " / "));
                    }
                }
                "txbxContent" if frames.len() > 1 => {
                    let mut text = frames.pop().unwrap_or_default();
                    text.end_line();
                    // A text box stands before the paragraph that holds it.
                    if let Some(frame) = frames.last_mut() {
                        frame.done += &text.done;
                    }
                }
                "footnote" | "endnote" if frames.len() > 1 => {
                    let mut text = frames.pop().unwrap_or_default();
                    text.end_line();
                    if let (Some(id), Some(frame)) = (note.take(), frames.last_mut())
                        && !text.done.is_empty()
                    {
                        frame.done += &format!("[{id}] {}\n", text.done.trim().replace('\n', " "));
                    }
                }
                "tr" => {
                    if let (Some(row), Some(frame)) = (rows.pop(), frames.last_mut())
                        && row.iter().any(|c| !c.is_empty())
                    {
                        frame.done += &row.join(" | ");
                        frame.done.push('\n');
                    }
                }
                "tbl" => frames.last_mut().into_iter().for_each(|f| f.done.push('\n')),
                _ => {}
            },
            Step::Text(text) => {
                if in_text
                    && !hidden
                    && skip == 0
                    && let Some(frame) = frames.last_mut()
                {
                    if old_run {
                        left_out |= !text.trim().is_empty();
                    } else {
                        frame.line += text;
                    }
                }
            }
        }
    })?;
    // A file that is cut off leaves some open.
    let mut out = String::new();
    for mut frame in frames {
        frame.end_line();
        out += &frame.done;
    }
    Ok((out, left_out))
}

pub fn read(bytes: &[u8], limits: Limits) -> Result<Text, Problem> {
    let mut file = Package::open(bytes, limits)?;
    let main = file.main()?;
    let parts = file.relations(&main)?;
    let mut find = |kind: &str| -> Result<Vec<String>, Problem> {
        let mut places: Vec<&str> =
            parts.values().filter(|(k, _)| k == kind).map(|(_, place)| place.as_str()).collect();
        places.sort_unstable();
        places.into_iter().filter_map(|place| file.part(place).transpose()).collect()
    };
    let styles = find("styles")?.first().map(|x| styles(x)).unwrap_or_default();
    let mut lists = find("numbering")?.first().map(|x| Lists::new(x)).unwrap_or_default();
    let mut old_hindi = false;
    let mut read = |xml: &str, lists: &mut Lists| -> Result<String, Problem> {
        let (text, left_out) = paragraphs(xml, &styles, lists)?;
        old_hindi |= left_out;
        Ok(text)
    };
    // The top of a letter often says who writes. The same line may stand in up to three headers.
    let mut edges = [Vec::<String>::new(), Vec::new()];
    for (kind, lines) in ["header", "footer"].into_iter().zip(&mut edges) {
        for xml in find(kind)? {
            let text = read(&xml, &mut Lists::default()).unwrap_or_default().trim().to_owned();
            if !text.is_empty() && !lines.contains(&text) {
                lines.push(text);
            }
        }
    }
    let feet = [find("footnotes")?, find("endnotes")?].concat();
    let body = file.part(&main)?.ok_or(Problem::Damaged)?;
    let mut text = edges[0].iter().map(|t| format!("{t}\n\n")).collect::<String>();
    text += &read(&body, &mut lists)?;
    for xml in feet {
        text.push('\n');
        text += &read(&xml, &mut Lists::default())?;
    }
    for line in &edges[1] {
        text += &format!("\n{line}\n");
    }
    Ok(Text { text, parts: 1, old_hindi, ..Text::default() })
}
