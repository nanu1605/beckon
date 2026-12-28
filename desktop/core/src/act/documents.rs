//! The text of documents, and new ones (spec 10.3, actions 18 to 20). The crate `beckon-documents` does the work, and this says what came of it.

pub use beckon_documents::read::{Kind, Limits, Text, child, kind};

use beckon_documents::{
    read::{Problem, child::Failed},
    write::{docx, pdf, xlsx},
};
use beckon_protocol::{
    actions::{CreateDocumentParameters, CreateDocumentParametersFormat, CreateSpreadsheetParameters},
    protocol::{ActionResult, ResultCode},
};
use serde::{Serialize, de::DeserializeOwned};

use super::results::{not, short};

/// Both sides have the shape of the action list.
fn as_wished<T: DeserializeOwned>(wish: &impl Serialize) -> Result<T, String> {
    let wish = serde_json::to_value(wish).and_then(serde_json::from_value);
    wish.map_err(|_| "Something is missing in what the file is to hold, so it was not made.".to_owned())
}

/// Makes an Excel file. An error is a sentence about what is wrong with the wish.
pub fn spreadsheet(wish: &CreateSpreadsheetParameters) -> Result<Vec<u8>, String> {
    xlsx::write(&as_wished(wish)?).map_err(|refused| refused.0)
}

/// Makes a Word file or a PDF.
pub fn document(wish: &CreateDocumentParameters) -> Result<Vec<u8>, String> {
    let document = as_wished(wish)?;
    let made =
        if wish.format == CreateDocumentParametersFormat::Pdf { pdf::write(&document) } else { docx::write(&document) };
    made.map_err(|refused| refused.0)
}

/// Files of this kind can't be read.
pub fn unknown(name: &str) -> ActionResult {
    let old = match super::kinds::ending(name).as_str() {
        "doc" | "dot" | "rtf" | "odt" => Some("Word"),
        "ppt" | "pps" | "odp" => Some("PowerPoint"),
        "ods" => Some("Excel"),
        _ => None,
    };
    if let Some(program) = old {
        let why = format!(
            "{} is made in an older or another form than {program} files today, and that can't be read. Offer to open it.",
            short(name)
        );
        return not(ResultCode::NotSupported, why);
    }
    let what = "PDF, Word, Excel, PowerPoint and text files can be read, and this is none of them, or its content is something else.";
    not(ResultCode::NotSupported, format!("{} was not read. {what}", short(name)))
}

/// Why nothing was read.
pub fn problem(name: &str, failed: &Failed) -> ActionResult {
    let (code, why) = match failed {
        Failed::Problem(Problem::Locked) => (ResultCode::NotSupported, "it opens only with a password."),
        Failed::Problem(Problem::Damaged) => (ResultCode::Failed, "it is damaged, or it is not what its name says."),
        Failed::Problem(Problem::NoText) => (
            ResultCode::NotSupported,
            "it holds no text, only pictures. It may be a scan, and those can't be read yet.",
        ),
        Failed::Problem(Problem::OldHindi) => (
            ResultCode::NotSupported,
            "its Hindi is written with an old typeface such as Kruti Dev, which holds other letters than it shows.",
        ),
        Failed::Problem(Problem::TooLarge) => (ResultCode::NotSupported, "there is too much in it."),
        Failed::Broken => (ResultCode::Failed, "it could not be made out. Something may be wrong with the file."),
    };
    not(code, format!("{} was not read, because {why}", short(name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wish_becomes_a_file_or_a_sentence() {
        let wish = |text: &str| serde_json::from_str::<CreateDocumentParameters>(text).unwrap();
        let letter = r#"{"format":"FORMAT","title":"Leave","blocks":[{"kind":"heading","text":"Leave"},{"kind":"paragraph","text":"मैं सोमवार को नहीं आऊँगा।"}]}"#;
        assert!(document(&wish(&letter.replace("FORMAT", "pdf"))).unwrap().starts_with(b"%PDF-"));
        let word = document(&wish(&letter.replace("FORMAT", "docx"))).unwrap();
        assert!(word.starts_with(b"PK") && kind("leave.docx", &word) == Some(Kind::Word));
        // A list without a list
        assert!(
            document(&wish(r#"{"format":"docx","title":"x","blocks":[{"kind":"bullet_list"}]}"#))
                .unwrap_err()
                .contains("missing")
        );
        let sheet = r#"{"title":"Rent","sheets":[{"name":"Rent","columns":["Month","Rupees"],"rows":[["January","12000"]],"totals_row":["Rupees"]}]}"#;
        assert!(spreadsheet(&serde_json::from_str(sheet).unwrap()).unwrap().starts_with(b"PK"));
    }

    #[test]
    fn whatever_is_wrong_with_a_file_is_said_in_plain_words() {
        for failed in [Problem::Locked, Problem::Damaged, Problem::NoText, Problem::OldHindi, Problem::TooLarge]
            .map(Failed::Problem)
            .iter()
            .chain([&Failed::Broken])
        {
            let result = problem("offer.pdf", failed);
            assert!(!result.ok && result.summary.starts_with("offer.pdf was not read, because "), "{}", result.summary);
        }
        assert!(unknown("film.mp4").summary.contains("none of them"));
        assert!(unknown("Report 2009.doc").summary.contains("than Word files today"));
    }
}
