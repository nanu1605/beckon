//! What Windows tells about the changes in a folder: takes its records apart, and gathers what they mean for the index of names.
//! The places of the numbers in a record are compared with Windows' own definition when the app is built, see `files/watch.rs`.

use std::collections::BTreeMap;

#[derive(Debug, PartialEq, Eq)]
pub enum Change {
    /// It is new or different.
    Now(Look),
    /// The name is gone: deleted, moved away or renamed. For a folder that means everything in it.
    Gone(String),
    /// Windows could not keep up, so nobody knows all changes. Everything has to be looked at again.
    Lost,
}

/// Something that the index has to take over.
#[derive(Debug, PartialEq, Eq)]
pub struct Look {
    /// It starts at the watched folder.
    pub path: String,
    /// The name was not there before. If it is a folder, nobody has told what is in it.
    pub new: bool,
    /// Without them, somebody has to look at the disk.
    pub facts: Option<Facts>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Facts {
    pub attributes: u32,
    /// Only for links and placeholders. For other files, this field means something else.
    pub tag: u32,
    pub size: u64,
    /// In steps of 100 nanoseconds since 1601.
    pub changed: i64,
    pub created: i64,
}

/// Where the parts of a record begin. The short form has only names.
pub struct Form {
    pub action: usize,
    pub name_length: usize,
    pub name: usize,
    pub facts: Option<Places>,
}

pub struct Places {
    pub created: usize,
    pub changed: usize,
    pub size: usize,
    pub attributes: usize,
    pub tag: usize,
}

pub const SHORT: Form = Form { action: 4, name_length: 8, name: 12, facts: None };
pub const LONG: Form = Form {
    action: 4,
    name_length: 80,
    name: 84,
    facts: Some(Places { created: 8, changed: 16, size: 48, attributes: 56, tag: 60 }),
};

/// Takes the records apart. It trusts no length in them. A name that is no proper text is left out, because nobody can say it.
pub fn read(bytes: &[u8], form: &Form) -> Vec<Change> {
    let mut changes = Vec::new();
    let mut at = 0;
    loop {
        changes.extend(one(bytes, at, form));
        match number(bytes, at) {
            Some(next) if next > 0 => at += next as usize,
            _ => return changes,
        }
    }
}

fn one(bytes: &[u8], at: usize, form: &Form) -> Option<Change> {
    let start = at + form.name;
    let letters = bytes.get(start..start + number(bytes, at + form.name_length)? as usize)?;
    let letters: Vec<u16> = letters.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    let path = String::from_utf16(&letters).ok()?;
    let new = match number(bytes, at + form.action)? {
        // Removed, and the old name of something that was renamed. The new name comes right after it.
        2 | 4 => return Some(Change::Gone(path)),
        // Added, and the new name.
        1 | 5 => true,
        _ => false,
    };
    let facts = form.facts.as_ref().and_then(|places| {
        Some(Facts {
            attributes: number(bytes, at + places.attributes)?,
            tag: number(bytes, at + places.tag)?,
            size: u64::try_from(long(bytes, at + places.size)?).ok()?,
            changed: long(bytes, at + places.changed)?,
            created: long(bytes, at + places.created)?,
        })
    });
    Some(Change::Now(Look { path, new, facts }))
}

fn number(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn long(bytes: &[u8], at: usize) -> Option<i64> {
    Some(i64::from_le_bytes(bytes.get(at..at + 8)?.try_into().ok()?))
}

/// What has happened since the index was written last. A program may write a file in ten steps, and only the last one counts.
#[derive(Default)]
pub struct Gathered {
    names: BTreeMap<String, State>,
    /// Some changes are missing.
    pub lost: bool,
}

#[derive(Default)]
struct State {
    /// How the name was written that is gone.
    gone: Option<String>,
    now: Option<Look>,
}

/// What the index has to do: first forget, then look.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Steps {
    pub gone: Vec<String>,
    pub now: Vec<Look>,
}

impl Gathered {
    pub fn add(&mut self, change: Change) {
        match change {
            Change::Lost => self.lost = true,
            Change::Gone(path) => {
                let key = path.to_lowercase();
                // Whatever was in it went with it. "]" is the sign after "\".
                let inside = self.names.range(format!(r"{key}\")..format!("{key}]"));
                let inside: Vec<String> = inside.map(|(key, _)| key.clone()).collect();
                for key in inside {
                    self.names.remove(&key);
                }
                self.names.insert(key, State { gone: Some(path), now: None });
            }
            Change::Now(look) => {
                let state = self.names.entry(look.path.to_lowercase()).or_default();
                let new = look.new || state.now.as_ref().is_some_and(|before| before.new);
                state.now = Some(Look { new, ..look });
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }

    pub fn take(&mut self) -> Steps {
        let mut steps = Steps::default();
        for state in std::mem::take(&mut self.names).into_values() {
            steps.gone.extend(state.gone);
            steps.now.extend(state.now);
        }
        steps
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(form: &Form, action: u32, name: &str, last: bool) -> Vec<u8> {
        let letters: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let mut bytes = vec![0; (form.name + letters.len()).next_multiple_of(8)];
        let mut put = |at: usize, part: &[u8]| bytes[at..at + part.len()].copy_from_slice(part);
        put(form.action, &action.to_le_bytes());
        put(form.name_length, &u32::try_from(letters.len()).unwrap().to_le_bytes());
        put(form.name, &letters);
        if let Some(places) = &form.facts {
            put(places.size, &1234_i64.to_le_bytes());
            put(places.changed, &99_i64.to_le_bytes());
            put(places.attributes, &32_u32.to_le_bytes());
        }
        if !last {
            let next = u32::try_from(bytes.len()).unwrap();
            bytes[..4].copy_from_slice(&next.to_le_bytes());
        }
        bytes
    }

    fn now(path: &str, new: bool) -> Change {
        Change::Now(Look { path: path.to_owned(), new, facts: None })
    }

    fn gone(path: &str) -> Change {
        Change::Gone(path.to_owned())
    }

    /// What is left of many changes: "-" for a name that is gone, "+" for one that is new, "=" for one that is different.
    fn gathered(changes: impl IntoIterator<Item = Change>) -> Vec<String> {
        let mut gathered = Gathered::default();
        for change in changes {
            gathered.add(change);
        }
        let steps = gathered.take();
        assert!(gathered.is_empty());
        let now = steps.now.iter().map(|look| format!("{}{}", if look.new { "+" } else { "=" }, look.path));
        steps.gone.iter().map(|path| format!("-{path}")).chain(now).collect()
    }

    #[test]
    fn reads_both_forms() {
        for form in [&SHORT, &LONG] {
            let all = [
                record(form, 4, r"a\old.txt", false),
                record(form, 5, r"a\नया.txt", false),
                record(form, 3, "b.txt", true),
            ]
            .concat();
            let look = |path: &str, new| {
                let facts = form.facts.as_ref();
                let facts = facts.map(|_| Facts { attributes: 32, tag: 0, size: 1234, changed: 99, created: 0 });
                Change::Now(Look { path: path.to_owned(), new, facts })
            };
            assert_eq!(read(&all, form), [gone(r"a\old.txt"), look(r"a\नया.txt", true), look("b.txt", false)]);
        }
    }

    #[test]
    fn is_not_led_astray_by_wrong_lengths() {
        assert!(read(&[], &LONG).is_empty() && read(&[0; 7], &SHORT).is_empty());
        let mut long_name = record(&SHORT, 1, "a", true);
        long_name[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(read(&long_name, &SHORT).is_empty());
        let mut far = record(&SHORT, 1, "a", true);
        far[..4].copy_from_slice(&(u32::MAX - 3).to_le_bytes());
        assert_eq!(read(&far, &SHORT).len(), 1);
    }

    #[test]
    fn only_the_last_state_of_a_name_counts() {
        // As a browser saves a file.
        let download =
            [now("x.tmp", true), now("x.tmp", false), gone("x.tmp"), now("Bill.pdf", true), now("bill.pdf", false)];
        assert_eq!(gathered(download), ["-x.tmp", "+bill.pdf"]);
        // As Word saves one: the old file goes, and the new one gets its name.
        let saved = [now("~a.tmp", true), gone("Report.docx"), gone("~a.tmp"), now("Report.docx", true)];
        assert_eq!(gathered(saved), ["-Report.docx", "-~a.tmp", "+Report.docx"]);
        // Only the letters have changed, and the old way of writing it has to go.
        assert_eq!(gathered([gone("readme.txt"), now("README.txt", true)]), ["-readme.txt", "+README.txt"]);
        assert_eq!(gathered([]), Vec::<String>::new());
    }

    #[test]
    fn a_folder_goes_with_everything_in_it() {
        let deleted = [
            now(r"Old\a.txt", false),
            now(r"Old\Deep\b.txt", true),
            now("Older.txt", false),
            now("Old photos", true),
            gone("OLD"),
        ];
        assert_eq!(gathered(deleted), ["-OLD", "+Old photos", "=Older.txt"]);
        // What comes afterwards is there again.
        let renamed = [gone("Old"), now("Old", true), now(r"Old\c.txt", true)];
        assert_eq!(gathered(renamed), ["-Old", "+Old", r"+Old\c.txt"]);
    }

    #[test]
    fn what_was_missed_is_not_forgotten() {
        let mut gathered = Gathered::default();
        gathered.add(Change::Lost);
        assert!(gathered.lost && gathered.is_empty());
    }
}
