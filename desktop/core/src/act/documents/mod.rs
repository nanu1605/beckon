//! The text of documents, and new ones (spec 10.3, actions 18 to 20).

use serde::{Deserialize, Serialize};

/// What was read of a document: plain text with a little Markdown, "#" for headings, "-" for the items of a list, and " | " between
/// the cells of a row.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Text {
    pub text: String,
    /// There was more than the limits allow.
    pub cut: bool,
    /// How many pages, slides or sheets the file has.
    pub parts: usize,
    /// Pages that are only a picture, or whose letters nobody can make out.
    pub unreadable: Vec<usize>,
}
