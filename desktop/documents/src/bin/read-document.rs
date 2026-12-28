//! Stands in for the app in the tests: it reads a document in a second process of itself.
//!
//!     read-document <file>        the text, or what is wrong with the file

use std::{env, process::exit};

use beckon_documents::read::{Limits, child, kind};

fn main() {
    // The app does the same in the first line of its `main`.
    if let Some(code) = child::serve() {
        exit(code);
    }
    let path = env::args().nth(1).expect("name a file");
    let bytes = std::fs::read(&path).expect("the file can be read");
    let Some(kind) = kind(&path, &bytes) else {
        println!("UNKNOWN");
        exit(2)
    };
    let me = env::current_exe().expect("the place of this program");
    match child::read(&me, kind, bytes, Limits::default(), child::Leash::default()) {
        Ok(text) => print!("{}", text.text),
        Err(failed) => {
            println!("{failed:?}");
            exit(2)
        }
    }
}
