//! What docx and pptx have in common: a zip file with XML in it, whose parts name each other in small ".rels" files.

use super::{Limits, Problem};
use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::{BytesStart, Event};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

pub struct Package<'a> {
    zip: ZipArchive<Cursor<&'a [u8]>>,
    limit: u64,
    /// What all parts together may still unpack to.
    left: u64,
}

impl<'a> Package<'a> {
    pub fn open(bytes: &'a [u8], limits: Limits) -> Result<Self, Problem> {
        if !bytes.starts_with(b"PK") {
            return Err(if is_locked(bytes) { Problem::Locked } else { Problem::Damaged });
        }
        let zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| Problem::Damaged)?;
        Ok(Self { zip, limit: limits.part_bytes, left: limits.part_bytes * 3 })
    }

    /// The part as text. `None` if the file has no such part.
    pub fn part(&mut self, name: &str) -> Result<Option<String>, Problem> {
        let name = name.trim_start_matches('/');
        // Some programs write the names in small or large letters as they like.
        let same = |i: &usize| matches!(self.zip.name_for_index(*i), Some(Ok(n)) if n.eq_ignore_ascii_case(name));
        let Some(at) = self.zip.index_for_name(name).or_else(|| (0..self.zip.len()).find(same)) else {
            return Ok(None);
        };
        let limit = self.limit.min(self.left);
        let mut bytes = Vec::new();
        // The size that the file claims is worth nothing. Only what really comes out is counted.
        self.zip
            .by_index(at)
            .map_err(|_| Problem::Damaged)?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Problem::Damaged)?;
        if bytes.len() as u64 > limit {
            return Err(Problem::TooLarge);
        }
        self.left -= bytes.len() as u64;
        super::text::decode(&bytes, encoding_rs::WINDOWS_1252).map(Some)
    }

    /// The parts that a part names: by id, with the last word of their type and their place.
    pub fn relations(&mut self, of: &str) -> Result<HashMap<String, (String, String)>, Problem> {
        let (folder, file) = of.rsplit_once('/').unwrap_or(("", of));
        let Some(xml) = self.part(&format!("{folder}/_rels/{file}.rels"))? else { return Ok(HashMap::new()) };
        let mut all = HashMap::new();
        walk(&xml, |step| {
            if let Step::Open(e) = step
                && e.name() == "Relationship"
                && e.get("TargetMode").as_deref() != Some("External")
                && let (Some(id), Some(kind), Some(target)) = (e.get("Id"), e.get("Type"), e.get("Target"))
            {
                all.insert(id, (kind.rsplit('/').next().unwrap_or_default().to_owned(), place(folder, &target)));
            }
        })?;
        Ok(all)
    }

    /// The main part, usually "word/document.xml" or "ppt/presentation.xml".
    pub fn main(&mut self) -> Result<String, Problem> {
        let all = self.relations("")?;
        all.into_values().find(|(kind, _)| kind == "officeDocument").map(|(_, place)| place).ok_or(Problem::Damaged)
    }
}

/// An Office file with a password is a container with the stream "EncryptedPackage", its name written in UTF-16.
pub fn is_locked(bytes: &[u8]) -> bool {
    let name: Vec<u8> = "EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes).collect();
    bytes.windows(name.len()).any(|w| w == name)
}

/// Where "../media/x.xml" is, seen from a folder.
fn place(folder: &str, target: &str) -> String {
    if let Some(whole) = target.strip_prefix('/') {
        return whole.to_owned();
    }
    let mut way: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    for step in target.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                way.pop();
            }
            step => way.push(step),
        }
    }
    way.join("/")
}

pub struct Element<'a>(&'a BytesStart<'a>);

impl Element<'_> {
    /// The name without its prefix, because every program may choose the prefixes itself.
    pub fn name(&self) -> &str {
        self.0.name().local_name().into_inner()
    }
    pub fn get(&self, name: &str) -> Option<String> {
        let value = self.0.attributes().with_checks(false).flatten().find(|a| a.key.local_name().as_ref() == name)?;
        value.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned())
    }
    /// The values of all attributes with this name, whatever their prefix.
    pub fn all(&self, name: &str) -> Vec<String> {
        let mut all = Vec::new();
        for a in self.0.attributes().with_checks(false).flatten().filter(|a| a.key.local_name().as_ref() == name) {
            all.extend(a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()));
        }
        all
    }
    /// Whether a switch such as `<w:b/>` or `<w:b w:val="0"/>` is on.
    pub fn is_on(&self) -> bool {
        !matches!(self.get("val").as_deref(), Some("0" | "false" | "off"))
    }
}

pub enum Step<'a> {
    Open(Element<'a>),
    Close(&'a str),
    Text(&'a str),
}

/// Goes through the XML once, from start to end. An element without content is opened and closed.
///
/// It keeps nothing, so deep nesting costs nothing here, and entities that the file defines itself are not filled in.
pub fn walk(xml: &str, mut see: impl FnMut(Step<'_>)) -> Result<(), Problem> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let config = reader.config_mut();
    config.check_end_names = false;
    config.allow_unmatched_ends = true;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => see(Step::Open(Element(&e))),
            Ok(Event::Empty(e)) => {
                see(Step::Open(Element(&e)));
                see(Step::Close(e.name().local_name().into_inner()));
            }
            Ok(Event::End(e)) => see(Step::Close(e.name().local_name().into_inner())),
            Ok(Event::Text(e)) => see(Step::Text(&e.xml10_content())),
            Ok(Event::CData(e)) => see(Step::Text(&e.xml10_content())),
            Ok(Event::GeneralRef(e)) => {
                if let Ok(Some(c)) = e.resolve_char_ref() {
                    see(Step::Text(c.encode_utf8(&mut [0; 4])));
                } else if let Some(text) = resolve_predefined_entity(&e.xml10_content()) {
                    see(Step::Text(text));
                }
            }
            Ok(Event::Eof) => return Ok(()),
            Ok(_) => {}
            Err(_) => return Err(Problem::Damaged),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_of_parts() {
        assert_eq!(place("ppt/slides", "../notesSlides/n1.xml"), "ppt/notesSlides/n1.xml");
        assert_eq!(place("word", "/word/styles.xml"), "word/styles.xml");
        assert_eq!(place("a", "../../../x"), "x");
    }

    #[test]
    fn own_entities_are_not_filled_in() {
        let mut out = String::new();
        walk("<!DOCTYPE a [<!ENTITY x \"yyyy\">]><a>1 &lt; 2 &x; &#x0915;</a>", |s| {
            if let Step::Text(t) = s {
                out += t;
            }
        })
        .unwrap();
        assert_eq!(out, "1 < 2  क");
    }
}
