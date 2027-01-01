//! Files and folders (actions 13 to 18), what the other actions save, and the index of names.
//!
//! | Module | What it does |
//! |---|---|
//! | `scope` | The only way to a file: whether it lies in an allowed folder, and holding it until the action is over |
//! | `disk` | Where a path really leads, what is in a folder, and a rename that never overwrites |
//! | `why` | What an error of Windows means for the user |
//! | `open`, `programs` | What opening something would do, opening and showing it, and the program for that |
//! | `moves`, `bin`, `back` | Moving, the Recycle Bin, and the way back from both |
//! | `content` | Reading, saving, and adding to a text |
//! | `keeper`, `scan`, `watch`, `recent` | The index of names: a look through everything, every change, and what was used lately |

use std::time::Duration;

use beckon_core::act::{
    documents::{self, Limits, Text, child},
    index::Entry,
    paths::{join, split},
    pc::Item,
    results::Or,
    scope::{Folders, Refused},
};

use crate::shell;

mod back;
mod bin;
mod content;
mod disk;
mod keeper;
mod moves;
mod open;
pub(crate) mod programs;
mod recent;
mod scan;
mod scope;
#[cfg(test)]
mod tests;
mod watch;
mod why;

pub use self::{
    back::put_back,
    bin::{no_bin, recycle},
    content::{append, read, save},
    keeper::Keeper,
    moves::move_all,
    open::{open, opening, show_bin},
    scope::known,
};

/// A server that is switched off can keep a simple question waiting for half a minute.
const PATIENCE: Duration = Duration::from_secs(10);

/// The last name in a path. The top of a disk has only its letter.
fn name_of(path: &str) -> &str {
    split(path).map_or(path, |(_, name)| name)
}

/// Asks something about files on a thread of its own.
fn ask<T: Send + 'static>(what: impl FnOnce() -> Result<T, Refused> + Send + 'static) -> Result<T, Refused> {
    shell::with_com(PATIENCE, what).unwrap_or(Err(Refused::Silent))
}

pub fn may_allow(path: &str) -> Result<String, Refused> {
    let path = path.to_owned();
    ask(move || scope::may_allow(&path))
}

pub fn item(allowed: &Folders, path: &str) -> Result<Item, Refused> {
    let (allowed, path) = (allowed.clone(), path.to_owned());
    ask(move || Ok(scope::Grounds::now(&allowed).existing(&path, scope::Use::Look)?.item))
}

pub fn inside(allowed: &Folders, folder: &str) -> Result<Vec<Entry>, Refused> {
    let (allowed, folder) = (allowed.clone(), folder.to_owned());
    ask(move || scope::Grounds::now(&allowed).inside(&folder))
}

pub fn could_move(allowed: &Folders, path: &str) -> Result<Item, Refused> {
    let (allowed, asked) = (allowed.clone(), path.to_owned());
    let item = ask(move || Ok(scope::Grounds::now(&allowed).existing(&asked, scope::Use::Move)?.item));
    item.map_err(|refused| why::with_names(refused, path))
}

pub fn taken(folder: &str, name: &str) -> bool {
    let path = join(folder, name);
    // If nobody answers, the action itself will find out, and it never overwrites anything.
    shell::with_com(PATIENCE, move || disk::is_there(&path)).unwrap_or(false)
}

pub fn new_folder(allowed: &Folders, parent: &str, name: &str) -> Result<(Item, bool), Refused> {
    let (allowed, parent, name) = (allowed.clone(), parent.to_owned(), name.to_owned());
    ask(move || {
        let grounds = scope::Grounds::now(&allowed);
        let (folder, is_new) = grounds.new_folder(&grounds.folder(&parent)?, &name)?;
        Ok((folder.item, is_new))
    })
}

/// The text of a document. This program starts itself once more for it, and that second one limits its own memory and time before it
/// sees the first byte, because every reader can be brought down by some file.
pub fn text_of(name: &str, content: Vec<u8>, limits: Limits) -> Or<Text> {
    let kind = documents::kind(name, &content).ok_or_else(|| documents::unknown(name))?;
    let program = std::env::current_exe().map_err(|_| documents::problem(name, &child::Failed::Broken))?;
    child::read(&program, kind, content, limits, child::Leash::default())
        .map_err(|failed| documents::problem(name, &failed))
}
