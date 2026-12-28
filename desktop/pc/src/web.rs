//! Web pages, and the program for mail (actions 22 to 24).

use std::path::Path;

use beckon_core::act::{pc::Program, results::Or};

pub fn open_address(_address: &str) -> Or<()> {
    todo!()
}

pub fn program_for(_kind: &str) -> Option<Program> {
    todo!()
}

pub fn open_draft(_content: &[u8], _folder: &Path) -> Or<()> {
    todo!()
}
