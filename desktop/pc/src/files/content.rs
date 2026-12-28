//! What is in a file: reading it (action 18), saving a new one, and adding to a text.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    os::windows::fs::OpenOptionsExt,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use beckon_core::{
    act::{
        paths::{self, free_name, join, same},
        results::{Or, not, short},
        scope::{Folders, Refused},
    },
    secret::random_text,
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, WIN32_ERROR},
        Storage::FileSystem::{FILE_READ_DATA, FILE_SHARE_READ, FILE_WRITE_DATA},
    },
    core::Error,
};

use super::{
    disk::{exact, is_there, kernel_path, rename},
    name_of,
    scope::{Grounds, Held, Use},
    why::{is_offline, trouble, why, with_names},
};
use crate::{file_rules, shell};

/// A file that is only in the cloud has to be fetched first, and a server may be slow.
const PATIENCE: Duration = Duration::from_secs(20);

pub fn read(allowed: &Folders, path: &str, most: u64) -> Or<Vec<u8>> {
    let is_away = Arc::new(AtomicBool::new(false));
    let (away, allowed, path) = (Arc::clone(&is_away), allowed.clone(), path.to_owned());
    let name = name_of(&path).to_owned();
    let work = move || {
        let held = Grounds::now(&allowed).existing(&path, Use::Read);
        let held = held.map_err(|why| with_names(why, &path).result(name_of(&path)))?;
        away.store(held.item.cloud, Ordering::Relaxed);
        take(held, most)
    };
    shell::with_com(PATIENCE, work).unwrap_or_else(|| {
        Err(if is_away.load(Ordering::Relaxed) {
            // It is still being fetched, although nobody waits for it any more.
            let summary =
                format!("{} is only in the cloud, and Windows is still fetching it. Try again soon.", short(&name));
            not(ResultCode::Timeout, summary)
        } else {
            Refused::Silent.result(&name)
        })
    })
}

fn take(held: Held, most: u64) -> Or<Vec<u8>> {
    let name = short(name_of(&held.item.path));
    if held.item.folder {
        return Err(not(ResultCode::NotSupported, format!("{name} is a folder, and only a file can be read.")));
    }
    let too_large = || {
        let summary =
            format!("{name} is larger than {}, and that is the most that can be read.", file_rules::size(most));
        not(ResultCode::NotSupported, summary)
    };
    if held.item.size > most {
        return Err(too_large());
    }
    let mut content = Vec::new();
    // It may grow while it is read.
    held.file
        .take(most.saturating_add(1))
        .read_to_end(&mut content)
        .map_err(|error| cannot_read(error, &held.item.path))?;
    if content.len() as u64 > most { Err(too_large()) } else { Ok(content) }
}

fn cannot_read(error: io::Error, path: &str) -> ActionResult {
    let error = Error::from(error);
    if is_offline(&error) { trouble(error, path) } else { why(error).result(name_of(path)) }
}

/// Saves something new, completely or not at all. Returns its path.
pub fn save(allowed: &Folders, folder: &str, name: &str, content: &[u8]) -> Or<String> {
    let (allowed, folder, content) = (allowed.clone(), folder.to_owned(), content.to_vec());
    let (wanted, called) = (name.to_owned(), name.to_owned());
    shell::with_com(PATIENCE, move || write_new(&Grounds::now(&allowed), &folder, &wanted, &content))
        .unwrap_or_else(|| Err(Refused::Silent.result(&called)))
}

/// A file that is not complete yet. It goes away if it never gets its name.
struct Unfinished(String);

impl Drop for Unfinished {
    fn drop(&mut self) {
        let _ = fs::remove_file(exact(&self.0));
    }
}

fn write_new(grounds: &Grounds, folder: &str, name: &str, content: &[u8]) -> Or<String> {
    let folder = grounds.folder_or_new(folder).map_err(|why| why.result(name_of(folder)))?;
    let is_right = paths::check_new_name(name).map_err(Refused::Path).and_then(|()| grounds.path_in(&folder, name));
    let path = is_right.map_err(|why| why.result(name))?;
    let draft = Unfinished(join(&folder.item.path, &format!("~{}.tmp", random_text(9))));
    let written = File::create_new(exact(&draft.0)).and_then(|mut file| {
        file.write_all(content)?;
        // Before it gets its name, all of it has to be on the disk: the power may fail.
        file.sync_all()
    });
    written.map_err(|error| trouble(error, &path))?;
    let mut last = None;
    for _ in 0..20 {
        let free = free_name(name, false, |name| is_there(&join(&folder.item.path, name)));
        let path = grounds.path_in(&folder, &free.unwrap_or_default()).map_err(|why| why.result(name))?;
        match rename(&draft.0, &path) {
            Ok(()) => return Ok(path),
            // Somebody has taken the name in the last moment. Then the next one is tried.
            Err(error) if matches!(WIN32_ERROR::from_error(&error), Some(ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS)) => {
                last = Some(error);
            }
            // A virus scanner looks at every new file, and holds it for a moment.
            Err(error) => {
                last = Some(error);
                thread::sleep(Duration::from_millis(100));
            }
        }
    }
    Err(last.map_or_else(|| Refused::Other.result(name), |error| trouble(error, &path)))
}

/// Adds to the end of a text file, on a line of its own.
pub fn append(allowed: &Folders, path: &str, text: &str) -> Or<()> {
    let (allowed, path, text) = (allowed.clone(), path.to_owned(), text.to_owned());
    let name = name_of(&path).to_owned();
    shell::with_com(PATIENCE, move || add(&Grounds::now(&allowed), &path, &text))
        .unwrap_or_else(|| Err(Refused::Silent.result(&name)))
}

fn add(grounds: &Grounds, path: &str, text: &str) -> Or<()> {
    let name = name_of(path);
    let held = grounds.existing(path, Use::Look).map_err(|why| why.result(name))?;
    let path = &held.item.path;
    let not_text = || {
        let summary = format!("{} is no plain text in UTF-8, so nothing was added.", short(name));
        not(ResultCode::NotSupported, summary)
    };
    if held.item.folder {
        return Err(not_text());
    }
    if held.file.metadata().is_ok_and(|facts| facts.permissions().readonly()) {
        let summary = format!("{} is marked as read-only, so nothing was added.", short(name));
        return Err(not(ResultCode::Failed, summary));
    }
    // Nobody else may write into it meanwhile.
    let mut file = OpenOptions::new()
        .access_mode(FILE_READ_DATA.0 | FILE_WRITE_DATA.0)
        .share_mode(FILE_SHARE_READ.0)
        .open(exact(path))
        .map_err(|error| trouble(error, path))?;
    // It was opened once more, and somebody may have put a link in its place since the look.
    if !kernel_path(&file).is_ok_and(|real| same(&real, &held.real)) {
        return Err(Refused::Link.result(name));
    }
    let (begin, end, length) = both_ends(&mut file).map_err(|error| trouble(error, path))?;
    let more = file_rules::addition(&begin, &end, text).ok_or_else(not_text)?;
    let added = file.seek(SeekFrom::Start(length)).and_then(|_| file.write_all(more.as_bytes()));
    added.and_then(|()| file.sync_all()).map_err(|error| {
        // Half a sentence is worse than none.
        let _ = file.set_len(length);
        trouble(error, path)
    })
}

/// The first and the last part of a file, and its length.
fn both_ends(file: &mut File) -> io::Result<(Vec<u8>, Vec<u8>, u64)> {
    const PART: u64 = 64 * 1024;
    let length = file.metadata()?.len();
    let mut read = |from: u64| {
        let mut part = Vec::new();
        file.seek(SeekFrom::Start(from))?;
        Read::by_ref(file).take(PART).read_to_end(&mut part)?;
        Ok::<_, io::Error>(part)
    };
    Ok((read(0)?, read(length.saturating_sub(PART))?, length))
}
