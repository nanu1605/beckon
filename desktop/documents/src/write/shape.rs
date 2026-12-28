//! Turns text into glyphs and breaks it into lines, for English and Hindi in one paragraph.

use super::{Span, is_devanagari};
use harfrust::{Buffer, BufferFlags, ClusterLevel, Direction, Language, Script, ShapeOptions, ShaperFont};
use std::ops::Range;

/// The two fonts of a PDF: for the text, and for headings and bold words.
pub struct Fonts([harfrust::Font; 2]);

/// A glyph with its place. All lengths are parts of the font height, so they fit every size.
#[derive(Debug, Clone)]
pub struct Glyph {
    pub id: u32,
    /// The letters of the group that this glyph belongs to. A group is never parted: "कि" has two glyphs, but is one group.
    pub text: Range<usize>,
    /// The letters that this glyph alone stands for.
    pub own: Range<usize>,
    pub advance: f32,
    pub dx: f32,
    pub dy: f32,
    pub bold: bool,
    /// The number of the link that it belongs to.
    pub link: Option<usize>,
}

/// A paragraph, ready to be broken into lines of any width.
#[derive(Debug, Default)]
pub struct Shaped {
    pub text: String,
    pub links: Vec<String>,
    glyphs: Vec<Glyph>,
}

/// Which glyphs stand on a line, and how wide they are.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub glyphs: Range<usize>,
    pub width: f32,
}

/// Signs that the font does not have, and what stands for them. Emoji only disappear.
fn stand_in(c: char) -> Option<&'static str> {
    Some(match c {
        '→' | '➔' | '➜' | '⇒' => "->",
        '←' => "<-",
        '✓' | '✔' | '✅' | '☑' => "•",
        '✗' | '✘' | '❌' => "x",
        '●' | '■' | '▪' | '◆' | '★' | '☆' | '○' => "•",
        '\u{2010}' | '\u{2011}' => "-",
        '\u{202F}' | '\u{2009}' | '\u{200A}' | '\u{2007}' => " ",
        '\u{200B}' | '\u{FEFF}' | '\u{FE0E}' | '\u{FE0F}' | '\u{2060}' | '\u{00AD}' => "",
        '\u{2600}'..='\u{27BF}' | '\u{2B00}'..='\u{2BFF}' | '\u{1F000}'..='\u{1FAFF}' | '\u{E0000}'..='\u{E007F}' => "",
        _ => return None,
    })
}

impl Fonts {
    pub fn new(plain: &'static [u8], bold: &'static [u8]) -> Option<Self> {
        Some(Self([harfrust::Font::new(plain, 0)?, harfrust::Font::new(bold, 0)?]))
    }

    /// Glyphs for the spans of a paragraph. An error names the first letter that the fonts do not have.
    pub fn shape(&self, spans: &[Span]) -> Result<Shaped, char> {
        let mut out = Shaped::default();
        for span in spans {
            let start = out.text.len();
            for c in span.text.chars() {
                match stand_in(c) {
                    Some(other) => out.text += other,
                    None if c == '\n' => out.text.push('\n'),
                    None if c.is_whitespace() || c.is_control() => out.text.push(' '),
                    None if self.0[0].charmap().map_unicode(c).is_none() => return Err(c),
                    None => out.text.push(c),
                }
            }
            let link = span.link.as_ref().map(|link| {
                out.links.push(link.clone());
                out.links.len() - 1
            });
            // Each script goes to the font by itself. Spaces and signs stay with the letters before them.
            let mut from = start;
            while from < out.text.len() {
                let rest = &out.text[from..];
                let hindi = rest.chars().find(|c| c.is_alphanumeric() || is_devanagari(*c)).is_some_and(is_devanagari);
                let end = rest
                    .char_indices()
                    .find(|(_, c)| if hindi { c.is_alphanumeric() && !is_devanagari(*c) } else { is_devanagari(*c) })
                    .map_or(rest.len(), |(at, _)| at);
                self.run(&out.text, from..from + end, hindi, span.bold, link, &mut out.glyphs);
                from += end;
            }
        }
        Ok(out)
    }

    fn run(&self, text: &str, range: Range<usize>, hindi: bool, bold: bool, link: Option<usize>, out: &mut Vec<Glyph>) {
        let font = &self.0[usize::from(bold)];
        let em = f32::from(font.units_per_em());
        let shape = |level: ClusterLevel| {
            let mut buffer = Buffer::new();
            buffer.push_str(&text[range.clone()]);
            buffer.set_cluster_level(level);
            buffer.set_direction(Direction::LeftToRight);
            buffer.set_script(Some(if hindi { Script::DEVANAGARI } else { Script::LATIN }));
            buffer.set_language(if hindi { "hi" } else { "en" }.parse::<Language>().ok());
            buffer.set_flags(BufferFlags::BEGINNING_OF_TEXT | BufferFlags::END_OF_TEXT);
            harfrust::shape(&ShaperFont::new(font), &mut buffer, ShapeOptions::new()).ok().map(|()| buffer)
        };
        // Once for the groups, and once for the letter that each glyph comes from.
        let (Some(groups), Some(single)) = (shape(ClusterLevel::MonotoneGraphemes), shape(ClusterLevel::Characters))
        else {
            return;
        };
        let mut starts: Vec<usize> = groups.glyph_infos().iter().map(|i| i.cluster as usize).collect();
        starts.sort_unstable();
        starts.dedup();
        let first = out.len();
        for (i, (info, place)) in groups.glyph_infos().iter().zip(groups.glyph_positions()).enumerate() {
            let start = info.cluster as usize;
            let end = starts.get(starts.partition_point(|s| *s <= start)).copied().unwrap_or(range.len());
            let own = single
                .glyph_infos()
                .get(i)
                .filter(|o| o.glyph_id == info.glyph_id)
                .map_or(start, |o| (o.cluster as usize).clamp(start, end));
            let part = |n: i32| n as f32 / em;
            out.push(Glyph {
                id: info.glyph_id,
                text: range.start + start..range.start + end,
                own: range.start + own..range.start + end,
                advance: part(place.x_advance),
                dx: part(place.x_offset),
                dy: part(place.y_offset),
                bold,
                link,
            });
        }
        for group in out[first..].chunk_by_mut(|a, b| a.text == b.text) {
            let mut starts: Vec<usize> = group.iter().map(|g| g.own.start).collect();
            starts.sort_unstable();
            if starts[0] == group[0].text.start && starts.windows(2).all(|w| w[0] < w[1]) {
                // A joined glyph stands for all letters up to the next one that has a glyph.
                for glyph in group {
                    glyph.own.end = starts
                        .get(starts.partition_point(|s| *s <= glyph.own.start))
                        .copied()
                        .unwrap_or(glyph.text.end);
                }
            } else {
                group.iter_mut().for_each(|g| g.own = g.text.clone());
            }
        }
    }
}

impl Shaped {
    pub fn all(&self) -> &[Glyph] {
        &self.glyphs
    }

    pub fn glyphs(&self, line: &Line) -> &[Glyph] {
        &self.glyphs[line.glyphs.clone()]
    }

    /// The widest word, and the whole text on one line.
    pub fn widths(&self) -> (f32, f32) {
        let (mut word, mut widest, mut line, mut longest) = (0.0_f32, 0.0_f32, 0.0_f32, 0.0_f32);
        for glyph in &self.glyphs {
            let letters = &self.text[glyph.text.clone()];
            word = if letters.trim().is_empty() { 0.0 } else { word + glyph.advance };
            line = if letters.contains('\n') { 0.0 } else { line + glyph.advance };
            (widest, longest) = (widest.max(word), longest.max(line));
        }
        (widest, longest)
    }

    /// Lines that are at most so wide. They break after a space, and inside a word only if it is wider than a line.
    pub fn lines(&self, width: f32) -> Vec<Line> {
        let mut lines = Vec::new();
        let (mut start, mut now) = (0, 0.0_f32);
        // The last place where the line may end: the glyph after it, and the width up to the last letter before it.
        let mut place: Option<(usize, f32)> = None;
        let mut i = 0;
        while i < self.glyphs.len() {
            let glyph = &self.glyphs[i];
            let letters = &self.text[glyph.text.clone()];
            if letters.contains('\n') {
                lines.push(Line { glyphs: start..i, width: now });
                (start, now, place) = (i + 1, 0.0, None);
                i += 1;
                continue;
            }
            if letters.trim().is_empty() {
                // Spaces at the end of a line may stand over the edge.
                now += glyph.advance;
                place = Some((i + 1, now - glyph.advance));
            } else if now + glyph.advance > width + 0.001 && i > start {
                let (end, wide) = place.filter(|(end, _)| *end > start).unwrap_or_else(|| {
                    // No space in the whole line. The group that this glyph belongs to stays together.
                    let mut end = i;
                    while end > start + 1 && self.glyphs[end - 1].text == glyph.text {
                        end -= 1;
                    }
                    (end, self.glyphs[start..end].iter().map(|g| g.advance).sum())
                });
                lines.push(Line { glyphs: start..end, width: wide });
                (start, i, now, place) = (end, end, 0.0, None);
                continue;
            } else {
                now += glyph.advance;
                // A long address may also break after its signs.
                if letters.ends_with(['/', '-', '–', '—', '?', '&', '='])
                    && self
                        .glyphs
                        .get(i + 1)
                        .is_some_and(|g| self.text[g.text.clone()].starts_with(char::is_alphabetic))
                {
                    place = Some((i + 1, now));
                }
            }
            i += 1;
        }
        if start < self.glyphs.len() || lines.is_empty() {
            lines.push(Line { glyphs: start..self.glyphs.len(), width: now });
        }
        lines
    }
}

#[cfg(test)]
mod tests {
    use super::super::spans;
    use super::*;

    fn fonts() -> Fonts {
        Fonts::new(crate::FONT, crate::FONT_BOLD).unwrap()
    }
    fn broken(text: &str, width: f32) -> Vec<String> {
        let shaped = fonts().shape(&spans(text)).unwrap();
        let lines = shaped.lines(width);
        assert!(lines.iter().all(|l| l.width <= width + 0.01), "{lines:?}");
        lines
            .iter()
            .map(|l| {
                let glyphs = shaped.glyphs(l);
                glyphs.first().map_or(String::new(), |g| {
                    shaped.text[g.text.start..glyphs.iter().map(|g| g.text.end).max().unwrap_or(0)].to_owned()
                })
            })
            .collect()
    }

    #[test]
    fn letters_of_hindi_join() {
        // How many glyphs each group has, and that the short i stands first: its glyph is the one that the letter i has alone.
        let ids = |t: &str| fonts().shape(&spans(t)).unwrap().glyphs.iter().map(|g| g.id).collect::<Vec<_>>();
        assert_eq!(ids("क्ष").len(), 1);
        assert_eq!(ids("त्र").len(), 1);
        assert_eq!(ids("ज्ञ").len(), 1);
        assert_eq!(ids("र्क").len(), 2);
        assert_eq!(ids("र्क")[0], ids("क")[0]);
        assert_eq!(ids("कि").len(), 2);
        assert_eq!(ids("कि")[1], ids("क")[0]);
        assert_eq!(ids("द्ध").len(), 1);
        assert_eq!(ids("रु").len(), 1);
    }

    #[test]
    fn lines_break_at_spaces_first() {
        assert_eq!(broken("one two three", 4.2), ["one two ", "three"]);
        assert_eq!(broken("one\ntwo", 9.0), ["one", "two"]);
        assert_eq!(broken("", 9.0), [""]);
        let long = broken("क्षत्रियविद्यार्थियोंने", 3.0);
        assert!(
            long.len() > 2 && long.concat() == "क्षत्रियविद्यार्थियोंने" && long.iter().all(|l| !l.ends_with('्')),
            "{long:?}"
        );
        assert_eq!(broken("12-01-2027", 3.0).concat(), "12-01-2027");
    }

    #[test]
    fn signs_that_the_font_does_not_have() {
        assert_eq!(fonts().shape(&spans("a → b ✅ 😀")).unwrap().text, "a -> b • ");
        assert_eq!(fonts().shape(&spans("ગુજરાતી")).unwrap_err(), 'ગ');
    }
}
