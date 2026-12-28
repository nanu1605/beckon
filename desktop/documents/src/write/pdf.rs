//! PDF files for `create.document` (action 20), with English and Hindi.
//!
//! First everything gets its place, page by page. Then it is drawn, because only then the number of pages is known.

use super::docx::is_number;
use super::shape::{Fonts, Line, Shaped};
use super::{Block, Document, Refused, Span, clean, is_devanagari, share, source, spans};
use krilla::action::{Action, LinkAction};
use krilla::annotation::{Annotation, LinkAnnotation, Target};
use krilla::color::rgb::Color;
use krilla::destination::XyzDestination;
use krilla::geom::{PathBuilder, Point, Rect};
use krilla::metadata::Metadata;
use krilla::num::NormalizedF32;
use krilla::outline::{Outline, OutlineNode};
use krilla::page::PageSettings;
use krilla::paint::Fill;
use krilla::surface::Surface;
use krilla::tagging::{
    Artifact, ArtifactType, ContentTag, Identifier, ListNumbering, Node, SpanTag, TableHeaderScope, Tag, TagGroup,
    TagKind, TagTree,
};
use krilla::text::{Font, GlyphId, KrillaGlyph};
use std::collections::HashSet;
use std::num::NonZeroU16;

/// A4 in points.
const PAGE: (f32, f32) = (595.28, 841.89);
const SIDE: f32 = 62.0;
const TOP: f32 = 60.0;
const BOTTOM: f32 = PAGE.1 - 64.0;
const WIDTH: f32 = PAGE.0 - 2.0 * SIDE;
const TEXT: f32 = 10.5;
/// Hindi has signs above and below its letters, so its lines need more room than English ones.
const LINE: f32 = 1.55;
/// More than anybody reads. It also ends what would go on for ever.
const PAGES: usize = 400;
/// Between the text of a cell and its border.
const PAD: f32 = 5.0;

const INK: [u8; 3] = [0x1F, 0x29, 0x37];
const DARK: [u8; 3] = [0x1F, 0x2A, 0x44];
const GREY: [u8; 3] = [0x6B, 0x72, 0x80];
const BLUE: [u8; 3] = [0x05, 0x63, 0xC1];
const RULE: [u8; 3] = [0xB8, 0xC0, 0xCC];
const SHADE: [u8; 3] = [0xE8, 0xEC, 0xF4];

fn too_long() -> Refused {
    Refused(format!("The document would have more than {PAGES} pages."))
}

fn paint([red, green, blue]: [u8; 3]) -> krilla::paint::Paint {
    Color::new(red, green, blue).into()
}

/// One thing on a page. `part` is the part of the document that it belongs to, or none for a border.
enum Item {
    Text { x: f32, y: f32, size: f32, color: [u8; 3], text: usize, line: Line, part: usize },
    Box { x: f32, y: f32, width: f32, height: f32, color: [u8; 3] },
}

/// A part of the document, such as a paragraph or a cell. They form a tree, which screen readers and other programs read.
struct Part {
    kind: TagKind,
    parent: usize,
    children: Vec<Child>,
}

enum Child {
    Part(usize),
    Drawn(Identifier),
}

/// What all rows of a table have in common.
struct Columns {
    widths: Vec<f32>,
    /// The columns of numbers, which stand at the right.
    right: Vec<bool>,
    size: f32,
}

impl Columns {
    /// How wide the text of a cell may be, in font heights.
    fn room(&self, i: usize) -> f32 {
        (self.widths[i] - 2.0 * PAD) / self.size
    }
}

struct Layout {
    fonts: Fonts,
    texts: Vec<Shaped>,
    pages: Vec<Vec<Item>>,
    parts: Vec<Part>,
    /// Headings with their page and place, for the list beside the document.
    marks: Vec<(String, usize, f32)>,
    y: f32,
}

impl Layout {
    fn part(&mut self, kind: impl Into<TagKind>, parent: usize) -> usize {
        self.parts.push(Part { kind: kind.into(), parent, children: Vec::new() });
        let new = self.parts.len() - 1;
        if new > 0 {
            self.parts[parent].children.push(Child::Part(new));
        }
        new
    }

    fn shape(&mut self, all: &[Span]) -> Result<usize, Refused> {
        let shaped = self.fonts.shape(all).map_err(|c| Refused(format!("A PDF can only hold English and Hindi here, and this text has the letter {c}. A Word document can hold it.")))?;
        self.texts.push(shaped);
        Ok(self.texts.len() - 1)
    }

    fn put(&mut self, item: Item) {
        if let Some(page) = self.pages.last_mut() {
            page.push(item);
        }
    }

    fn new_page(&mut self) {
        self.pages.push(Vec::new());
        self.y = TOP;
    }

    /// Goes to the next page if this height does not fit any more.
    fn need(&mut self, height: f32) {
        if self.y + height > BOTTOM && self.y > TOP {
            self.new_page();
        }
    }

    /// Text from this place on, over as many pages as it takes.
    fn text(&mut self, all: &[Span], x: f32, size: f32, color: [u8; 3], part: usize) -> Result<(), Refused> {
        let text = self.shape(all)?;
        let lines = self.texts[text].lines((PAGE.0 - SIDE - x) / size);
        let height = size * if size > 13.0 { 1.35 } else { LINE };
        let count = lines.len();
        for (i, line) in lines.into_iter().enumerate() {
            if self.pages.len() > PAGES {
                return Err(too_long());
            }
            // No single line of a paragraph is left alone at the end or at the start of a page.
            self.need(if count > 1 && (i == 0 || i + 2 == count) { 2.0 * height } else { height });
            self.put(Item::Text { x, y: self.y + 0.76 * height, size, color, text, line, part });
            self.y += height;
        }
        Ok(())
    }

    fn list(&mut self, items: &[String], numbered: bool, sources: bool) -> Result<(), Refused> {
        let list = self.part(Tag::L(if numbered { ListNumbering::Decimal } else { ListNumbering::Disc }), 0);
        for (i, item) in items.iter().enumerate() {
            self.need(TEXT * LINE);
            let one = self.part(Tag::LI, list);
            let (label, body) = (self.part(Tag::Lbl, one), self.part(Tag::LBody, one));
            let (page, y) = (self.pages.len(), self.y);
            let sign = self.shape(&spans(&if numbered { format!("{}.", i + 1) } else { "•".into() }))?;
            let line = self.texts[sign].lines(9.0).remove(0);
            let width = line.width * TEXT;
            self.put(Item::Text {
                x: SIDE + 18.0 - width,
                y: y + 0.76 * TEXT * LINE,
                size: TEXT,
                color: INK,
                text: sign,
                line,
                part: label,
            });
            if sources {
                let (name, link) = source(item);
                self.text(
                    &[Span { text: clean(&name), bold: false, link: link.clone() }],
                    SIDE + 26.0,
                    TEXT,
                    INK,
                    body,
                )?;
                if let Some(link) = link.filter(|l| *l != name) {
                    self.text(&[Span { text: link, bold: false, link: None }], SIDE + 26.0, 8.5, GREY, body)?;
                }
            } else {
                self.text(&spans(item.trim()), SIDE + 26.0, TEXT, INK, body)?;
            }
            debug_assert!(self.pages.len() > page || self.y > y);
            self.y += 2.5;
        }
        self.y += 6.0;
        Ok(())
    }

    fn table(&mut self, rows: &[Vec<String>]) -> Result<(), Refused> {
        let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
        if columns == 0 {
            return Ok(());
        }
        // Many columns only fit in small letters.
        let size = match columns {
            0..=6 => 9.5,
            7..=9 => 8.0,
            10..=14 => 6.5,
            _ => {
                return Err(Refused("A PDF page has room for at most 14 columns. An Excel file can hold more.".into()));
            }
        };
        let right: Vec<bool> = (0..columns)
            .map(|i| {
                rows.iter().skip(1).filter_map(|r| r.get(i)).any(|c| is_number(c))
                    && rows.iter().skip(1).filter_map(|r| r.get(i)).all(|c| c.trim().is_empty() || is_number(c))
            })
            .collect();
        let mut cells: Vec<Vec<usize>> = Vec::with_capacity(rows.len());
        for (n, row) in rows.iter().enumerate() {
            let mut line = Vec::with_capacity(columns);
            for i in 0..columns {
                let mut all = spans(row.get(i).map_or("", |c| c.trim()));
                all.iter_mut().for_each(|s| s.bold |= n == 0);
                line.push(self.shape(&all)?);
            }
            cells.push(line);
        }
        let table = Columns { widths: self.widths(&cells, columns, size), right, size };
        let height = size * LINE;
        let whole = self.part(Tag::Table, 0);
        let (head, body) = (self.part(Tag::THead, whole), self.part(Tag::TBody, whole));
        self.need(2.0 * (height + 2.0 * PAD));
        for (n, row) in cells.iter().enumerate() {
            let mut lines: Vec<std::vec::IntoIter<Line>> =
                row.iter().enumerate().map(|(i, text)| self.texts[*text].lines(table.room(i)).into_iter()).collect();
            let part = self.part(Tag::TR, if n == 0 { head } else { body });
            let parts: Vec<usize> =
                (0..columns)
                    .map(|_| {
                        if n == 0 {
                            self.part(Tag::TH(TableHeaderScope::Column), part)
                        } else {
                            self.part(Tag::TD, part)
                        }
                    })
                    .collect();
            let whole = lines.iter().map(ExactSizeIterator::len).max().unwrap_or(1) as f32 * height + 2.0 * PAD;
            // A row stays together if a page can hold it. A longer one goes on on the next page.
            if whole < BOTTOM - TOP - 60.0 && self.y + whole > BOTTOM {
                self.next_page_of_table(&cells[0], &table, n > 0);
            }
            while lines.iter().any(|l| l.len() > 0) {
                if self.pages.len() > PAGES {
                    return Err(too_long());
                }
                let room = ((BOTTOM - self.y - 2.0 * PAD) / height).floor().max(0.0) as usize;
                if room == 0 {
                    self.next_page_of_table(&cells[0], &table, n > 0);
                    continue;
                }
                let now: Vec<Vec<Line>> = lines.iter_mut().map(|l| l.by_ref().take(room).collect()).collect();
                self.row(row, now, &table, &parts, n == 0);
            }
        }
        self.y += 12.0;
        Ok(())
    }

    fn widths(&self, cells: &[Vec<usize>], columns: usize, size: f32) -> Vec<f32> {
        let wish = |i: usize, longest: bool| {
            cells
                .iter()
                .map(|row| self.texts[row[i]].widths())
                .map(|(word, all)| if longest { all } else { word })
                .fold(0.0, f32::max)
                * size
                + 2.0 * PAD
                + 0.5
        };
        let both = |longest: bool| (0..columns).map(|i| wish(i, longest).min(WIDTH * 0.7)).collect::<Vec<f32>>();
        share(&both(false), &both(true), WIDTH)
    }

    /// On each new page, the headings of the table come again. Only for the eye: nobody needs to hear them twice.
    fn next_page_of_table(&mut self, head: &[usize], table: &Columns, repeat: bool) {
        self.new_page();
        // Headings that fill the page would leave no room for the row that has to follow.
        let high =
            head.iter().enumerate().map(|(i, text)| self.texts[*text].lines(table.room(i)).len()).max().unwrap_or(0);
        if repeat && high as f32 * table.size * LINE < (BOTTOM - TOP) / 3.0 {
            let lines = head.iter().enumerate().map(|(i, text)| self.texts[*text].lines(table.room(i))).collect();
            self.row(head, lines, table, &vec![usize::MAX; head.len()], true);
        }
    }

    fn row(
        &mut self,
        texts: &[usize],
        lines: Vec<Vec<Line>>,
        Columns { widths, right, size }: &Columns,
        parts: &[usize],
        head: bool,
    ) {
        let size = *size;
        let line_height = size * LINE;
        let height = lines.iter().map(Vec::len).max().unwrap_or(1).max(1) as f32 * line_height + 2.0 * PAD;
        let (top, mut x) = (self.y, SIDE);
        if head {
            self.put(Item::Box { x, y: top, width: WIDTH, height, color: SHADE });
        }
        for (i, cell) in lines.into_iter().enumerate() {
            for (k, line) in cell.into_iter().enumerate() {
                let shift = if right[i] { (widths[i] - 2.0 * PAD - line.width * size).max(0.0) } else { 0.0 };
                self.put(Item::Text {
                    x: x + PAD + shift,
                    y: top + PAD + line_height * (k as f32 + 0.74),
                    size,
                    color: if head { DARK } else { INK },
                    text: texts[i],
                    line,
                    part: parts[i],
                });
            }
            self.put(Item::Box { x, y: top, width: 0.6, height, color: RULE });
            x += widths[i];
        }
        self.put(Item::Box { x: x - 0.6, y: top, width: 0.6, height, color: RULE });
        for y in [top, top + height - 0.6] {
            self.put(Item::Box { x: SIDE, y, width: WIDTH, height: 0.6, color: RULE });
        }
        // The lines of two rows lie on each other.
        self.y += height - 0.6;
    }

    fn block(&mut self, block: &Block, title: &str) -> Result<(), Refused> {
        match block {
            Block::Heading { text } => {
                let level = text.bytes().take_while(|b| *b == b'#').count().clamp(1, 3);
                let text = text.trim_start_matches('#').trim();
                if clean(text) == title {
                    return Ok(());
                }
                let size = [15.0, 12.5, 11.0][level - 1];
                if self.y > TOP {
                    self.y += size * 0.8;
                }
                // A heading never stands alone at the end of a page.
                self.need(size * 1.4 + 3.0 * TEXT * LINE);
                let part = self.part(
                    Tag::Hn(NonZeroU16::new(u16::try_from(level + 1).unwrap_or(2)).unwrap_or(NonZeroU16::MIN), None),
                    0,
                );
                self.marks.push((clean(text), self.pages.len() - 1, self.y));
                let mut all = spans(text);
                all.iter_mut().for_each(|s| s.bold = true);
                self.text(&all, SIDE, size, DARK, part)?;
                self.y += 3.0;
            }
            Block::Paragraph { text } => {
                for paragraph in text.split("\n\n").filter(|p| !p.trim().is_empty()) {
                    let part = self.part(Tag::P, 0);
                    self.text(&spans(paragraph.trim()), SIDE, TEXT, INK, part)?;
                    self.y += 7.0;
                }
            }
            Block::BulletList { items } => self.list(items, false, false)?,
            Block::NumberedList { items } => self.list(items, true, false)?,
            Block::Sources { items } => self.list(items, true, true)?,
            Block::Table { rows } => self.table(rows)?,
            Block::PageBreak => {
                if self.y > TOP {
                    self.new_page();
                }
            }
        }
        Ok(())
    }
}

/// Tells the file once for every glyph which letters it stands for alone.
///
/// Krilla only notes that for glyphs that come alone, and in Hindi many never do: the signs of "कि" and "र्क" would stand for
/// nothing. Programs that do not know how to read a whole group, such as Firefox, would then show nonsense when the text is
/// copied. The stream that the glyphs are drawn into here is thrown away. What krilla has learned from it stays.
fn teach(surface: &mut Surface<'_>, fonts: &[Font; 2], texts: &[Shaped]) {
    for (bold, font) in fonts.iter().enumerate() {
        let mut known = HashSet::new();
        let (mut letters, mut glyphs) = (String::new(), Vec::new());
        for shaped in texts {
            for g in shaped.all().iter().filter(|g| usize::from(g.bold) == bold && known.insert(g.id)) {
                let from = letters.len();
                letters += &shaped.text[g.own.clone()];
                glyphs.push(KrillaGlyph::new(GlyphId::new(g.id), g.advance, 0.0, 0.0, 0.0, from..letters.len(), None));
            }
        }
        let mut stream = surface.stream_builder();
        let mut nowhere = stream.surface();
        nowhere.draw_glyphs(Point::from_xy(0.0, 0.0), &glyphs, font.clone(), &letters, 1.0, false);
        nowhere.finish();
        drop(stream.finish());
    }
}

/// Draws a line in one or more pieces, because bold words have a font of their own and links a color.
///
/// Where glyphs of a word stand in another order than its letters, all of them get the letters of the whole word. Then krilla
/// also writes down how the word reads, so that it can be copied and searched.
fn draw(
    surface: &mut Surface<'_>,
    fonts: &[Font; 2],
    shaped: &Shaped,
    line: &Line,
    (mut x, y): (f32, f32),
    size: f32,
    color: [u8; 3],
) {
    for piece in shaped.glyphs(line).chunk_by(|a, b| a.bold == b.bold && a.link == b.link) {
        let mut run = Vec::with_capacity(piece.len());
        for word in piece.split_inclusive(|g| &shaped.text[g.text.clone()] == " ") {
            let plain = word.chunk_by(|a, b| a.text == b.text).all(|group| {
                let in_order = group.windows(2).all(|w| w[0].own.start < w[1].own.start);
                // A sign above or below its letter takes the pen back. Chrome takes the way forward again for a space.
                in_order && !group.last().is_some_and(|g| group.len() > 1 && g.advance == 0.0 && g.dx != 0.0)
            });
            let letters = word[0].text.start..word[word.len() - 1].text.end;
            run.extend(word.iter().map(|g| {
                let own = if plain { g.own.clone() } else { letters.clone() };
                KrillaGlyph::new(GlyphId::new(g.id), g.advance, g.dx, g.dy, 0.0, own, None)
            }));
        }
        surface.set_fill(Some(Fill {
            paint: paint(if piece[0].link.is_some() { BLUE } else { color }),
            opacity: NormalizedF32::ONE,
            ..Fill::default()
        }));
        surface.draw_glyphs(
            Point::from_xy(x, y),
            &run,
            fonts[usize::from(piece[0].bold)].clone(),
            &shaped.text,
            size,
            false,
        );
        x += piece.iter().map(|g| g.advance).sum::<f32>() * size;
    }
}

pub fn write(document: &Document) -> Result<Vec<u8>, Refused> {
    let broken = || Refused("The font of the app cannot be read.".into());
    let fonts = Fonts::new(crate::FONT, crate::FONT_BOLD).ok_or_else(broken)?;
    let faces = [
        Font::new(crate::FONT.into(), 0).ok_or_else(broken)?,
        Font::new(crate::FONT_BOLD.into(), 0).ok_or_else(broken)?,
    ];
    let title = clean(document.title.trim());
    let mut layout =
        Layout { fonts, texts: Vec::new(), pages: vec![Vec::new()], parts: Vec::new(), marks: Vec::new(), y: TOP };
    layout.part(Tag::Part, 0);
    if !title.is_empty() {
        let part = layout.part(Tag::Hn(NonZeroU16::MIN, None), 0);
        layout.text(&[Span { text: title.clone(), bold: true, link: None }], SIDE, 21.0, DARK, part)?;
        layout.y += 9.0;
    }
    for block in &document.blocks {
        layout.block(block, &title)?;
    }
    if layout.pages.len() > 1 && layout.pages.last().is_some_and(Vec::is_empty) {
        layout.pages.pop();
    }

    let Layout { fonts, texts, pages, mut parts, marks, .. } = layout;
    let mut file = krilla::Document::new();
    let count = pages.len();
    for (n, items) in pages.into_iter().enumerate() {
        let settings = PageSettings::from_wh(PAGE.0, PAGE.1).ok_or_else(broken)?;
        let mut page = file.start_page_with(settings);
        let mut links: Vec<(Rect, String, usize)> = Vec::new();
        let mut surface = page.surface();
        if n == 0 {
            teach(&mut surface, &faces, &texts);
        }
        for item in &items {
            match item {
                Item::Box { x, y, width, height, color } => {
                    let Some(rect) = Rect::from_xywh(*x, *y, *width, *height) else { continue };
                    let mut path = PathBuilder::new();
                    path.push_rect(rect);
                    let Some(path) = path.finish() else { continue };
                    surface.start_tagged(ContentTag::Artifact(Artifact::with_kind(ArtifactType::Layout)));
                    surface.set_fill(Some(Fill {
                        paint: paint(*color),
                        opacity: NormalizedF32::ONE,
                        ..Fill::default()
                    }));
                    surface.draw_path(&path);
                    surface.end_tagged();
                }
                Item::Text { x, y, size, color, text, line, part } => {
                    let shaped = &texts[*text];
                    let glyphs = shaped.glyphs(line);
                    if glyphs.is_empty() {
                        continue;
                    }
                    let artifact = *part == usize::MAX;
                    let name = surface.start_tagged(if artifact {
                        ContentTag::Artifact(Artifact::with_kind(ArtifactType::Header))
                    } else {
                        ContentTag::Span(SpanTag::empty())
                    });
                    draw(&mut surface, &faces, shaped, line, (*x, *y), *size, *color);
                    surface.end_tagged();
                    if let Some(part) = parts.get_mut(*part) {
                        part.children.push(Child::Drawn(name));
                    }
                    // A link that goes over two lines gets two places to click on.
                    let mut from = *x;
                    for group in glyphs.chunk_by(|a, b| a.link == b.link) {
                        let wide = group.iter().map(|g| g.advance).sum::<f32>() * size;
                        if let Some(link) = group[0].link.filter(|_| !artifact)
                            && let Some(rect) = Rect::from_xywh(from, y - size, wide, size * 1.3)
                        {
                            links.push((rect, shaped.links[link].clone(), *part));
                        }
                        from += wide;
                    }
                }
            }
        }
        if count > 1
            && let Ok(shaped) = fonts.shape(&spans(&format!("{} / {count}", n + 1)))
        {
            let line = shaped.lines(99.0).remove(0);
            surface.start_tagged(ContentTag::Artifact(Artifact::with_kind(ArtifactType::PageNumber)));
            draw(&mut surface, &faces, &shaped, &line, ((PAGE.0 - line.width * 8.5) / 2.0, PAGE.1 - 34.0), 8.5, GREY);
            surface.end_tagged();
        }
        surface.finish();
        for (rect, link, part) in links {
            let target = Target::Action(Action::Link(LinkAction::new(link.clone())));
            let id = page.add_tagged_annotation(Annotation::new_link(LinkAnnotation::new(rect, target), Some(link)));
            parts.push(Part { kind: Tag::Link.into(), parent: part, children: vec![Child::Drawn(id)] });
            let new = parts.len() - 1;
            if let Some(part) = parts.get_mut(part) {
                part.children.push(Child::Part(new));
            }
        }
        page.finish();
    }

    // From the last part to the first, so that every part is complete before it goes into its parent.
    let mut done: Vec<Option<TagGroup>> = parts.iter().map(|_| None).collect();
    let mut tree = TagTree::new();
    for i in (0..parts.len()).rev() {
        debug_assert!(i == 0 || parts[i].parent < i);
        let mut group = TagGroup::new(parts[i].kind.clone());
        for child in std::mem::take(&mut parts[i].children) {
            match child {
                Child::Drawn(id) => group.push(Node::Leaf(id)),
                Child::Part(p) => {
                    if let Some(part) = done[p].take() {
                        group.push(Node::Group(part));
                    }
                }
            }
        }
        done[i] = Some(group);
    }
    for node in done.first_mut().and_then(Option::take).map(|g| g.children).unwrap_or_default() {
        tree.push(node);
    }
    file.set_tag_tree(tree);

    let mut outline = Outline::new();
    for (text, page, y) in marks {
        outline.push_child(OutlineNode::new(text, XyzDestination::new(page, Point::from_xy(SIDE, y))));
    }
    file.set_outline(outline);
    let (hindi, all) = texts
        .iter()
        .flat_map(|t| t.text.chars())
        .filter(|c| c.is_alphabetic())
        .fold((0, 0), |(h, a), c| (h + usize::from(is_devanagari(c)), a + 1));
    file.set_metadata(Metadata::new().title(title).language(if hindi * 2 > all { "hi-IN" } else { "en-IN" }.into()));
    file.finish().map_err(|e| Refused(format!("{e:?}")))
}
