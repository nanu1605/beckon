//! Documents for actions 18 to 20 (spec 10.3): `read` gets the text out of PDF, Word, Excel, PowerPoint and text files, and `write` makes
//! Excel, Word and PDF files, also in Hindi.
//!
//! A file can come from anybody. So reading happens in a process of its own, which limits its own memory and time (`read::child`).

pub mod read;
pub mod write;

/// The font of the PDFs that the app writes, with Latin and Devanagari: Mukta by Ek Type, SIL Open Font License 1.1 (fonts/OFL.txt).
pub static FONT: &[u8] = include_bytes!("../fonts/Mukta-Regular.ttf");
pub static FONT_BOLD: &[u8] = include_bytes!("../fonts/Mukta-SemiBold.ttf");
