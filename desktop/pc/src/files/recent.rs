//! What the user has opened lately. Windows leaves a shortcut in the folder "Recent" for each document that is opened from File Explorer
//! or from an "Open" window, and the time of the shortcut is that of the last use.

use std::{fs, os::windows::fs::MetadataExt};

use beckon_core::act::{paths, when::FileTime};
use windows::Win32::UI::Shell::FOLDERID_Recent;

use super::{open::shortcut, scope::folder_of_windows};

/// Nothing if the user has switched this off in Windows. For a thread of the shell.
pub fn used() -> Vec<(String, FileTime)> {
    let Some(folder) = folder_of_windows(&FOLDERID_Recent) else { return Vec::new() };
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let shortcuts = entries.filter(|entry| entry.path().extension().is_some_and(|end| end.eq_ignore_ascii_case("lnk")));
    let used = shortcuts.filter_map(|entry| {
        let (target, _) = shortcut(entry.path().to_str()?).ok()?;
        Some((paths::clean(&target).ok()?, entry.metadata().ok()?.last_write_time().cast_signed()))
    });
    used.collect()
}
