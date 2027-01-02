//! What starts together with Windows, as the Task Manager lists it, for action 34. It only reads, and only what every user may read.

use std::fs;

use windows::{
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
        Storage::Packaging::Appx::GetPackagesByPackageFamily,
        System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY, KEY_WOW64_64KEY},
        UI::Shell::{FOLDERID_CommonStartup, FOLDERID_Startup, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    },
    core::{GUID, HSTRING},
};

use crate::{registry, shell::take};

pub(super) const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const SWITCHES: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved";
const STORE: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData";

/// The names of all that is switched on.
pub fn names() -> Vec<String> {
    let mut all = Vec::new();
    for (root, view, switches) in [
        (HKEY_CURRENT_USER, KEY_WOW64_64KEY, "Run"),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY, "Run"),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY, "Run32"),
    ] {
        let names = registry::values(root, RUN, view).into_iter().filter(|name| !name.is_empty());
        all.extend(names.filter(|name| is_on(root, switches, name)));
    }
    for (root, folder) in [(HKEY_CURRENT_USER, FOLDERID_Startup), (HKEY_LOCAL_MACHINE, FOLDERID_CommonStartup)] {
        let files = files(&folder).into_iter().filter(|file| is_on(root, "StartupFolder", file));
        all.extend(files.map(|file| file.rsplit_once('.').map_or(file.as_str(), |(stem, _)| stem).to_owned()));
    }
    all.extend(from_the_store());
    all
}

/// Whether the switch in the Task Manager is on. Without an entry, it is. Microsoft does not describe the entry. Firefox reads it like
/// this too: an even first byte means on, and an odd one off.
pub(super) fn is_on(root: HKEY, kind: &str, name: &str) -> bool {
    registry::first_byte(root, &format!(r"{SWITCHES}\{kind}"), name).is_none_or(|first| first.is_multiple_of(2))
}

/// Apps from the Store have a switch of their own: 2 is on, and 4 is on by a rule. What an app has left behind when it was removed does
/// not count.
fn from_the_store() -> Vec<String> {
    let is_started = |family: &String| {
        let place = format!(r"{STORE}\{family}");
        let tasks = registry::keys(HKEY_CURRENT_USER, &place, KEY_WOW64_64KEY).into_iter();
        let mut states =
            tasks.filter_map(|task| registry::number(HKEY_CURRENT_USER, &format!(r"{place}\{task}"), "State"));
        states.any(|state| matches!(state, 2 | 4)) && is_installed(family)
    };
    let families = registry::keys(HKEY_CURRENT_USER, STORE, KEY_WOW64_64KEY).into_iter().filter(is_started);
    // "Microsoft.YourPhone_8wekyb3d8bbwe" is all that is known of its name here.
    families
        .map(|family| {
            let name = family.split('_').next().unwrap_or(&family);
            name.rsplit('.').next().unwrap_or(name).to_owned()
        })
        .collect()
}

fn is_installed(family: &str) -> bool {
    let (mut count, mut length) = (0, 0);
    // SAFETY: the call only counts, because it gets no room for names.
    let result =
        unsafe { GetPackagesByPackageFamily(&HSTRING::from(family), &raw mut count, None, &raw mut length, None) };
    (result == ERROR_SUCCESS || result == ERROR_INSUFFICIENT_BUFFER) && count > 0
}

fn files(folder: &GUID) -> Vec<String> {
    // SAFETY: the id is a constant, and the text is taken over.
    let Ok(path) = (unsafe { SHGetKnownFolderPath(&raw const *folder, KF_FLAG_DEFAULT, None) }) else {
        return Vec::new();
    };
    let entries = fs::read_dir(take(path)).into_iter().flatten().flatten();
    let files = entries.filter(|entry| entry.file_type().is_ok_and(|kind| !kind.is_dir()));
    files.filter_map(|entry| entry.file_name().into_string().ok()).filter(|name| name != "desktop.ini").collect()
}
