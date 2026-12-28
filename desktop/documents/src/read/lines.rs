//! Puts the letters of a PDF page back into lines, columns and table rows.
//!
//! A PDF only says which letter stands where. Here x runs to the right and y down, in points.

/// A letter, or several that belong together, with its place on the page.
#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub text: String,
    pub x0: f64,
    pub x1: f64,
    /// The baseline.
    pub y: f64,
    /// The height of the font.
    pub size: f64,
}

/// A straight line that is drawn on the page: upright at x, or level at y. It runs from one place to the other.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rule {
    pub upright: bool,
    pub at: f64,
    pub from: f64,
    pub to: f64,
}

/// Letters that stand on one line without a wide gap.
#[derive(Debug, Clone)]
struct Piece {
    text: String,
    x0: f64,
    x1: f64,
    y: f64,
    size: f64,
}

/// A line of the page. `row` is a row of a table whose cells are known by the lines around them.
struct Line {
    pieces: Vec<Piece>,
    row: bool,
}

/// A gap this wide, measured in font heights, ends a word.
const WORD: f64 = 0.14;
/// A gap this wide ends a piece: the next one is another cell or column.
const CELL: f64 = 1.1;

const VIRAMA: char = '\u{094D}';
const NUKTA: char = '\u{093C}';
const SHORT_I: char = '\u{093F}';
/// The hook above a letter, which stands for an r before it.
const REPH: &str = "\u{0930}\u{094D}";

const fn is_consonant(c: char) -> bool {
    matches!(c, '\u{0915}'..='\u{0939}' | '\u{0958}'..='\u{095F}' | '\u{0978}'..='\u{097F}')
}
/// Vowel signs and the dots and hooks above.
const fn is_sign(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{0903}' | '\u{093A}'..='\u{093C}' | '\u{093E}'..='\u{094C}' | '\u{094E}' | '\u{094F}')
}

/// Where the last group of consonants begins, for example at the क of "प्रक्रि".
fn last_group(text: &str) -> Option<usize> {
    let mut start = None;
    let mut joined = false;
    for (at, c) in text.char_indices().rev().skip_while(|&(_, c)| is_sign(c)) {
        match c {
            c if is_consonant(c) && (start.is_none() || joined) => (start, joined) = (Some(at), false),
            VIRAMA if start.is_some() && !joined => joined = true,
            NUKTA => {}
            _ => break,
        }
    }
    start
}

/// Adds the next letters of a line, in the order in which they are written.
///
/// Many programs list the glyphs of Hindi as they are seen. The short i is seen before the consonants that it follows, and the
/// hook of an r behind them: "ि", "क" is "कि", and "क", "म", hook is "कर्म".
fn append(line: &mut String, waiting: &mut bool, mark: &Mark, last_x0: f64) {
    let text = mark.text.as_str();
    let single = |c: char| text.chars().eq([c]);
    if single(SHORT_I) && mark.x0 >= last_x0 - 0.05 * mark.size {
        *waiting = true;
        return;
    }
    if text.contains(REPH) && text.replacen(REPH, "", 1).chars().all(is_sign) {
        let at = last_group(line).unwrap_or(line.len());
        line.insert_str(at, REPH);
        line.push_str(&text.replacen(REPH, "", 1));
        return;
    }
    line.push_str(text);
    // The i waits until its group is complete: "ि", "स्", "थ" is "स्थि".
    if *waiting && !text.ends_with(VIRAMA) {
        *waiting = false;
        let signs = line.chars().rev().take_while(|c| is_sign(*c) && *c != NUKTA).map(char::len_utf8).sum::<usize>();
        let at = if last_group(line).is_some() { line.len() - signs } else { line.len() - text.len() };
        line.insert(at, SHORT_I);
    }
}

/// Upright lines, sorted by their place, so that the ones between two letters are found quickly.
struct Walls(Vec<Rule>);

impl Walls {
    fn new(rules: &[Rule]) -> Self {
        let mut walls: Vec<Rule> = rules.iter().copied().filter(|r| r.upright).collect();
        walls.sort_by(|a, b| a.at.total_cmp(&b.at));
        Self(walls)
    }
    fn between(&self, x0: f64, x1: f64, y: f64) -> impl Iterator<Item = &Rule> {
        let first = self.0.partition_point(|r| r.at < x0);
        self.0[first..].iter().take_while(move |r| r.at <= x1).filter(move |r| r.from <= y && r.to >= y)
    }
}

/// The pieces in the order in which the page draws them.
fn pieces(marks: Vec<Mark>, walls: &Walls) -> Vec<Piece> {
    let mut all: Vec<Piece> = Vec::new();
    let (mut waiting, mut last_x0) = (false, f64::MIN);
    for mark in marks {
        if mark.text.is_empty()
            || !(mark.x0.is_finite() && mark.x1.is_finite() && mark.y.is_finite())
            || mark.size <= 0.0
        {
            continue;
        }
        if let Some(last) = all.last_mut() {
            let size = last.size.max(mark.size);
            let gap = mark.x0 - last.x1;
            let near = (mark.y - last.y).abs() < 0.3 * size
                && gap < CELL * size
                && gap > -1.5 * size
                && mark.x0 > last.x0 - 0.5 * size;
            // A bold look is often made by drawing the same letters twice.
            let again = near
                && (mark.x0 - last.x0).abs() < 0.12 * size
                && mark.x1 - mark.x0 > 0.0
                && last.text.trim_end() == mark.text.trim_end();
            if again {
                continue;
            }
            if near
                && !(gap > 0.0
                    && walls.between(last.x1 - 0.5, mark.x0 + 0.5, mark.y - 0.25 * mark.size).next().is_some())
            {
                if gap > WORD * size
                    && !last.text.ends_with(char::is_whitespace)
                    && !mark.text.starts_with(char::is_whitespace)
                {
                    last.text.push(' ');
                }
                append(&mut last.text, &mut waiting, &mark, last_x0);
                last.x1 = last.x1.max(mark.x1);
                last.size = size;
                last_x0 = mark.x0;
                continue;
            }
        }
        if std::mem::take(&mut waiting)
            && let Some(last) = all.last_mut()
        {
            last.text.push(SHORT_I);
        }
        if !mark.text.trim().is_empty() {
            let mut text = String::new();
            append(&mut text, &mut waiting, &mark, f64::MIN);
            all.push(Piece { text, x0: mark.x0, x1: mark.x1.max(mark.x0), y: mark.y, size: mark.size });
            last_x0 = mark.x0;
        }
    }
    all
}

/// Sorts the pieces into lines from top to bottom, each from left to right.
fn lines(mut all: Vec<Piece>, walls: &Walls) -> Vec<Line> {
    all.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut lines: Vec<Line> = Vec::new();
    for piece in all {
        match lines.last_mut() {
            Some(line)
                if (piece.y - line.pieces[0].y).abs() < 0.4 * line.pieces[0].size.min(piece.size)
                    || (piece.y - line.pieces[line.pieces.len() - 1].y).abs() < 0.12 * piece.size =>
            {
                line.pieces.push(piece)
            }
            _ => lines.push(Line { pieces: vec![piece], row: false }),
        }
    }
    for line in &mut lines {
        line.pieces.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        // Some programs draw every letter by itself.
        let mut joined: Vec<Piece> = Vec::with_capacity(line.pieces.len());
        for piece in line.pieces.drain(..) {
            match joined.last_mut() {
                Some(last)
                    if piece.x0 - last.x1 < CELL * last.size.max(piece.size)
                        && walls
                            .between(last.x1 - 0.5, piece.x0 + 0.5, piece.y - 0.25 * piece.size)
                            .next()
                            .is_none() =>
                {
                    let blank = last.text.ends_with(char::is_whitespace) || piece.text.starts_with(char::is_whitespace);
                    if piece.x0 - last.x1 > WORD * last.size.max(piece.size) && !blank {
                        last.text.push(' ');
                    }
                    last.text.push_str(&piece.text);
                    last.x1 = last.x1.max(piece.x1);
                }
                _ => joined.push(piece),
            }
        }
        line.pieces = joined;
    }
    lines
}

/// Lines of text between the same two level lines, with upright ones between them, are one row of a table.
fn rows(lines: Vec<Line>, rules: &[Rule], walls: &Walls) -> Vec<Line> {
    let mut level: Vec<Rule> = rules.iter().copied().filter(|r| !r.upright).collect();
    level.sort_by(|a, b| a.at.total_cmp(&b.at));
    // Cells often bring their own piece of line each.
    let mut whole: Vec<Rule> = Vec::new();
    for rule in level {
        match whole
            .iter_mut()
            .rev()
            .take(40)
            .find(|r| (r.at - rule.at).abs() < 1.5 && rule.from <= r.to + 3.0 && rule.to >= r.from - 3.0)
        {
            Some(r) => (r.from, r.to) = (r.from.min(rule.from), r.to.max(rule.to)),
            None => whole.push(rule),
        }
    }
    let band = |line: &Line| {
        let (first, last) = (&line.pieces[0], &line.pieces[line.pieces.len() - 1]);
        let middle = first.y - 0.25 * first.size;
        let covers = |r: &&Rule| r.from <= first.x0 + 2.0 && r.to >= last.x1 - 2.0;
        let split = whole.partition_point(|r| r.at < middle);
        let top = whole[..split].iter().rev().take(60).find(covers)?;
        let bottom = whole[split..].iter().take(60).find(covers)?;
        (bottom.at - top.at < 250.0).then_some((top.at, bottom.at, top.from.max(bottom.from), top.to.min(bottom.to)))
    };
    let mut out: Vec<Line> = Vec::new();
    let mut current: Option<(f64, f64, Vec<f64>)> = None;
    for line in lines {
        let Some((top, bottom, from, to)) = band(&line) else {
            current = None;
            out.push(line);
            continue;
        };
        let same = current.as_ref().is_some_and(|(t, b, _)| (t - top).abs() < 1.0 && (b - bottom).abs() < 1.0);
        if !same {
            // Only lines that go through the whole row part its cells.
            let height = bottom - top;
            let mut parts: Vec<f64> = walls
                .between(from + 3.0, to - 3.0, f64::midpoint(top, bottom))
                .filter(|w| w.from <= top + 0.2 * height && w.to >= bottom - 0.2 * height)
                .map(|w| w.at)
                .collect();
            parts.dedup_by(|a, b| (*a - *b).abs() < 3.0);
            if parts.is_empty() {
                current = None;
                out.push(line);
                continue;
            }
            let first = &line.pieces[0];
            let cells = (0..=parts.len()).map(|i| Piece {
                text: String::new(),
                x0: if i == 0 { from } else { parts[i - 1] },
                x1: parts.get(i).copied().unwrap_or(to),
                y: first.y,
                size: first.size,
            });
            out.push(Line { pieces: cells.collect(), row: true });
            current = Some((top, bottom, parts));
        }
        let (Some((_, _, parts)), Some(row)) = (&current, out.last_mut()) else { continue };
        for piece in line.pieces {
            let cell = &mut row.pieces[parts.partition_point(|x| *x < f64::midpoint(piece.x0, piece.x1))];
            if !cell.text.is_empty() {
                cell.text.push(' ');
            }
            cell.text.push_str(piece.text.trim());
        }
    }
    out
}

/// The gap between two columns of running text, if these lines have one.
fn gutter(lines: &[Line]) -> Option<f64> {
    let pieces = || lines.iter().filter(|l| !l.row).flat_map(|l| &l.pieces);
    let (left, right) = pieces().fold((f64::MAX, f64::MIN), |(l, r), p| (l.min(p.x0), r.max(p.x1)));
    let mut tried: Vec<f64> = lines
        .iter()
        .filter(|l| !l.row)
        .flat_map(|line| line.pieces.windows(2).map(|w| f64::midpoint(w[0].x1, w[1].x0)))
        .collect();
    tried.sort_by(f64::total_cmp);
    tried.dedup_by(|a, b| (*a - *b).abs() < 2.0);
    let mut best: Option<(usize, f64)> = None;
    for x in
        tried.into_iter().filter(|x| *x > left + 0.15 * (right - left) && *x < right - 0.15 * (right - left)).take(200)
    {
        let free = lines.iter().filter(|line| !line.row && line.pieces.iter().all(|p| p.x1 < x || p.x0 > x)).count();
        // Running text fills its column. The cells of a table do not.
        let full = |mine: &dyn Fn(&Piece) -> bool, from: f64, to: f64| {
            let alone = |line: &Line| {
                let mut side = line.pieces.iter().filter(|p| mine(p));
                side.next().filter(|_| side.next().is_none()).map(|p| (p.x1 - p.x0) / (to - from))
            };
            let widths: Vec<f64> = lines.iter().filter(|l| !l.row).filter_map(alone).collect();
            widths.len() >= 4 && widths.iter().filter(|w| **w > 0.72).count() * 5 >= widths.len() * 3
        };
        let left_end = pieces().filter(|p| p.x1 < x).fold(left, |m, p| m.max(p.x1));
        let right_start = pieces().filter(|p| p.x0 > x).fold(right, |m, p| m.min(p.x0));
        if free * 10 >= lines.len() * 6
            && best.is_none_or(|(n, _)| free > n)
            && full(&|p| p.x1 < x, left, left_end)
            && full(&|p| p.x0 > x, right_start, right)
        {
            best = Some((free, x));
        }
    }
    best.map(|(_, x)| x)
}

fn write(lines: Vec<Line>, out: &mut String, depth: u8) {
    let gap = if depth < 3 && lines.len() >= 5 { gutter(&lines) } else { None };
    let Some(x) = gap else { return plain(&lines, out) };
    // Lines that cross the gap, such as a heading, part the page. Between them, the left column comes first.
    let mut zone: (Vec<Line>, Vec<Line>) = (Vec::new(), Vec::new());
    let flush = |zone: &mut (Vec<Line>, Vec<Line>), out: &mut String| {
        write(std::mem::take(&mut zone.0), out, depth + 1);
        write(std::mem::take(&mut zone.1), out, depth + 1);
    };
    for line in lines {
        if line.row || line.pieces.iter().any(|p| p.x0 <= x && p.x1 >= x) {
            flush(&mut zone, out);
            plain(&[line], out);
        } else {
            let (left, right): (Vec<Piece>, Vec<Piece>) = line.pieces.into_iter().partition(|p| p.x1 < x);
            for (side, pieces) in [(&mut zone.0, left), (&mut zone.1, right)] {
                if !pieces.is_empty() {
                    side.push(Line { pieces, row: false });
                }
            }
        }
    }
    flush(&mut zone, out);
}

fn plain(lines: &[Line], out: &mut String) {
    let mut steps: Vec<f64> = lines
        .windows(2)
        .map(|w| (w[1].pieces[0].y - w[0].pieces[0].y) / w[0].pieces[0].size.max(w[1].pieces[0].size))
        .filter(|s| *s > 0.5 && *s < 4.0)
        .collect();
    steps.sort_by(f64::total_cmp);
    let usual = steps.get(steps.len() / 3).copied().unwrap_or(1.5);
    for (i, line) in lines.iter().enumerate() {
        if i > 0 && !(line.row && lines[i - 1].row) {
            let (last, first) = (&lines[i - 1].pieces[0], &line.pieces[0]);
            if first.y - last.y > 1.35 * usual * last.size.max(first.size) || line.row || lines[i - 1].row {
                out.push('\n');
            }
        }
        for (k, piece) in line.pieces.iter().enumerate() {
            if k > 0 {
                // The sign or number of a list item stands far from its text, but is no cell.
                let first = line.pieces[0].text.trim();
                let sign = k == 1
                    && !line.row
                    && (matches!(first, "•" | "-" | "–" | "▪" | "○" | "✓")
                        || (first.len() < 5 && first.ends_with(['.', ')'])));
                out.push_str(if sign { " " } else { " | " });
            }
            out.push_str(piece.text.trim());
        }
        out.push('\n');
    }
}

/// The text of a page, line by line. Columns come one after the other, cells of a table are parted by " | ".
pub fn text(marks: Vec<Mark>, rules: &[Rule]) -> String {
    let walls = Walls::new(rules);
    let lines = rows(lines(pieces(marks, &walls), &walls), rules, &walls);
    let mut out = String::new();
    write(lines, &mut out, 0);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(parts: &[&str]) -> String {
        let marks = parts.iter().enumerate().map(|(i, t)| Mark {
            text: (*t).into(),
            x0: 6.0 * i as f64,
            x1: 6.0 * (i + 1) as f64,
            y: 10.0,
            size: 10.0,
        });
        text(marks.collect(), &[]).trim().to_owned()
    }

    #[test]
    fn a_short_i_goes_behind_its_consonants() {
        assert_eq!(line(&["ि", "क", "त", "ा", "ब"]), "किताब");
        assert_eq!(line(&["ि", "स्", "थ", "ि", "त"]), "स्थिति");
        assert_eq!(line(&["क्ष", "ि", "त्र", "य"]), "क्षत्रिय");
        assert_eq!(line(&["वि", "द्या"]), "विद्या"); // already right
    }

    #[test]
    fn the_hook_goes_before_its_consonants() {
        assert_eq!(line(&["क", "म", "र्"]), "कर्म");
        assert_eq!(line(&["ि", "न", "या", "र्", "त"]), "निर्यात");
        assert_eq!(line(&["ि", "थ", "र्", "यों"]), "र्थियों");
        assert_eq!(line(&["व", "ष", "ोर्ं"]), "वर्षों");
    }

    #[test]
    fn rows_of_a_table_with_lines() {
        let mark =
            |t: &str, x: f64, y: f64| Mark { text: t.into(), x0: x, x1: x + 5.0 * t.len() as f64, y, size: 10.0 };
        let level = |y| Rule { upright: false, at: y, from: 0.0, to: 200.0 };
        let upright = |x| Rule { upright: true, at: x, from: 0.0, to: 40.0 };
        // The second cell has two lines, and the price stands between them.
        let marks =
            vec![mark("long", 60.0, 14.0), mark("9.50", 150.0, 20.0), mark("name", 60.0, 26.0), mark("1", 10.0, 20.0)];
        assert_eq!(
            text(marks, &[level(0.0), level(40.0), upright(0.0), upright(50.0), upright(140.0), upright(200.0)]),
            "1 | long name | 9.50\n"
        );
    }

    #[test]
    fn two_columns_one_after_the_other() {
        let mark = |t: &str, x: f64, y: f64| Mark { text: t.into(), x0: x, x1: x + 100.0, y, size: 10.0 };
        let marks = (0..6)
            .flat_map(|i| {
                [
                    mark(&format!("left {i}"), 0.0, 12.0 * f64::from(i)),
                    mark(&format!("right {i}"), 130.0, 12.0 * f64::from(i)),
                ]
            })
            .collect();
        let out = text(marks, &[]);
        assert!(out.find("left 5") < out.find("right 0"), "{out}");
    }
}
