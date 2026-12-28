//! Excel files: .xlsx, .xlsm, .xlsb and the old .xls.

use super::{Limits, Problem, Text};
use calamine::{Data, DataRef, DataType, Reader, SheetVisible, Sheets, XlsError, XlsOptions};
use std::io::Cursor;

/// Rows of cells with nothing between them that is written out: a file may put one cell in the first row and one in the last.
struct Grid<'a> {
    out: &'a mut String,
    limit: usize,
    row: Option<u32>,
    column: u32,
}

impl Grid<'_> {
    /// Adds a cell. `false` when the text is long enough.
    fn put(&mut self, (row, column): (u32, u32), text: &str) -> bool {
        if text.is_empty() {
            return true;
        }
        if self.row != Some(row) {
            if self.row.is_some() {
                self.out.push('\n');
            }
            (self.row, self.column) = (Some(row), 0);
        }
        // More than twenty empty cells in a row say nothing.
        let skipped = column.saturating_sub(self.column).min(20) as usize;
        self.out.push_str(&" | ".repeat(skipped));
        self.out.push_str(&text.replace(['\n', '\r'], " "));
        self.column = column;
        self.out.len() < self.limit
    }
}

/// The value as Excel would show it, as far as a reader needs it: dates as 2026-12-25, percent and money with their signs.
fn show(value: &impl DataType, format: &str) -> String {
    if let Some(date) = value.is_datetime().then(|| value.get_datetime()).flatten() {
        let (year, month, day, hour, minute, second, _) = date.to_ymd_hms_milli();
        let days = date.as_f64();
        let time =
            if second > 0 { format!("{hour:02}:{minute:02}:{second:02}") } else { format!("{hour:02}:{minute:02}") };
        return match (days < 1.0, days.fract() > 0.0) {
            (true, _) => time,
            (false, true) => format!("{year:04}-{month:02}-{day:02} {time}"),
            (false, false) => format!("{year:04}-{month:02}-{day:02}"),
        };
    }
    let Some(number) = value.get_float().or_else(|| value.get_int().map(|n| n as f64)) else {
        return value
            .as_string()
            .or_else(|| value.get_bool().map(|b| if b { "TRUE".into() } else { "FALSE".into() }))
            .or_else(|| value.get_error().map(ToString::to_string))
            .unwrap_or_default();
    };
    if format.contains('%') {
        return format!("{}%", plain(number * 100.0));
    }
    let money = ["₹", "Rs", "$", "€", "£", "¥"].into_iter().find(|sign| format.replace("[$-", "[").contains(sign));
    match money {
        Some(sign) => format!("{sign}{number:.2}"),
        None => plain(number),
    }
}

/// Fifteen digits, as Excel does: 0.1 + 0.2 is 0.3.
fn plain(number: f64) -> String {
    let short: f64 = format!("{number:.14e}").parse().unwrap_or(number);
    if short.abs() >= 1e21 { format!("{short:e}") } else { short.to_string() }
}

fn open(bytes: &[u8]) -> Result<Sheets<Cursor<&[u8]>>, Problem> {
    let file = Cursor::new(bytes);
    if !bytes.starts_with(b"PK") {
        if super::ooxml::is_locked(bytes) {
            return Err(Problem::Locked);
        }
        // The old format is unpacked as a whole when it is opened, so the number of cells is limited here.
        let mut options = XlsOptions::default();
        options.max_cells = 2_000_000;
        return calamine::Xls::new_with_options(file, options).map(Sheets::Xls).map_err(|e| match e {
            XlsError::Password => Problem::Locked,
            XlsError::CellLimitExceeded { .. } => Problem::TooLarge,
            _ => Problem::Damaged,
        });
    }
    if let Ok(book) = calamine::Xlsx::new(file.clone()) {
        return Ok(Sheets::Xlsx(book));
    }
    calamine::Xlsb::new(file).map(Sheets::Xlsb).map_err(|_| Problem::Damaged)
}

pub fn read(bytes: &[u8], limits: Limits) -> Result<Text, Problem> {
    let mut book = open(bytes)?;
    let sheets = book.sheets_metadata().to_vec();
    let mut out = Text { parts: sheets.len(), ..Text::default() };
    // Twelve bytes for a word are plenty. What is over the limit is cut later.
    let limit = limits.words * 24;
    for sheet in sheets {
        if out.text.len() >= limit {
            out.cut = true;
            break;
        }
        let hidden = if sheet.visible == SheetVisible::Visible { "" } else { " (hidden)" };
        out.text += &format!("## Sheet \"{}\"{hidden}\n", sheet.name);
        let mut grid = Grid { out: &mut out.text, limit, row: None, column: 0 };
        let mut whole = true;
        match &mut book {
            Sheets::Xlsx(book) => {
                let Ok(mut cells) = book.worksheet_cells_reader(&sheet.name) else { continue };
                while let Ok(Some((cell, style))) = cells.next_cell_with_style_id() {
                    let format = cells
                        .styles()
                        .get(style)
                        .and_then(|s| s.number_format.as_ref())
                        .map_or("", |f| f.format_code.as_str());
                    if *cell.get_value() != DataRef::Empty
                        && !grid.put(cell.get_position(), &show(cell.get_value(), format))
                    {
                        whole = false;
                        break;
                    }
                }
            }
            Sheets::Xlsb(book) => {
                let Ok(mut cells) = book.worksheet_cells_reader(&sheet.name) else { continue };
                while let Ok(Some(cell)) = cells.next_cell() {
                    if !grid.put(cell.get_position(), &show(cell.get_value(), "")) {
                        whole = false;
                        break;
                    }
                }
            }
            other => {
                let Ok(range) = other.worksheet_range(&sheet.name) else { continue };
                let start = range.start().unwrap_or_default();
                for (row, column, value) in range.used_cells() {
                    let at = (start.0 + u32::try_from(row).unwrap_or(0), start.1 + u32::try_from(column).unwrap_or(0));
                    if *value != Data::Empty && !grid.put(at, &show(value, "")) {
                        whole = false;
                        break;
                    }
                }
            }
        }
        out.text.push_str("\n\n");
        out.cut |= !whole;
    }
    Ok(out)
}
