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
const WHICH: [&str; 17] = [
    "all", "any", "every", "some", "latest", "newest", "recent", "last", "new", "sab", "sabhi", "saare", "saari",
    "sare", "sari", "naye", "nayi",
];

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
}

/// `kind` is the one that was asked for beside the words.
pub fn sought(said: &str, kind: Kind) -> Sought {
    let words: Vec<&str> = said.split([' ', ',']).filter(|word| !word.is_empty()).collect();
    let dotted = |word: &str| {
        let ending = word.strip_prefix("*.").or_else(|| word.strip_prefix('.'));
        ending.filter(|ending| !ending.is_empty()).map(str::to_lowercase)
    };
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
    if is_kind && name.iter().all(|word| WHICH.contains(&word.to_lowercase().as_str())) {
        name.clear();
    }
    let query = |words: &[&str]| Some(Query::of(&words.join(" "))).filter(|query| !query.is_empty());
    Sought {
        name: query(&name),
        whole: if hints.is_empty() { None } else { query(&all) },
        endings: Vec::new(),
        says: hints,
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
