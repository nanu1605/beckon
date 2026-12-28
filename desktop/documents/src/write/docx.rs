//! Word files for `create.document` (action 20).
//!
//! Only what a letter or a report needs, but that in the way Word itself writes it: headings are the ones of its navigation pane,
//! lists are real lists, and Hindi has a font of its own. The order of the elements is fixed by the standard (ISO 29500), and
//! Word offers to repair a file that does not keep to it.

use super::{Block, Document, Refused, Span, clean, is_devanagari, share, source, spans};
use std::fmt::Write as _;
use std::io::{Cursor, Write as _};
use zip::{ZipWriter, write::SimpleFileOptions};

/// Both are on every PC with Windows 10 or 11.
const LATIN: &str = "Calibri";
const HINDI: &str = "Nirmala UI";
const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"";
const HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The text between the margins of an A4 page, in twentieths of a point.
const WIDTH: f32 = 11_906.0 - 2.0 * 1_304.0;

#[derive(Default)]
struct Body {
    xml: String,
    links: Vec<String>,
    /// How many numbered lists there are. Each starts at 1 again.
    lists: usize,
}

impl Body {
    /// Text in runs of one script each. The mark "cs" tells Word to take the font, the size and the bold letters for Hindi.
    fn runs(&mut self, all: &[Span], bold: bool) {
        for span in all {
            let link = span.link.as_ref().map(|link| {
                self.links.push(link.clone());
                self.links.len()
            });
            if let Some(n) = link {
                let _ = write!(self.xml, "<w:hyperlink r:id=\"link{n}\" w:history=\"1\">");
            }
            let mut rest = span.text.as_str();
            while !rest.is_empty() {
                let hindi = rest.chars().find(|c| c.is_alphanumeric() || is_devanagari(*c)).is_some_and(is_devanagari);
                // Signs and spaces stay with the letters before them.
                let end = rest
                    .char_indices()
                    .find(|(_, c)| {
                        if hindi {
                            (c.is_alphanumeric() || *c == '₹') && !is_devanagari(*c)
                        } else {
                            is_devanagari(*c)
                        }
                    })
                    .map_or(rest.len(), |(at, _)| at);
                let (part, after) = rest.split_at(end);
                rest = after;
                self.xml += "<w:r><w:rPr>";
                if link.is_some() {
                    self.xml += "<w:rStyle w:val=\"Hyperlink\"/>";
                }
                if bold || span.bold {
                    self.xml += "<w:b/><w:bCs/>";
                }
                if hindi {
                    self.xml += "<w:cs/><w:lang w:bidi=\"hi-IN\"/>";
                }
                self.xml += "</w:rPr>";
                for (i, line) in part.split('\n').enumerate() {
                    if i > 0 {
                        self.xml += "<w:br/>";
                    }
                    for (k, piece) in line.split('\t').enumerate() {
                        if k > 0 {
                            self.xml += "<w:tab/>";
                        }
                        if !piece.is_empty() {
                            let _ = write!(self.xml, "<w:t xml:space=\"preserve\">{}</w:t>", escape(piece));
                        }
                    }
                }
                self.xml += "</w:r>";
            }
            if link.is_some() {
                self.xml += "</w:hyperlink>";
            }
        }
    }

    fn paragraph(&mut self, look: &str, all: &[Span]) {
        let _ = write!(self.xml, "<w:p><w:pPr>{look}</w:pPr>");
        self.runs(all, false);
        self.xml += "</w:p>";
    }

    fn table(&mut self, rows: &[Vec<String>]) -> Result<(), Refused> {
        let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
        if columns == 0 {
            return Ok(());
        }
        if columns > 60 {
            return Err(Refused("Word takes at most 63 columns in a table.".into()));
        }
        // About 115 twentieths of a point for a letter, and the margins of the cell. The signs of Hindi take no room of their own.
        let long = |text: &str| {
            text.chars()
                .filter(
                    |c| !matches!(c, '*' | '\u{0900}'..='\u{0902}' | '\u{093C}' | '\u{0941}'..='\u{0948}' | '\u{094D}'),
                )
                .count() as f32
                * 115.0
                + 240.0
        };
        let wish = |i: usize, longest: bool| {
            rows.iter()
                .filter_map(|r| r.get(i))
                .map(|c| if longest { long(c) } else { c.split_whitespace().map(long).fold(0.0, f32::max) })
                .fold(400.0, f32::max)
        };
        let both = |longest: bool| (0..columns).map(|i| wish(i, longest).min(WIDTH * 0.7)).collect::<Vec<f32>>();
        let wide: Vec<u32> = share(&both(false), &both(true), WIDTH).into_iter().map(|w| w as u32).collect();
        // What is a number in every row stands at the right.
        let right: Vec<bool> = (0..columns)
            .map(|i| {
                rows.len() > 1
                    && rows[1..].iter().filter_map(|r| r.get(i)).all(|c| c.trim().is_empty() || is_number(c))
                    && rows[1..].iter().any(|r| r.get(i).is_some_and(|c| is_number(c)))
            })
            .collect();
        let _ = write!(
            self.xml,
            "<w:tbl><w:tblPr><w:tblStyle w:val=\"TableGrid\"/><w:tblW w:w=\"5000\" w:type=\"pct\"/><w:tblLook w:val=\"0420\" w:firstRow=\"1\" w:lastRow=\"0\" w:firstColumn=\"0\" w:lastColumn=\"0\" w:noHBand=\"0\" w:noVBand=\"1\"/></w:tblPr><w:tblGrid>"
        );
        for w in &wide {
            let _ = write!(self.xml, "<w:gridCol w:w=\"{w}\"/>");
        }
        self.xml += "</w:tblGrid>";
        for (n, row) in rows.iter().enumerate() {
            // A row stays on one page, and the headings come again on the next.
            self.xml += if n == 0 {
                "<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>"
            } else {
                "<w:tr><w:trPr><w:cantSplit/></w:trPr>"
            };
            for i in 0..columns {
                let _ = write!(
                    self.xml,
                    "<w:tc><w:tcPr><w:tcW w:w=\"{}\" w:type=\"dxa\"/>{}</w:tcPr><w:p><w:pPr><w:spacing w:before=\"40\" w:after=\"40\" w:line=\"240\" w:lineRule=\"auto\"/>{}</w:pPr>",
                    wide[i],
                    if n == 0 { "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"E8ECF4\"/>" } else { "" },
                    if right[i] { "<w:jc w:val=\"right\"/>" } else { "" }
                );
                self.runs(&spans(row.get(i).map_or("", |c| c.trim())), n == 0);
                self.xml += "</w:p></w:tc>";
            }
            self.xml += "</w:tr>";
        }
        // Without a paragraph between them, two tables would become one.
        self.xml += "</w:tbl><w:p><w:pPr><w:spacing w:after=\"120\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr></w:p>";
        Ok(())
    }
}

/// "1,250.00", "₹46,200", "12.5%" and "-3", also in bold.
pub(super) fn is_number(text: &str) -> bool {
    let text = text.trim().trim_matches('*');
    text.chars().any(|c| c.is_ascii_digit())
        && text.chars().all(|c| {
            c.is_ascii_digit() || matches!(c, '.' | ',' | '-' | '+' | '%' | '₹' | '$' | '€' | '£' | ' ' | '(' | ')')
        })
        && !text.contains("--")
        && text.matches('-').count() < 2
}

fn styles() -> String {
    let fonts = format!("<w:rFonts w:ascii=\"{LATIN}\" w:hAnsi=\"{LATIN}\" w:eastAsia=\"{LATIN}\" w:cs=\"{HINDI}\"/>");
    let mut out = format!(
        "{HEAD}<w:styles {W}><w:docDefaults><w:rPrDefault><w:rPr>{fonts}<w:sz w:val=\"22\"/><w:szCs w:val=\"22\"/><w:lang w:val=\"en-IN\" w:eastAsia=\"en-US\" w:bidi=\"hi-IN\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after=\"140\" w:line=\"276\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults>"
    );
    out += "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>";
    out += "<w:style w:type=\"character\" w:default=\"1\" w:styleId=\"DefaultParagraphFont\"><w:name w:val=\"Default Paragraph Font\"/><w:uiPriority w:val=\"1\"/><w:semiHidden/><w:unhideWhenUsed/></w:style>";
    out += "<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/><w:uiPriority w:val=\"99\"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w=\"0\" w:type=\"dxa\"/><w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"108\" w:type=\"dxa\"/><w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"108\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr></w:style>";
    out += "<w:style w:type=\"numbering\" w:default=\"1\" w:styleId=\"NoList\"><w:name w:val=\"No List\"/><w:uiPriority w:val=\"99\"/><w:semiHidden/><w:unhideWhenUsed/></w:style>";
    out += "<w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:uiPriority w:val=\"10\"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after=\"240\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val=\"1F2A44\"/><w:sz w:val=\"40\"/><w:szCs w:val=\"40\"/></w:rPr></w:style>";
    // The names have to be written small. Then Word shows them in the language of the user, and in its navigation pane.
    for (level, size) in [(1, 28), (2, 24), (3, 22)] {
        let _ = write!(
            out,
            "<w:style w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:uiPriority w:val=\"9\"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before=\"280\" w:after=\"100\"/><w:outlineLvl w:val=\"{}\"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val=\"1F2A44\"/><w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/></w:rPr></w:style>",
            level - 1
        );
    }
    out += "<w:style w:type=\"paragraph\" w:styleId=\"ListParagraph\"><w:name w:val=\"List Paragraph\"/><w:basedOn w:val=\"Normal\"/><w:uiPriority w:val=\"34\"/><w:qFormat/><w:pPr><w:spacing w:after=\"60\"/><w:ind w:left=\"720\"/></w:pPr></w:style>";
    out += "<w:style w:type=\"paragraph\" w:styleId=\"Footer\"><w:name w:val=\"footer\"/><w:basedOn w:val=\"Normal\"/><w:uiPriority w:val=\"99\"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/><w:jc w:val=\"center\"/></w:pPr><w:rPr><w:color w:val=\"6B7280\"/><w:sz w:val=\"18\"/><w:szCs w:val=\"18\"/></w:rPr></w:style>";
    out += "<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/><w:uiPriority w:val=\"99\"/><w:unhideWhenUsed/><w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr></w:style>";
    out += "<w:style w:type=\"table\" w:styleId=\"TableGrid\"><w:name w:val=\"Table Grid\"/><w:basedOn w:val=\"TableNormal\"/><w:uiPriority w:val=\"39\"/><w:tblPr><w:tblBorders>";
    for side in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let _ = write!(out, "<w:{side} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"B8C0CC\"/>");
    }
    out + "</w:tblBorders></w:tblPr></w:style></w:styles>"
}

/// List 1 has bullets. Each numbered list has a number of its own, because otherwise the second would go on where the first ends.
fn numbering(lists: usize) -> String {
    let level = |kind: &str, text: &str, font: &str| {
        (0..3).map(|i| format!("<w:lvl w:ilvl=\"{i}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"{kind}\"/><w:lvlText w:val=\"{}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{}\" w:hanging=\"360\"/></w:pPr>{font}</w:lvl>", text.replace('#', &format!("%{}", i + 1)), 720 * (i + 1))).collect::<String>()
    };
    let mut out = format!("{HEAD}<w:numbering {W}>");
    let _ = write!(
        out,
        "<w:abstractNum w:abstractNumId=\"0\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{}</w:abstractNum>",
        level(
            "bullet",
            "•",
            &format!(
                "<w:rPr><w:rFonts w:ascii=\"{LATIN}\" w:hAnsi=\"{LATIN}\" w:cs=\"{LATIN}\" w:hint=\"default\"/></w:rPr>"
            )
        )
    );
    let _ = write!(
        out,
        "<w:abstractNum w:abstractNumId=\"1\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{}</w:abstractNum>",
        level("decimal", "#.", "")
    );
    out += "<w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>";
    for i in 0..lists {
        let _ = write!(
            out,
            "<w:num w:numId=\"{}\"><w:abstractNumId w:val=\"1\"/><w:lvlOverride w:ilvl=\"0\"><w:startOverride w:val=\"1\"/></w:lvlOverride></w:num>",
            i + 2
        );
    }
    out + "</w:numbering>"
}

pub fn write(document: &Document) -> Result<Vec<u8>, Refused> {
    let mut body = Body::default();
    let mut page_break = false;
    let look = |style: &str, page_break: &mut bool, more: &str| {
        format!(
            "<w:pStyle w:val=\"{style}\"/>{}{more}",
            if std::mem::take(page_break) { "<w:pageBreakBefore/>" } else { "" }
        )
    };
    let title = clean(document.title.trim());
    if !title.is_empty() {
        body.paragraph(&look("Title", &mut page_break, ""), &[Span { text: title.clone(), bold: false, link: None }]);
    }
    for block in &document.blocks {
        match block {
            // "## Costs" is a heading one step lower.
            Block::Heading { text } => {
                let level = text.bytes().take_while(|b| *b == b'#').count().clamp(1, 3);
                // The title once more as the first heading says nothing new.
                if clean(text.trim_start_matches('#').trim()) != title {
                    body.paragraph(
                        &look(&format!("Heading{level}"), &mut page_break, ""),
                        &spans(text.trim_start_matches('#').trim()),
                    );
                }
            }
            Block::Paragraph { text } => {
                for part in text.split("\n\n").filter(|p| !p.trim().is_empty()) {
                    body.paragraph(&look("Normal", &mut page_break, ""), &spans(part.trim()));
                }
            }
            Block::BulletList { items } | Block::NumberedList { items } => {
                let list = if matches!(block, Block::NumberedList { .. }) {
                    body.lists += 1;
                    body.lists + 1
                } else {
                    1
                };
                for item in items {
                    body.paragraph(&look("ListParagraph", &mut page_break, &format!("<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"{list}\"/></w:numPr><w:contextualSpacing/>")), &spans(item.trim()));
                }
            }
            Block::Table { rows } => {
                if std::mem::take(&mut page_break) {
                    body.paragraph(
                        "<w:pageBreakBefore/><w:spacing w:after=\"0\" w:line=\"20\" w:lineRule=\"exact\"/>",
                        &[],
                    );
                }
                body.table(rows)?;
            }
            Block::PageBreak => page_break = true,
            Block::Sources { items } => {
                body.lists += 1;
                let list = body.lists + 1;
                for item in items {
                    let (name, link) = source(item);
                    let mut all = vec![Span { text: clean(&name), bold: false, link: link.clone() }];
                    // The address is also written out, for a reader on paper.
                    if let Some(link) = link.filter(|l| *l != name) {
                        all.push(Span { text: format!(" ({link})"), bold: false, link: None });
                    }
                    body.paragraph(
                        &look(
                            "ListParagraph",
                            &mut page_break,
                            &format!("<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"{list}\"/></w:numPr>"),
                        ),
                        &all,
                    );
                }
            }
        }
    }
    let rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let package = "http://schemas.openxmlformats.org/package/2006";
    let word = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    let mut names = format!("{HEAD}<Relationships xmlns=\"{package}/relationships\">");
    for (id, kind) in
        [("styles", "styles"), ("numbering", "numbering"), ("settings", "settings"), ("footer1", "footer")]
    {
        let _ = write!(names, "<Relationship Id=\"{id}\" Type=\"{rels}/{kind}\" Target=\"{id}.xml\"/>");
    }
    for (i, link) in body.links.iter().enumerate() {
        let _ = write!(
            names,
            "<Relationship Id=\"link{}\" Type=\"{rels}/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>",
            i + 1,
            escape(link)
        );
    }
    names += "</Relationships>";
    let field = |name: &str| {
        format!(
            "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> {name} </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType=\"end\"/></w:r>"
        )
    };
    let parts = [
        (
            "[Content_Types].xml",
            format!(
                "{HEAD}<Types xmlns=\"{package}/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"{word}.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"{word}.styles+xml\"/><Override PartName=\"/word/numbering.xml\" ContentType=\"{word}.numbering+xml\"/><Override PartName=\"/word/settings.xml\" ContentType=\"{word}.settings+xml\"/><Override PartName=\"/word/footer1.xml\" ContentType=\"{word}.footer+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/></Types>"
            ),
        ),
        (
            "_rels/.rels",
            format!(
                "{HEAD}<Relationships xmlns=\"{package}/relationships\"><Relationship Id=\"document\" Type=\"{rels}/officeDocument\" Target=\"word/document.xml\"/><Relationship Id=\"core\" Type=\"{package}/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/></Relationships>"
            ),
        ),
        (
            "docProps/core.xml",
            format!(
                "{HEAD}<cp:coreProperties xmlns:cp=\"{package}/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{}</dc:title></cp:coreProperties>",
                escape(&title)
            ),
        ),
        (
            "word/document.xml",
            format!(
                "{HEAD}<w:document {W}><w:body>{}<w:sectPr><w:footerReference w:type=\"default\" r:id=\"footer1\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1304\" w:right=\"1304\" w:bottom=\"1304\" w:left=\"1304\" w:header=\"708\" w:footer=\"624\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>",
                body.xml
            ),
        ),
        ("word/styles.xml", styles()),
        ("word/numbering.xml", numbering(body.lists)),
        // Without the 15, Word writes "Compatibility mode" beside the name of the file.
        (
            "word/settings.xml",
            format!(
                "{HEAD}<w:settings {W}><w:zoom w:percent=\"100\"/><w:defaultTabStop w:val=\"720\"/><w:characterSpacingControl w:val=\"doNotCompress\"/><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat><w:themeFontLang w:val=\"en-IN\" w:bidi=\"hi-IN\"/></w:settings>"
            ),
        ),
        (
            "word/footer1.xml",
            format!(
                "{HEAD}<w:ftr {W}><w:p><w:pPr><w:pStyle w:val=\"Footer\"/></w:pPr>{}<w:r><w:t xml:space=\"preserve\"> / </w:t></w:r>{}</w:p></w:ftr>",
                field("PAGE"),
                field("NUMPAGES")
            ),
        ),
        ("word/_rels/document.xml.rels", names),
    ];
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, xml) in parts {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(xml.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hindi_and_english_are_parted() {
        let mut body = Body::default();
        body.runs(&spans("Total कुल: ₹5 & more"), false);
        let texts: Vec<&str> = body.xml.split("preserve\">").skip(1).map(|t| t.split('<').next().unwrap()).collect();
        assert_eq!(texts, ["Total ", "कुल: ", "₹5 &amp; more"]);
        assert_eq!(body.xml.matches("<w:cs/>").count(), 1);
    }

    #[test]
    fn what_is_a_number() {
        assert!(["1,250.00", "₹46,200", "12.5%", "-3", "(120)", "**₹5**"].into_iter().all(is_number));
        assert!(!["", "2026-12-25", "INV-1", "—", "12 kg"].into_iter().any(is_number));
    }
}
