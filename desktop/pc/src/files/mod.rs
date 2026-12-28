//! Files and folders (actions 13 to 18), what the other actions save, and the index of names.

use std::sync::Arc;

use beckon_core::act::{
    documents::Text,
    index::Index,
    pc::{Back, Item, Move, Moved, NoBin, Opening},
    results::Or,
    scope::{Folders, Known, Refused},
};

pub fn known(_which: Known) -> Option<String> {
    todo!()
}

pub fn may_allow(_path: &str) -> Result<String, Refused> {
    todo!()
}

pub fn item(_allowed: &Folders, _path: &str) -> Result<Item, Refused> {
    todo!()
}

pub fn could_move(_allowed: &Folders, _path: &str) -> Result<Item, Refused> {
    todo!()
}

pub fn taken(_folder: &str, _name: &str) -> bool {
    todo!()
}

pub fn opening(_item: &Item) -> Opening {
    todo!()
}

pub fn open(_allowed: &Folders, _path: &str, _show: bool) -> Or<()> {
    todo!()
}

pub fn new_folder(_allowed: &Folders, _parent: &str, _name: &str) -> Result<(Item, bool), Refused> {
    todo!()
}

pub fn move_all(_allowed: &Folders, _moves: &[Move]) -> Or<Vec<Moved>> {
    todo!()
}

pub fn no_bin(_item: &Item) -> Option<NoBin> {
    todo!()
}

pub fn recycle(_allowed: &Folders, _path: &str) -> Or<Moved> {
    todo!()
}

pub fn put_back(_allowed: &Folders, _moved: &Moved) -> Back {
    todo!()
}

pub fn show_bin() -> Or<()> {
    todo!()
}

pub fn read(_allowed: &Folders, _path: &str, _most: u64) -> Or<Vec<u8>> {
    todo!()
}

pub fn text_of(_name: &str, _content: Vec<u8>) -> Or<Text> {
    todo!()
}

pub fn save(_allowed: &Folders, _folder: &str, _name: &str, _content: &[u8]) -> Or<String> {
    todo!()
}

pub fn append(_allowed: &Folders, _path: &str, _text: &str) -> Or<()> {
    todo!()
}

/// Keeps the index as the disk is, on threads of its own that stay behind everything else.
pub struct Keeper {}

impl Keeper {
    /// Looks through all allowed folders, and from then on hears of every change.
    pub fn new(_index: Arc<Index>, _allowed: &Folders) -> Self {
        todo!()
    }

    /// The user has allowed another folder, or one less.
    pub fn follow(&self, _allowed: &Folders) {
        todo!()
    }
}
