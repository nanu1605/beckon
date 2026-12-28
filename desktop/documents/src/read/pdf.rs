//! PDF files with a text layer.

use super::lines::{self, Mark, Rule};
use super::{Limits, Problem, Text};
use hayro_interpret::font::{Glyph, GlyphRun, OutlineGlyph};
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::hayro_syntax::object::{Dict, String as PdfString};
use hayro_interpret::hayro_syntax::{LoadPdfError, Pdf};
use hayro_interpret::kurbo::{Affine, BezPath, PathEl, Point, Rect};
use hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps, InterpreterCache,
    InterpreterSettings, SoftMask, interpret_page,
};
use skrifa::{FontRef, MetadataProvider};
use std::collections::HashMap;
use std::sync::Arc;

/// What is known about the fonts of the file.
#[derive(Default)]
struct Letters {
    /// Some files do not say which letters their glyphs are. Then the fonts in them often do.
    letters: HashMap<u128, HashMap<u32, char>>,
    /// Whether a font is one from before Unicode.
    old: HashMap<u128, bool>,
}

impl Letters {
    fn is_old(&mut self, glyph: &OutlineGlyph) -> bool {
        *self.old.entry(glyph.identifier().font_key()).or_insert_with(|| {
            glyph.font_data().and_then(|f| f.postscript_name).is_some_and(|name| super::is_old_hindi(&name))
        })
    }

    fn of(&mut self, glyph: &OutlineGlyph) -> Option<char> {
        let font = glyph.font_data()?;
        let letters = self.letters.entry(font.cache_key).or_insert_with(|| {
            let mut letters = HashMap::new();
            if let Ok(font) = FontRef::new(font.data.as_ref().as_ref()) {
                for (letter, glyph) in font.charmap().mappings() {
                    if let Some(letter) = char::from_u32(letter) {
                        letters.entry(glyph.to_u32()).or_insert(letter);
                    }
                }
            }
            letters
        });
        letters.get(&glyph.glyph_id().to_u32()).copied()
    }
}

/// What a page draws, as far as it matters for its text.
struct Page<'l> {
    letters: &'l mut Letters,
    /// The letters in each of the four directions, turned so that they run to the right.
    marks: [Vec<Mark>; 4],
    /// The lines of tables, turned in the same way.
    rules: [Vec<Rule>; 4],
    /// Parts that say how they read. The letters inside only show where the text stands.
    spans: Vec<Option<(String, usize, Option<Mark>)>>,
    known: usize,
    unknown: usize,
    /// Letters in a font from before Unicode.
    old: usize,
    /// How much of the page is covered by its largest picture.
    picture: f64,
    size: (f64, f64),
}

/// Turns a point so that text of this direction runs to the right.
fn turned(p: Point, turn: usize) -> (f64, f64) {
    match turn {
        0 => (p.x, p.y),
        1 => (p.y, -p.x),
        2 => (-p.x, -p.y),
        _ => (-p.y, p.x),
    }
}

/// The strings of a PDF are UTF-16 or UTF-8 with a mark, or an old code page that is nearly Latin-1.
fn string(bytes: &[u8]) -> String {
    super::text::decode(bytes, encoding_rs::WINDOWS_1252).unwrap_or_default()
}

/// Letters as everybody writes them. The ones of picture fonts are signs before list items.
fn readable(text: String) -> String {
    let odd =
        |c: char| matches!(c, '\u{0958}'..='\u{095F}' | '\u{FB00}'..='\u{FB06}' | '\u{E000}'..='\u{F8FF}' | '\u{00AD}');
    if !text.contains(odd) {
        return text;
    }
    let mut out = String::with_capacity(text.len() + 4);
    for c in text.chars() {
        match c {
            // "ड़" can be one letter or two. In its usual form (NFC), Unicode writes two.
            '\u{0958}'..='\u{095F}' => {
                out.push(['क', 'ख', 'ग', 'ज', 'ड', 'ढ', 'फ', 'य'][c as usize - 0x0958]);
                out.push('\u{093C}');
            }
            '\u{FB00}'..='\u{FB06}' => out += ["ff", "fi", "fl", "ffi", "ffl", "st", "st"][c as usize - 0xFB00],
            '\u{E000}'..='\u{F8FF}' => out.push('•'),
            '\u{00AD}' => {}
            c => out.push(c),
        }
    }
    out
}

impl<'a> Device<'a> for Page<'_> {
    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, mode: &DrawMode) {
        // Text with a rim is drawn twice.
        if matches!(mode, DrawMode::Stroke(_)) && self.known > 0 {
            return;
        }
        for glyph in run.glyphs() {
            if let Glyph::Outline(g) = &**glyph
                && self.letters.is_old(g)
            {
                self.old += 1;
                continue;
            }
            let text = match glyph.as_unicode() {
                Some(BfString::Char(c)) => c.to_string(),
                Some(BfString::String(s)) => s,
                None => match &**glyph {
                    Glyph::Outline(g) => self.letters.of(g).unwrap_or('\u{FFFD}'),
                    // Old TeX files draw their letters as pictures and only keep the usual numbers.
                    Glyph::Type3(g) => {
                        u8::try_from(g.char_code()).ok().filter(u8::is_ascii_graphic).map_or('\u{FFFD}', char::from)
                    }
                }
                .to_string(),
            };
            let place = props.transform * glyph.transform();
            let width = match &**glyph {
                Glyph::Outline(g) => g.advance_width(),
                Glyph::Type3(g) => g.advance_width(),
            };
            let start = place * Point::ZERO;
            let along = place * Point::new(1000.0, 0.0) - start;
            let turn = if along.x.abs() >= along.y.abs() {
                if along.x >= 0.0 { 0 } else { 2 }
            } else if along.y >= 0.0 {
                1
            } else {
                3
            };
            let ((x0, y), (x1, _)) =
                (turned(start, turn), turned(start + along * f64::from(width.unwrap_or(0.0)) / 1000.0, turn));
            let size = (place * Point::new(0.0, 1000.0) - start).hypot().min(2000.0);
            if text.contains('\u{FFFD}') || text.chars().all(char::is_control) {
                self.unknown += 1
            } else {
                self.known += 1
            }
            let mark = Mark { text: readable(text), x0: x0.min(x1), x1: x0.max(x1), y, size };
            if let Some((_, direction, all)) = self.spans.iter_mut().find_map(Option::as_mut) {
                *direction = turn;
                match all {
                    Some(all) => {
                        (all.x0, all.x1, all.size) = (all.x0.min(mark.x0), all.x1.max(mark.x1), all.size.max(mark.size))
                    }
                    None => *all = Some(mark),
                }
            } else {
                self.marks[turn].push(mark);
            }
        }
    }

    fn begin_marked_content(&mut self, _: &[u8], properties: Option<&Dict<'_>>) {
        let says = properties.and_then(|d| d.get::<PdfString<'_>>(b"ActualText")).map(|s| string(s.as_bytes()));
        self.spans.push(says.map(|text| (text, 0, None)));
    }

    fn end_marked_content(&mut self) {
        if let Some(Some((text, turn, Some(place)))) = self.spans.pop() {
            self.marks[turn].push(Mark { text: readable(text), ..place });
        }
    }

    fn draw_path(&mut self, path: &BezPath, props: DrawProps<'a>, mode: &DrawMode) {
        if self.rules[0].len() > 20_000 {
            return;
        }
        let mut add = |a: Point, b: Point| {
            for (turn, rules) in self.rules.iter_mut().enumerate() {
                let ((ax, ay), (bx, by)) = (turned(a, turn), turned(b, turn));
                if (ax - bx).abs() < 1.0 && (ay - by).abs() > 6.0 {
                    rules.push(Rule { upright: true, at: f64::midpoint(ax, bx), from: ay.min(by), to: ay.max(by) });
                } else if (ay - by).abs() < 1.0 && (ax - bx).abs() > 6.0 {
                    rules.push(Rule { upright: false, at: f64::midpoint(ay, by), from: ax.min(bx), to: ax.max(bx) });
                }
            }
        };
        if matches!(mode, DrawMode::Fill(_)) {
            // A line is often a very thin box that is filled.
            let mut around: Option<Rect> = None;
            let mut finish = |around: Option<Rect>| {
                if let Some(r) = around
                    && r.width().min(r.height()) < 2.5
                {
                    let (a, b) = if r.width() > r.height() {
                        (Point::new(r.x0, r.center().y), Point::new(r.x1, r.center().y))
                    } else {
                        (Point::new(r.center().x, r.y0), Point::new(r.center().x, r.y1))
                    };
                    add(a, b);
                }
            };
            for step in path {
                if let PathEl::MoveTo(_) = step {
                    finish(around.take());
                }
                if let Some(p) = step.end_point().map(|p| props.transform * p) {
                    around = Some(around.map_or(Rect::from_points(p, p), |r| r.union_pt(p)));
                }
            }
            finish(around);
        } else {
            let (mut start, mut last) = (Point::ZERO, Point::ZERO);
            for step in path {
                match step {
                    PathEl::MoveTo(p) => (start, last) = (props.transform * p, props.transform * p),
                    PathEl::LineTo(p) => {
                        let p = props.transform * p;
                        add(last, p);
                        last = p;
                    }
                    PathEl::ClosePath => {
                        add(last, start);
                        last = start;
                    }
                    _ => last = step.end_point().map_or(last, |p| props.transform * p),
                }
            }
        }
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        let around = props.transform.transform_rect_bbox(Rect::new(
            0.0,
            0.0,
            f64::from(image.width()),
            f64::from(image.height()),
        ));
        let seen = around.intersect(Rect::new(0.0, 0.0, self.size.0, self.size.1));
        self.picture = self.picture.max(seen.area() / (self.size.0 * self.size.1).max(1.0));
    }

    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode, _: bool, _: bool) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

pub fn read(bytes: Vec<u8>, limits: Limits, see: &mut dyn FnMut(&str)) -> Result<Text, Problem> {
    let pdf = Pdf::new(bytes)
        .map_err(|e| if matches!(e, LoadPdfError::Decryption(_)) { Problem::Locked } else { Problem::Damaged })?;
    let cache = InterpreterCache::new();
    let mut out = Text { parts: pdf.pages().len(), ..Text::default() };
    let (mut words, mut letters) = (0, Letters::default());
    for (i, page) in pdf.pages().iter().enumerate() {
        if i >= limits.pages || words > limits.words {
            out.cut = true;
            break;
        }
        let (width, height) = page.render_dimensions();
        let size = (f64::from(width), f64::from(height));
        let mut seen = Page {
            letters: &mut letters,
            marks: Default::default(),
            rules: Default::default(),
            spans: Vec::new(),
            known: 0,
            old: 0,
            unknown: 0,
            picture: 0.0,
            size,
        };
        let start = Affine::new(page.initial_transform(true).as_coeffs());
        // Nothing is drawn, but without any font for the ones that are not in the file, their letters would not come at all.
        let settings = InterpreterSettings {
            font_resolver: Arc::new(|_| Some((Arc::new(crate::FONT), 0))),
            ..InterpreterSettings::default()
        };
        let mut context =
            Context::new(start, Rect::new(0.0, 0.0, seen.size.0, seen.size.1), &cache, pdf.xref(), settings);
        interpret_page(page, &mut context, &mut seen);
        let letters = seen.known + seen.unknown;
        // A scan often carries a few words, such as the name of the app that made it.
        out.old_hindi |= seen.old > 0;
        if (letters < 60 && (seen.picture > 0.5 || seen.old > 0)) || seen.unknown * 5 > letters * 2 {
            out.unreadable.push(i + 1);
        }
        let mut page = format!("[Page {}]\n", i + 1);
        if seen.unknown * 5 <= letters * 2 {
            for (marks, rules) in seen.marks.into_iter().zip(&seen.rules) {
                page += &lines::text(marks, rules);
            }
        }
        page.push('\n');
        words += page.split_whitespace().count();
        see(&page);
        out.text += &page;
    }
    match out.unreadable.len() == out.parts.min(limits.pages) {
        true if out.old_hindi => Err(Problem::OldHindi),
        true => Err(Problem::NoText),
        false => Ok(out),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_as_everybody_writes_them() {
        assert_eq!(readable("\u{095C}".into()), "ड़");
        assert_eq!(readable("o\u{FB03}ce".into()), "office");
        assert_eq!(readable("\u{F0B7}".into()), "•");
    }
}
