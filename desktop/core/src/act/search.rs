//! What the words of a search say: part of a name, and what kind of file it is. "Goa photos" is something called Goa, and pictures come
//! first. "tax.pdf" is something called tax, and not every PDF. "photos" as the name of a folder is its name.

use beckon_protocol::actions::FilesFindParametersKind as Kind;

use super::{
    kinds::{self, is_a, is_ending},
    names::{Query, is_filler},
};

/// What a word tells about the kind of a file.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Says {
    Kind(Kind),
    Endings(&'static [&'static str]),
}

impl Says {
    /// Whether a file is of this kind.
    pub fn fits(self, name: &str, folder: bool) -> bool {
        match self {
            Self::Kind(kind) => is_a(name, folder, kind),
            Self::Endings(endings) => !folder && endings.contains(&kinds::ending(name).as_str()),
        }
    }

    /// Whether it only says more about what is looked for. "Excel" in a search for PDFs is a name.
    fn belongs_to(self, wanted: Kind) -> bool {
        match (self, wanted) {
            (_, Kind::Any) => true,
            (Self::Kind(kind), wanted) => {
                kind == wanted || (kind == Kind::Document && matches!(wanted, Kind::Pdf | Kind::Spreadsheet))
            }
            (Self::Endings(endings), wanted) => {
                endings.iter().any(|ending| is_a(&format!("x.{ending}"), false, wanted))
            }
        }
    }
}

/// Words that only say which ones of a kind are meant: "all photos", "latest PDF". Beside others, they can belong to a name, as in "New York
/// photos".
const WHICH: [&str; 23] = [
    "all",
    "any",
    "every",
    "some",
    "latest",
    "newest",
    "recent",
    "last",
    "new",
    "sab",
    "sabhi",
    "saare",
    "saari",
    "sare",
    "sari",
    "naye",
    "nayi",
    "recently",
    "lately",
    "downloaded",
    "downloads",
    "today's",
    "yesterday's",
];
/// These say nothing else either, but something can be called so. So they are a name as long as there is something of this name.
const PERHAPS: [&str; 32] = [
    "just",
    "most",
    "first",
    "two",
    "both",
    "few",
    "these",
    "those",
    "i",
    "have",
    "i've",
    "were",
    "was",
    "that",
    "which",
    "saved",
    "added",
    "received",
    "everything",
    "anything",
    "stuff",
    "items",
    "things",
    "ones",
    "one",
    "hui",
    "hue",
    "kiye",
    "kiya",
    "download",
    "today",
    "yesterday",
];
/// The same, and they also say where: a browser saves into Downloads.
const DOWNLOADED: [&str; 4] = ["download", "downloads", "downloaded", "downloading"];
/// The same, and they also say when.
const DAY: [(&str, &str); 6] = [
    ("today", "today"),
    ("today's", "today"),
    ("aaj", "today"),
    ("yesterday", "yesterday"),
    ("yesterday's", "yesterday"),
    ("kal", "yesterday"),
];

/// What the words of a search say if they name nothing: "recently downloaded files", "today's downloads", "all my files".
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Which {
    /// Those in Downloads.
    pub downloaded: bool,
    /// A day, as `Days::parse` reads it.
    pub day: Option<&'static str>,
}

/// Nothing if one of the words can only be a name, or if none of them says which ones are meant.
fn which(words: &[&str]) -> Option<Which> {
    let (mut all, mut says_it) = (Which::default(), false);
    for word in words {
        let word = word.trim_matches(['?', '!', '"']).to_lowercase();
        if DOWNLOADED.contains(&word.as_str()) {
            all.downloaded = true;
        } else if let Some((_, day)) = DAY.iter().find(|(said, _)| *said == word) {
            all.day = Some(day);
        } else if WHICH.contains(&word.as_str()) || matches!(word.as_str(), "everything" | "anything") {
            says_it = true;
        } else if !PERHAPS.contains(&word.as_str()) && !is_filler(&word) {
            return None;
        }
    }
    (says_it || all.downloaded || all.day.is_some()).then_some(all)
}

fn says(word: &str) -> Option<Says> {
    const WORD: &[&str] = &["docx", "doc", "docm", "rtf"];
    const SHEETS: &[&str] = &["xlsx", "xls", "xlsm", "xlsb", "csv"];
    const SLIDES: &[&str] = &["pptx", "ppt", "ppsx", "pps", "pptm", "odp"];
    const PDF: &[&str] = &["pdf"];
    Some(match word.to_lowercase().as_str() {
        "photo" | "photos" | "pic" | "pics" | "picture" | "pictures" | "image" | "images" | "tasveer"
        | "tasveerein" => Says::Kind(Kind::Image),
        "video" | "videos" | "movie" | "movies" | "film" | "films" => Says::Kind(Kind::Video),
        "song" | "songs" | "music" | "audio" | "gaana" | "gaane" | "gana" => Says::Kind(Kind::Audio),
        "document" | "documents" | "doc" | "docs" => Says::Kind(Kind::Document),
        "folder" | "folders" => Says::Kind(Kind::Folder),
        "spreadsheet" | "spreadsheets" | "sheet" | "sheets" => Says::Kind(Kind::Spreadsheet),
        "pdf" | "pdfs" => Says::Endings(PDF),
        "word" => Says::Endings(WORD),
        "excel" => Says::Endings(SHEETS),
        "powerpoint" | "ppt" | "ppts" | "presentation" | "presentations" | "slides" => Says::Endings(SLIDES),
        _ => return None,
    })
}

/// What a search is for.
#[derive(Default)]
pub struct Sought {
    /// The words that are part of the name.
    pub name: Option<Query>,
    /// All the words, if some of them say what kind it is. A file with these in its name comes first: "Shaadi photos" for "photos".
    pub whole: Option<Query>,
    /// The end of the name, or all of it: "zip", "tar.gz", and "env" for ".env".
    pub endings: Vec<String>,
    /// Nothing else is wanted, or, beside a name, these come first.
    pub says: Vec<Says>,
    /// No word has to be a name. If `name` is there all the same, something can be called so: a folder "New".
    pub which: Option<Which>,
}

/// `kind` is the one that was asked for beside the words.
pub fn sought(said: &str, kind: Kind) -> Sought {
    let words: Vec<&str> = said.split([' ', ',']).filter(|word| !word.is_empty()).collect();
    let dotted = |word: &str| {
        let ending = word.strip_prefix("*.").or_else(|| word.strip_prefix('.'));
        ending.filter(|ending| !ending.is_empty()).map(str::to_lowercase)
    };
    // As programs write "everything".
    if !words.is_empty() && words.iter().all(|word| matches!(*word, "*" | "*.*")) {
        return Sought { which: Some(Which::default()), ..Sought::default() };
    }
    // Nothing but endings: ".zip", "*.ppt *.pptx", ".gitignore".
    if !words.is_empty()
        && let Some(endings) = words.iter().map(|word| dotted(word)).collect::<Option<Vec<String>>>()
    {
        return Sought { endings, ..Sought::default() };
    }
    let (mut name, mut all, mut hints) = (Vec::new(), Vec::new(), Vec::new());
    // "Goa photos" is a folder called Goa, and "photos" one called Photos.
    let tells = words.iter().any(|word| says(word).is_none() && !is_filler(word));
    for word in words {
        let is_hint = |says: &Says| match kind {
            Kind::Folder => tells || *says == Says::Kind(Kind::Folder),
            kind => says.belongs_to(kind),
        };
        if let Some(says) = says(word).filter(is_hint) {
            hints.push(says);
            all.push(word);
            continue;
        }
        // "tax.pdf" has "tax" in its name, and so has the "Tax 2026.docx" that was meant perhaps.
        let (stem, ending) =
            word.rsplit_once('.').filter(|(stem, ending)| !stem.is_empty() && is_ending(ending)).unwrap_or((word, ""));
        if let Some(ending) = says_ending(ending) {
            hints.push(ending);
        }
        name.push(stem);
        all.push(stem);
    }
    if !hints.is_empty() {
        // "My photos" and "excel file" name nothing.
        name.retain(|word| !is_filler(word));
        // "Word document" means those of Word, and not every document.
        if hints.iter().any(|says| matches!(says, Says::Endings(_))) {
            hints.retain(|says| matches!(says, Says::Endings(_)));
        }
    }
    let is_kind = !hints.is_empty() || !matches!(kind, Kind::Any | Kind::Folder);
    // "Downloads folder" is called so.
    let is_folder = kind == Kind::Folder || hints.contains(&Says::Kind(Kind::Folder));
    let which = which(&name).filter(|which| !(is_folder && which.downloaded));
    if is_kind && which.is_some() && name.iter().all(|word| WHICH.contains(&word.to_lowercase().as_str())) {
        name.clear();
    }
    let query = |words: &[&str]| Some(Query::of(&words.join(" "))).filter(|query| !query.is_empty());
    Sought {
        name: query(&name),
        whole: if hints.is_empty() { None } else { query(&all) },
        endings: Vec::new(),
        says: hints,
        which,
    }
}

/// The ending of a name that was said as a whole.
fn says_ending(ending: &str) -> Option<Says> {
    let ending = ending.to_lowercase();
    kinds::known_ending(&ending).map(|known| Says::Endings(std::slice::from_ref(known)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(query: Option<&Query>) -> String {
        query.map(|query| query.words().collect::<Vec<_>>().join(" ")).unwrap_or_default()
    }

    #[test]
    fn a_word_for_a_kind_is_no_part_of_the_name_unless_it_is_one() {
        for (said, kind, name, whole, hints) in [
            ("powerpoint presentation", Kind::Document, "", "powerpoint presentation", 2),
            ("word", Kind::Document, "", "word", 1),
            ("photos", Kind::Image, "", "photos", 1),
            ("photos", Kind::Folder, "photos", "", 0),
            ("songs folder", Kind::Folder, "songs", "songs", 1),
            ("goa photos", Kind::Folder, "goa", "goa photos", 1),
            ("my photos", Kind::Image, "", "photos", 1),
            ("meri photos", Kind::Image, "", "photos", 1),
            ("all my photos", Kind::Image, "", "all photos", 1),
            ("Saari photo", Kind::Any, "", "saari photo", 1),
            ("latest", Kind::Pdf, "", "", 0),
            ("New York photos", Kind::Image, "new york", "new york photos", 1),
            ("excel file", Kind::Any, "", "excel", 1),
            ("my word document", Kind::Document, "", "word", 1),
            ("excel", Kind::Pdf, "excel", "", 0),
            ("goa photos", Kind::Any, "goa", "goa photos", 1),
            ("wedding video", Kind::Image, "wedding video", "", 0),
            ("tax.pdf", Kind::Any, "tax", "tax", 1),
            ("Report 2.0", Kind::Any, "report 2 0", "", 0),
            (".NET notes", Kind::Any, "net notes", "", 0),
        ] {
            let found = sought(said, kind);
            assert_eq!(
                (
                    words(found.name.as_ref()).as_str(),
                    words(found.whole.as_ref()).as_str(),
                    found.says.len(),
                    found.endings.len()
                ),
                (name, whole, hints, 0),
                "{said} as {kind:?}"
            );
        }
        for (said, kind, name, expected) in [
            ("recently downloaded files", Kind::Any, "recently downloaded", Some((true, None))),
            ("latest downloads", Kind::Any, "latest downloads", Some((true, None))),
            ("files downloaded today", Kind::Any, "downloaded today", Some((true, Some("today")))),
            ("recently downloaded PDFs", Kind::Any, "", Some((true, None))),
            ("yesterday's photos", Kind::Image, "", Some((false, Some("yesterday")))),
            ("all", Kind::Any, "all", Some((false, None))),
            ("those two", Kind::Any, "those two", None),
            ("*.*", Kind::Any, "", Some((false, None))),
            ("setup", Kind::Any, "setup", None),
            ("download manager", Kind::Any, "download manager", None),
            ("Downloads folder", Kind::Folder, "downloads", None),
            ("Downloads folder", Kind::Any, "downloads", None),
            ("", Kind::Any, "", None),
        ] {
            let found = sought(said, kind);
            let which = found.which.map(|which| (which.downloaded, which.day));
            assert_eq!((words(found.name.as_ref()).as_str(), which), (name, expected), "{said} as {kind:?}");
        }
        for (said, endings) in [
            (".zip", vec!["zip"]),
            ("*.ppt, *.pptx", vec!["ppt", "pptx"]),
            (".tar.gz", vec!["tar.gz"]),
            (".env", vec!["env"]),
        ] {
            let found = sought(said, Kind::Any);
            assert!(found.endings == endings && found.name.is_none(), "{said}");
        }
    }
}
