//! Apps and their windows (actions 1 to 4).

use std::path::Path;

use beckon_core::act::{
    pc::{App, Closed, Size, Window},
    results::Or,
};

/// The list of apps, which is kept up to date, and the order in which the windows were used.
pub struct Apps {}

impl Apps {
    pub fn new(_folder: &Path) -> Self {
        todo!()
    }

    pub fn all(&self) -> Vec<App> {
        todo!()
    }

    pub fn windows(&self, _own: &[isize]) -> Vec<Window> {
        todo!()
    }

    pub fn start(&self, _app: &App, _target: Option<&str>) -> Or<()> {
        todo!()
    }

    pub fn step(&self, _back: bool, _own: &[isize]) -> Or<Option<Window>> {
        todo!()
    }
}

pub fn in_use(_before: Option<isize>, _own: &[isize]) -> Option<Window> {
    todo!()
}

pub fn to_front(_window: &Window) -> Or<()> {
    todo!()
}

pub fn close(_window: &Window, _own: &[isize]) -> Or<Closed> {
    todo!()
}

pub fn resize(_window: &Window, _to: Size) -> Or<()> {
    todo!()
}

pub fn show_desktop() -> Or<bool> {
    todo!()
}
