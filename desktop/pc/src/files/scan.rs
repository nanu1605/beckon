//! Looks through folders with everything below them. It opens no file, so nothing is fetched from the cloud.

use std::{io, time::Instant};

use beckon_core::act::{
    index::Entry,
    paths::{join, same},
};
use windows::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN, THREAD_MODE_BACKGROUND_END,
};

use super::disk::{Found, list};

/// Folders that nobody searches. They hold more files than all the others together.
const FOR_PROGRAMS: [&str; 13] = [
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    "__pycache__",
    ".venv",
    ".tox",
    ".gradle",
    ".cache",
    ".next",
    ".terraform",
    "bower_components",
    ".dropbox.cache",
];

pub fn is_for_programs(name: &str) -> bool {
    FOR_PROGRAMS.iter().any(|other| same(other, name))
}

/// The work of this thread, its disk access and its memory come after everything else that the PC does. The same for the whole program
/// would leave it 32 MB of memory and make the voice stutter, so that must never be used.
struct Behind;

impl Behind {
    fn go() -> Self {
        // SAFETY: this changes only the thread that calls it.
        let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
        Self
    }
}

impl Drop for Behind {
    fn drop(&mut self) {
        // SAFETY: as above.
        let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END) };
    }
}

/// Lists a folder behind everything else. Only the disk is asked this way: a thread that comes last must not hold a lock for which the
/// user waits.
pub fn list_quietly(folder: &str) -> io::Result<Vec<Found>> {
    let _behind = Behind::go();
    list(folder)
}

/// What there is in a folder and below it.
#[derive(Default)]
pub struct Sum {
    pub size: u64,
    /// Something in it is only in the cloud.
    pub cloud: bool,
    /// The letters of the longest path.
    pub longest: usize,
    /// The time was over before everything was counted, so there may be more.
    pub cut: bool,
}

/// Goes through everything in a folder and below it, also what is hidden, for as long as there is time. False if there may be more.
pub fn go_through(folder: &str, until: Instant, mut see: impl FnMut(&str, &Entry)) -> bool {
    let mut open = vec![folder.to_owned()];
    while let Some(folder) = open.pop() {
        for Found { entry, link, .. } in list(&folder).unwrap_or_default() {
            let path = join(&folder, &entry.name);
            see(&path, &entry);
            // To list a folder that is only in the cloud, a server would have to be asked. And a link leads elsewhere.
            if entry.folder && !entry.cloud && !link {
                open.push(path);
            }
        }
        if Instant::now() >= until && !open.is_empty() {
            return false;
        }
    }
    true
}

pub fn sum(folder: &str, until: Instant) -> Sum {
    let mut sum = Sum::default();
    let is_all = go_through(folder, until, |path, entry| {
        sum.size += entry.size;
        sum.cloud |= entry.cloud;
        sum.longest = sum.longest.max(path.encode_utf16().count());
    });
    Sum { cut: !is_all, ..sum }
}
