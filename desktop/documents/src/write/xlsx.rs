//! Excel files for `create.spreadsheet` (action 19).

use super::calc::{Cells, Value, cell, refuse};
use super::{Refused, clean, is_devanagari};
use rust_xlsxwriter::{
    ConditionalFormatCell, ConditionalFormatCellRule, DocProperties, ExcelDateTime, Format, FormatAlign, FormatBorder,
    Formula, Workbook, Worksheet,
};
use serde::Deserialize;
use std::collections::HashSet;

/// `create.spreadsheet`, as the action list describes it.
#[derive(Debug, Deserialize)]
pub struct Book {
    pub title: String,
    pub sheets: Vec<Sheet>,
}

#[derive(Debug, Deserialize)]
pub struct Sheet {
    pub name: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    #[serde(default)]
    pub formulas: Vec<Cell>,
    #[serde(default)]
    pub number_formats: Vec<String>,
    #[serde(default)]
    pub totals_row: Vec<String>,
    #[serde(default)]
    pub frozen_header: bool,
}

#[derive(Debug, Deserialize)]
pub struct Cell {
    pub cell: String,
    pub formula: String,
}

/// The patterns that group like 12,50,000 instead of 1,250,000: for a crore and more, and for a lakh and more.
///
/// Excel groups in this way by itself only if Windows is set to India. The usual pattern with conditions in it,
/// "[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0", drops the minus of numbers below zero. So the cells keep a plain
/// pattern, which is right everywhere, and these come on top of it as conditional formatting.
fn indian(format: &str) -> Option<[String; 2]> {
    let mine = format.contains("#,##0") && !format.contains([';', '[', '%', '$', '€', '£', '¥']);
    mine.then(|| [format.replacen("#,##0", "##\\,##\\,##\\,##0", 1), format.replacen("#,##0", "##\\,##\\,##0", 1)])
}

/// A pattern of Excel, if it is one. A wrong one, such as "0.00 kg", would make Excel offer to repair the whole file.
fn pattern(format: &str) -> Option<String> {
    let format = format.trim();
    let mut out = String::new();
    let mut signs = format.chars().peekable();
    let mut word = String::new();
    // Letters only have a meaning in dates and times. Everything else has to stand in quotation marks.
    let known = |word: &str| {
        matches!(
            word.to_ascii_lowercase().as_str(),
            "" | "general"
                | "d"
                | "dd"
                | "ddd"
                | "dddd"
                | "m"
                | "mm"
                | "mmm"
                | "mmmm"
                | "yy"
                | "yyyy"
                | "h"
                | "hh"
                | "s"
                | "ss"
                | "am"
                | "pm"
                | "a"
                | "p"
        )
    };
    while let Some(c) = signs.next() {
        if c.is_ascii_alphabetic() {
            // "ddmmyyyy" is three words.
            if word.chars().last().is_some_and(|l| !l.eq_ignore_ascii_case(&c))
                && known(&word)
                && !"general".starts_with(&word.to_ascii_lowercase())
            {
                word.clear();
            }
            word.push(c);
            out.push(c);
            continue;
        }
        known(&std::mem::take(&mut word)).then_some(())?;
        match c {
            '"' => {
                out.push('"');
                loop {
                    let inside = signs.next()?;
                    out.push(inside);
                    if inside == '"' {
                        break;
                    }
                }
            }
            '\\' | '_' | '*' => out.extend([c, signs.next()?]),
            '[' => {
                let inside: String = signs.by_ref().take_while(|c| *c != ']').collect();
                let fine = inside.starts_with(['$', '<', '>', '='])
                    || matches!(
                        inside.to_ascii_lowercase().as_str(),
                        "h" | "hh" | "m" | "mm" | "s" | "ss" | "red" | "blue" | "green" | "black"
                    );
                fine.then_some(())?;
                out += &format!("[{inside}]");
            }
            '₹' => out += "\"₹\"",
            '0'..='9'
            | '#'
            | '?'
            | ','
            | '.'
            | '%'
            | '-'
            | '+'
            | '('
            | ')'
            | '/'
            | ':'
            | ';'
            | ' '
            | '$'
            | '€'
            | '£'
            | '@' => out.push(c),
            _ => return None,
        }
    }
    (known(&word) && !out.is_empty() && out.matches(';').count() < 4 && out.len() < 200).then_some(out)
}

enum Kind {
    Empty,
    Number(f64),
    Date(ExcelDateTime, bool),
    Text(String),
}

fn kind(text: &str, format: &str) -> Kind {
    let text = text.trim();
    if text.is_empty() {
        return Kind::Empty;
    }
    let shape: String = text.chars().map(|c| if c.is_ascii_digit() { '9' } else { c }).collect();
    if matches!(
        shape.as_str(),
        "9999-99-99" | "9999-99-99T99:99" | "9999-99-99 99:99" | "9999-99-99T99:99:99" | "9999-99-99 99:99:99"
    ) && let Ok(date) = ExcelDateTime::parse_from_str(&text.replace(' ', "T"))
    {
        return Kind::Date(date, text.len() > 10);
    }
    let bare: String = text.chars().filter(|c| !matches!(c, ',' | '₹' | ' ')).collect();
    let (bare, percent) = bare.strip_suffix('%').map_or((bare.as_str(), false), |b| (b, true));
    let digits = bare.trim_start_matches('-');
    // 007 is a code, and a phone number is nothing to calculate with. Excel only keeps fifteen digits.
    let code = digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0.")
        || digits.len() > if format.is_empty() { 9 } else { 15 } && !digits.contains('.');
    if !code
        && digits.starts_with(|c: char| c.is_ascii_digit())
        && digits.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        && let Ok(n) = bare.parse::<f64>()
    {
        return Kind::Number(if percent { n / 100.0 } else { n });
    }
    Kind::Text(text.to_owned())
}

/// A name that Excel takes: not too long, without some signs, and not twice.
fn sheet_name(name: &str, used: &mut HashSet<String>) -> String {
    let name: String = clean(name)
        .chars()
        .map(|c| if matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\') { ' ' } else { c })
        .collect();
    let name = name.trim_matches(['\'', ' ']);
    let short = |s: &str, n: usize| {
        let mut left = n;
        s.chars().take_while(|c| left.checked_sub(c.len_utf16()).map(|l| left = l).is_some()).collect::<String>()
    };
    // "History" belongs to Excel itself.
    let base = if name.is_empty() || name.eq_ignore_ascii_case("history") {
        format!("Sheet {name}").trim().to_owned()
    } else {
        short(name, 31)
    };
    let mut result = base.clone();
    for i in 2.. {
        if used.insert(result.to_lowercase()) {
            break;
        }
        result = format!("{} {i}", short(&base, 27));
    }
    result
}

/// About how wide a text is in Calibri 11, in pixels. Signs above, below and beside a letter of Hindi take little room.
fn width(text: &str) -> u32 {
    let widest = text.lines().map(|line| {
        line.chars()
            .map(|c| match c {
                '\u{0900}'..='\u{0903}' | '\u{093C}' | '\u{0941}'..='\u{0948}' | '\u{094D}' => 0,
                '\u{093E}' | '\u{093F}' | '\u{0940}' | '\u{0949}'..='\u{094C}' => 5,
                'm' | 'w' | 'M' | 'W' | '%' | '@' => 12,
                'i' | 'l' | 'j' | ' ' | '.' | ',' | ':' | ';' | '\'' | '|' => 4,
                c if is_devanagari(c) => 9,
                c if c.is_uppercase() => 9,
                _ => 7,
            })
            .sum::<u32>()
    });
    widest.max().unwrap_or(0) + 14
}

pub fn write(book: &Book) -> Result<Vec<u8>, Refused> {
    let mut file = Workbook::new();
    file.set_properties(&DocProperties::new().set_title(clean(&book.title)));
    let mut names = HashSet::new();
    if book.sheets.is_empty() {
        return Err(Refused("The file has no sheet.".into()));
    }
    for sheet in &book.sheets {
        let page = file.add_worksheet();
        page.set_name(sheet_name(&sheet.name, &mut names))?;
        fill(page, sheet)?;
    }
    Ok(file.save_to_buffer()?)
}

fn fill(page: &mut Worksheet, sheet: &Sheet) -> Result<(), Refused> {
    let columns = u16::try_from(sheet.columns.len())
        .ok()
        .filter(|n| (1..=200).contains(n))
        .ok_or_else(|| Refused("A sheet needs between 1 and 200 columns.".into()))?;
    let last = u32::try_from(sheet.rows.len())
        .ok()
        .filter(|n| *n <= 100_000)
        .ok_or_else(|| Refused("A sheet can have at most 100,000 rows.".into()))?;
    let formats: Vec<String> = (0..usize::from(columns))
        .map(|i| sheet.number_formats.get(i).and_then(|f| pattern(f)).unwrap_or_default())
        .collect();
    let plain = Format::new().set_align(FormatAlign::Top);
    let head = Format::new()
        .set_bold()
        .set_text_wrap()
        .set_align(FormatAlign::VerticalCenter)
        .set_background_color("#E8ECF4")
        .set_border_bottom(FormatBorder::Thin);
    let in_column = |i: u16, base: &Format| {
        let format = formats.get(usize::from(i)).map_or("", String::as_str);
        if format.is_empty() { base.clone() } else { base.clone().set_num_format(format) }
    };

    // First only in memory, so that the formulas can be worked out.
    let mut cells = Cells::default();
    let mut wide: Vec<u32> = sheet.columns.iter().map(|c| width(c) + 8).collect();
    for (i, name) in (0..).zip(&sheet.columns) {
        page.write_string_with_format(0, i, clean(name), &head)?;
        cells.values.insert((0, i), Value::Text(name.clone()));
    }
    for (row, line) in (1..).zip(&sheet.rows) {
        for (i, text) in (0..columns).zip(line) {
            let format = formats[usize::from(i)].as_str();
            let shown = match kind(text, format) {
                Kind::Empty => continue,
                Kind::Number(n) => {
                    let look = in_column(i, &plain);
                    let look = if format.is_empty() && text.trim().ends_with('%') {
                        look.set_num_format("0.##%")
                    } else {
                        look
                    };
                    page.write_number_with_format(row, i, n, &look)?;
                    cells.values.insert((row, i), Value::Number(n));
                    format!("{n:.2},,")
                }
                Kind::Date(date, time) => {
                    // The name of the month is clear everywhere: 05-06 is June in India and May in the United States.
                    let usual = if time { "dd-mmm-yyyy hh:mm" } else { "dd-mmm-yyyy" };
                    let look =
                        plain.clone().set_num_format(if format.contains(['y', 'm', 'd']) { format } else { usual });
                    page.write_datetime_with_format(row, i, &date, &look)?;
                    cells.values.insert((row, i), Value::Number(date.to_excel()));
                    usual.to_owned()
                }
                Kind::Text(text) => {
                    let text = clean(&text);
                    // "=A1" stays a text here, and with the mark also after somebody has edited the cell.
                    let mark = text.starts_with(['=', '+', '-', '@']);
                    let look = plain.clone().set_text_wrap();
                    page.write_string_with_format(row, i, &text, &if mark { look.set_quote_prefix() } else { look })?;
                    cells.values.insert((row, i), Value::Text(text.clone()));
                    text
                }
            };
            wide[usize::from(i)] = wide[usize::from(i)].max(width(&shown));
        }
    }
    for f in &sheet.formulas {
        let at = cell(&f.cell)
            .filter(|at| at.1 < columns.max(50) && at.0 <= last + 50)
            .ok_or_else(|| Refused(format!("There is no cell {}.", f.cell)))?;
        if let Some(why) = refuse(&f.formula) {
            return Err(Refused(why));
        }
        cells.formulas.insert(at, f.formula.trim().to_owned());
    }
    let total = last + 1;
    let sums: Vec<u16> = (0..columns)
        .filter(|i| {
            sheet.totals_row.iter().any(|t| t.trim().eq_ignore_ascii_case(sheet.columns[usize::from(*i)].trim()))
        })
        .collect();
    for i in &sums {
        let letters = letters(*i);
        cells.formulas.insert((total, *i), format!("=SUM({letters}2:{letters}{total})"));
    }
    let bold = Format::new().set_bold().set_border_top(FormatBorder::Thin);
    if !sums.is_empty() {
        for i in (0..columns).filter(|i| !cells.formulas.contains_key(&(total, *i))) {
            // The word stands in the language of the sheet.
            let word = if sheet.columns.iter().any(|c| c.chars().any(is_devanagari)) { "कुल" } else { "Total" };
            page.write_string_with_format(total, i, if i == 0 { word } else { "" }, &bold)?;
        }
    }
    let mut places: Vec<(u32, u16)> = cells.formulas.keys().copied().collect();
    places.sort_unstable();
    for at in places {
        let look = in_column(at.1, if at.0 == total && !sums.is_empty() { &bold } else { &plain });
        let result = match cells.value(at, 0) {
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Text(t)) => t,
            Some(Value::Bool(b)) => {
                if b {
                    "TRUE".into()
                } else {
                    "FALSE".into()
                }
            }
            // Better nothing than a wrong 0. Excel fills it in.
            Some(Value::Empty) | None => String::new(),
        };
        if let Some(wide) = wide.get_mut(usize::from(at.1)) {
            *wide =
                (*wide).max(result.parse::<f64>().map_or_else(|_| width(&result), |n| width(&format!("₹{n:.2},,"))));
        }
        page.write_formula_with_format(at.0, at.1, Formula::new(&cells.formulas[&at]).set_result(result), &look)?;
    }
    for (i, format) in (0..).zip(&formats) {
        for (pattern, size) in indian(format).into_iter().flatten().zip([10_000_000, 100_000]) {
            let look = Format::new().set_num_format(pattern);
            for rule in [
                ConditionalFormatCellRule::GreaterThanOrEqualTo(size),
                ConditionalFormatCellRule::LessThanOrEqualTo(-size),
            ] {
                page.add_conditional_format(
                    1,
                    i,
                    total,
                    i,
                    &ConditionalFormatCell::new().set_rule(rule).set_format(&look),
                )?;
            }
        }
    }
    for (i, wide) in (0..).zip(wide) {
        page.set_column_width_pixels(i, wide.clamp(64, 420))?;
    }
    if sheet.frozen_header {
        page.set_freeze_panes(1, 0)?;
    }
    // On paper: the headings on every page, and never a column on a page of its own.
    page.set_repeat_rows(0, 0)?;
    page.set_print_fit_to_pages(1, 0);
    page.set_paper_size(9);
    if columns > 6 {
        page.set_landscape();
    }
    Ok(())
}

fn letters(column: u16) -> String {
    let (mut n, mut out) = (u32::from(column) + 1, Vec::new());
    while n > 0 {
        out.push(char::from(b'A' + u8::try_from((n - 1) % 26).unwrap_or(0)));
        n = (n - 1) / 26;
    }
    out.iter().rev().collect()
}

#[cfg(test)]
mod tests {
    use super::super::calc::column;
    use super::*;

    #[test]
    fn names_of_columns() {
        for (n, name) in [(0, "A"), (25, "Z"), (26, "AA"), (701, "ZZ"), (702, "AAA"), (16_383, "XFD")] {
            assert_eq!((letters(n).as_str(), column(name)), (name, Some(n)));
        }
        assert_eq!(column("XFE"), None);
    }

    #[test]
    fn patterns_that_excel_takes() {
        for (given, taken) in [
            ("#,##0.00", "#,##0.00"),
            ("₹#,##0", "\"₹\"#,##0"),
            ("\"₹\"#,##0.00", "\"₹\"#,##0.00"),
            ("dd-mm-yyyy", "dd-mm-yyyy"),
            ("ddmmyyyy hh:mm AM/PM", "ddmmyyyy hh:mm AM/PM"),
            ("0.0%", "0.0%"),
            ("0 \"kg\"", "0 \"kg\""),
            ("[$₹-4009]#,##0;[Red]-0", "[$₹-4009]#,##0;[Red]-0"),
            ("General", "General"),
        ] {
            assert_eq!(pattern(given).as_deref(), Some(taken), "{given}");
        }
        for wrong in ["", "0.00 kg", "Rs 0", "text", "\"open", "0;0;0;0;0", "[evil]0", "INR #,##0"] {
            assert_eq!(pattern(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn what_a_cell_is() {
        assert!(matches!(kind("1250.50", ""), Kind::Number(n) if n == 1250.5));
        assert!(matches!(kind("₹1,25,000", "#,##0"), Kind::Number(n) if n == 125_000.0));
        assert!(matches!(kind("12.5%", ""), Kind::Number(n) if n == 0.125));
        assert!(matches!(kind("2026-12-25", ""), Kind::Date(_, false)));
        for text in ["007", "9876543210", "=1+1", "2026-13-45", "INV-12", "1.2.3", "+91 98", "1e5"] {
            assert!(matches!(kind(text, ""), Kind::Text(_)), "{text}");
        }
    }

    #[test]
    fn names_of_sheets() {
        let mut used = HashSet::new();
        assert_eq!(sheet_name("Sales/2026", &mut used), "Sales 2026");
        assert_eq!(sheet_name("sales 2026", &mut used), "sales 2026 2");
        assert_eq!(sheet_name("History", &mut used), "Sheet History");
        assert_eq!(sheet_name("'", &mut used), "Sheet");
        assert!(sheet_name(&"लंबा नाम ".repeat(9), &mut used).encode_utf16().count() <= 31);
    }
}
