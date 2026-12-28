//! The way back: undo for what was moved, renamed or recycled, and for a move that broke off in the middle.

use std::{fs, thread, time::Duration};

use beckon_core::act::{
    paths::{free_name, join, same, split},
    pc::{Back, Item, Moved},
    scope::{Folders, Refused},
};
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_NOT_SAME_DEVICE, WIN32_ERROR},
        Storage::FileSystem::FILE_READ_ATTRIBUTES,
        UI::Shell::{SHCNE_CREATE, SHCNE_ID, SHCNE_MKDIR, SHCNE_UPDATEDIR, SHCNF_PATHW, SHChangeNotify},
    },
    core::{HSTRING, Result},
};

use super::{
    disk::{self, Found, carry, exact, is_there, item_at, make_folder_like, remove_empty_folder, rename},
    scope::{Grounds, Held, Use},
};
use crate::{
    file_rules,
    shell::{self, Pulse, wait},
};

/// So long a virus scanner may have something open.
const A_MOMENT: Duration = Duration::from_secs(1);

/// Puts something back that was moved or recycled. It never overwrites anything, and touches nothing that is another file by now.
pub fn put_back(allowed: &Folders, moved: &Moved) -> Back {
    let (allowed, moved, pulse) = (allowed.clone(), moved.clone(), Pulse::default());
    let goes_on = pulse.clone();
    shell::with_com_while(&pulse, move || home(&Grounds::now(&allowed), &moved, &goes_on)).unwrap_or(Back::Failed)
}

fn home(grounds: &Grounds, moved: &Moved, pulse: &Pulse) -> Back {
    let is_recycled = file_rules::in_the_bin(&moved.now.path);
    // The bin is hidden and lies outside of all allowed folders. Only what this app has put into it is taken out, by its place there.
    let there = if is_recycled {
        item_at(&moved.now.path).ok_or(Refused::Gone).map(|item| (item, None))
    } else {
        grounds.existing(&moved.now.path, Use::Move).map(|held| (held.item.clone(), Some(held)))
    };
    let (now, held) = match there {
        Ok(there) => there,
        Err(Refused::Gone) => return Back::Gone,
        Err(_) => return Back::Failed,
    };
    let state = file_rules::found(&moved.now, &now);
    if state == Back::Another {
        return state;
    }
    let Some((folder, name)) = split(&moved.from) else { return Back::Failed };
    let Ok(folder) = grounds.folder_or_new(folder) else { return Back::Failed };
    let Some(target) = settle(grounds, &now, held, &folder, name, pulse) else { return Back::Failed };
    if is_recycled {
        tidy_the_bin(&moved.now.path, &target, now.folder);
    }
    // What the user has to know first is that it has another name now.
    if same(&target, &join(&folder.item.path, name)) { state } else { Back::Renamed(target) }
}

/// Moves it into the folder under its old name, or under the next free one. Returns where it is.
fn settle(
    grounds: &Grounds,
    now: &Item,
    held: Option<Held>,
    folder: &Held,
    name: &str,
    pulse: &Pulse,
) -> Option<String> {
    let mut held = held;
    for _ in 0..10 {
        let is_taken = |name: &str| {
            let path = join(&folder.item.path, name);
            // If only the letters of its own name have changed, the old name is free.
            !same(&path, &now.path) && is_there(&path)
        };
        let name = free_name(name, now.folder, is_taken)?;
        let target = grounds.path_in(folder, &name).ok()?;
        match rename(&now.path, &target).map_err(|error| WIN32_ERROR::from_error(&error)) {
            Ok(()) => {}
            // Somebody has taken the name in the last moment. Then the next one is tried.
            Err(Some(ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS)) => continue,
            Err(Some(ERROR_NOT_SAME_DEVICE)) => {
                // On some disks, nothing is deleted before the last one lets go of it.
                drop(held.take());
                if !bring(&now.path, &target, pulse) {
                    // All of it or nothing.
                    bring(&target, &now.path, pulse);
                    return None;
                }
            }
            // A virus scanner may have it open for a moment.
            Err(_) => {
                thread::sleep(Duration::from_millis(100));
                continue;
            }
        }
        return item_at(&target).filter(|arrived| file_rules::arrived(now, arrived)).map(|_| target);
    }
    None
}

/// Brings something from one place to another where nothing else is, also when a part of it is there already: a move to another disk
/// may have broken off in the middle. True if all of it is there and nothing is left behind.
///
/// It never overwrites. If a file is there already, only `remove_copy` decides whether the other one may go. So `to` has to be free, or
/// the place where the thing was before.
pub fn bring(from: &str, to: &str, pulse: &Pulse) -> bool {
    let Some(there) = item_at(from) else { return !is_there(from) && is_there(to) };
    let arrived = item_at(to);
    if arrived.is_none() {
        match in_one_step(from, to) {
            // To another disk, it goes piece by piece.
            Ok(false) => {}
            done => return done.is_ok(),
        }
    }
    if !Found::at(from).is_ok_and(|found| !found.link) {
        // Whoever goes through a link takes things from somewhere else.
        return false;
    }
    if there.folder {
        let has_place = arrived.map_or_else(|| make_folder_like(from, to).is_ok(), |arrived| arrived.folder);
        // On some disks, what was in it is there until the last program has let go of it.
        return has_place && bring_all(from, to, pulse) && wait(A_MOMENT, || remove_empty_folder(from).is_ok());
    }
    // Windows copies the file, and then it takes the old one away if it can.
    let has_arrived = arrived.is_some() || carry(from, to, pulse).is_ok();
    has_arrived && (!is_there(from) || remove_copy(from, to))
}

/// Deletes a file if another one is the same by size and time: then one of them was copied from the other. Nothing else in this app
/// deletes a file of the user for good.
pub fn remove_copy(copy: &str, other: &str) -> bool {
    let is_same = |other: Item| item_at(copy).is_some_and(|copy| file_rules::is_same_content(&copy, &other));
    item_at(other).is_some_and(is_same)
        && !is_one_file(copy, other)
        && wait(A_MOMENT, || fs::remove_file(exact(copy)).is_ok())
}

/// Everything in a folder. Whatever can go, goes, also when something before it could not.
fn bring_all(from: &str, to: &str, pulse: &Pulse) -> bool {
    let bring = |Found { entry, .. }: &Found| {
        pulse.beat();
        bring(&join(from, &entry.name), &join(to, &entry.name), pulse)
    };
    disk::list(from).is_ok_and(|inside| inside.iter().filter(|found| !bring(found)).count() == 0)
}

/// Whether it could be moved as a whole. False if it has to go to another disk. A virus scanner may have it open for a moment.
fn in_one_step(from: &str, to: &str) -> Result<bool> {
    let mut last = Ok(true);
    for _ in 0..5 {
        last = rename(from, to).map(|()| true);
        match &last {
            Ok(_) => break,
            Err(error) if WIN32_ERROR::from_error(error) == Some(ERROR_NOT_SAME_DEVICE) => return Ok(false),
            Err(_) => thread::sleep(Duration::from_millis(200)),
        }
    }
    last
}

/// Whether two paths lead to one file. If nobody can tell, they do.
fn is_one_file(one: &str, other: &str) -> bool {
    let real = |path: &str| {
        let file = disk::open(path, FILE_READ_ATTRIBUTES, disk::ALL, true).ok()?;
        Some((disk::kernel_path(&file).ok()?, disk::item(String::new(), &file).ok()?.identity))
    };
    match (real(one), real(other)) {
        (Some((one, first)), Some((other, second))) => same(&one, &other) || (first.is_some() && first == second),
        _ => true,
    }
}

/// The bin keeps a note beside each file. Every other way out of the bin leaves it behind, and then the bin shows a file that is not
/// there any more.
fn tidy_the_bin(was: &str, is: &str, folder: bool) {
    if let Some(note) = file_rules::note_of(was) {
        let _ = fs::remove_file(exact(&note));
    }
    let tell = |what: SHCNE_ID, path: &str| {
        let path = HSTRING::from(path);
        // SAFETY: the text lives until the call returns.
        unsafe { SHChangeNotify(what, SHCNF_PATHW, Some(path.as_ptr().cast()), None) };
    };
    tell(if folder { SHCNE_MKDIR } else { SHCNE_CREATE }, is);
    if let Some((bin, _)) = split(was) {
        tell(SHCNE_UPDATEDIR, bin);
    }
}
