//! PowerPoint files (.pptx).

use super::ooxml::{Package, Step, walk};
use super::{Limits, Problem, Text};

/// The text of a slide, or of the notes under it.
fn slide(xml: &str, notes: bool) -> Result<(String, bool), Problem> {
    let (mut titles, mut out, mut line) = (String::new(), String::new(), String::new());
    let (mut in_text, mut level, mut skip) = (false, 0_usize, 0_usize);
    let (mut kind, mut hidden) = (String::new(), false);
    let mut cells: Option<Vec<String>> = None;
    walk(xml, |step| match step {
        // The number of the slide, the date, and the second telling of a shape for old programs.
        Step::Open(e)
            if e.name() == "Fallback"
                || (e.name() == "fld"
                    && e.get("type").is_some_and(|t| t == "slidenum" || t.starts_with("datetime"))) =>
        {
            skip += 1
        }
        Step::Close("Fallback" | "fld") => skip = skip.saturating_sub(1),
        _ if skip > 0 => {}
        Step::Open(e) => match e.name() {
            "sld" => hidden = e.get("show").is_some_and(|v| v == "0" || v == "false"),
            "sp" => kind.clear(),
            "ph" => kind = e.get("type").unwrap_or_else(|| "body".into()),
            "t" => in_text = true,
            "br" => line.push(' '),
            "pPr" => level = e.get("lvl").and_then(|v| v.parse().ok()).unwrap_or(0),
            "tr" => cells = Some(Vec::new()),
            "tc" => {
                if let Some(cells) = &mut cells {
                    cells.push(String::new());
                }
            }
            _ => {}
        },
        Step::Close(name) => match name {
            "t" => in_text = false,
            "p" => {
                let text = std::mem::take(&mut line);
                let text = text.trim();
                if text.is_empty() || (notes && kind != "body") {
                } else if let Some(cell) = cells.as_mut().and_then(|c| c.last_mut()) {
                    if !cell.is_empty() {
                        cell.push_str(" / ");
                    }
                    cell.push_str(text);
                } else if matches!(kind.as_str(), "title" | "ctrTitle") {
                    titles.push_str(if titles.is_empty() { "" } else { " " });
                    titles.push_str(text);
                } else {
                    out += &format!(
                        "{}{text}\n",
                        if kind.is_empty() || kind == "subTitle" {
                            String::new()
                        } else {
                            "  ".repeat(level.min(8)) + "- "
                        }
                    );
                }
                level = 0;
            }
            "tr" => {
                if let Some(cells) = cells.take().filter(|c| c.iter().any(|c| !c.is_empty())) {
                    out += &cells.join(" | ");
                    out.push('\n');
                }
            }
            _ => {}
        },
        Step::Text(text) => {
            if in_text {
                line += text;
            }
        }
    })?;
    Ok((if titles.is_empty() { out } else { format!("{titles}\n{out}") }, hidden))
}

pub fn read(bytes: &[u8], limits: Limits) -> Result<Text, Problem> {
    let mut file = Package::open(bytes, limits)?;
    let main = file.main()?;
    let parts = file.relations(&main)?;
    let show = file.part(&main)?.ok_or(Problem::Damaged)?;
    let mut order = Vec::new();
    walk(&show, |step| {
        if let Step::Open(e) = step
            && e.name() == "sldId"
        {
            // It has two attributes that end in "id": its own number, and the one that names the part, "r:id".
            order.extend(e.all("id").into_iter().filter_map(|id| parts.get(&id)).map(|(_, place)| place.clone()));
        }
    })?;
    let mut out = Text { parts: order.len(), ..Text::default() };
    for (i, place) in order.iter().enumerate() {
        if i >= limits.pages {
            out.cut = true;
            break;
        }
        let Some(xml) = file.part(place)? else { continue };
        let (text, hidden) = slide(&xml, false)?;
        out.text += &format!("## Slide {}{}: {}\n", i + 1, if hidden { " (hidden)" } else { "" }, text.trim());
        let notes = file.relations(place)?.into_values().find(|(kind, _)| kind == "notesSlide");
        if let Some((_, place)) = notes
            && let Some(xml) = file.part(&place)?
        {
            let text = slide(&xml, true)?.0;
            if !text.trim().is_empty() {
                out.text += &format!("Notes: {}\n", text.replace("- ", "").trim().replace('\n', " "));
            }
        }
        out.text.push('\n');
    }
    Ok(out)
}
