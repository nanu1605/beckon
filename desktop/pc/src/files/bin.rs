//! Into the Recycle Bin, and never past it (action 17).
//!
//! `IFileOperation::DeleteItem` deletes for good whatever does not fit into the bin, and nothing stops it for a file that is too large.
//! `ITransferSource::RecycleItem` can only recycle. What it cannot recycle stays where it is, and it says why.

use std::time::{Duration, Instant};

use beckon_core::act::{
    paths::LONGEST_FOR_THE_SHELL,
    pc::{Item, Moved, NoBin},
    results::{Or, not, short},
    scope::{Folders, Refused},
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Storage::FileSystem::{
            FILE_READ_ATTRIBUTES, GetDriveTypeW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
        },
        System::{
            Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
            WindowsProgramming::DRIVE_FIXED,
        },
        UI::Shell::{
            BHID_Transfer, COPYENGINE_E_RECYCLE_BIN_NOT_FOUND, COPYENGINE_E_RECYCLE_FORCE_NUKE,
            COPYENGINE_E_RECYCLE_PATH_TOO_LONG, COPYENGINE_E_RECYCLE_SIZE_TOO_BIG, FOLDERID_RecycleBinFolder,
            IShellItem, ITransferSource, KF_FLAG_DEFAULT, SHGetKnownFolderItem, TSF_NORMAL,
        },
    },
    core::{Error, HSTRING, PCWSTR, Result},
};

use super::{
    disk::{self, is_there, item_at},
    name_of,
    scan::{Sum, sum},
    scope::{Grounds, Use},
    why::{number, trouble, trouble_with_folder, with_names},
};
use crate::{file_rules, shell};

/// After a look of this length, not to have seen everything in a folder is a reason too.
const LONG: Duration = Duration::from_secs(30);

/// Why something cannot go into the bin, as far as one can know before. For a folder, everything in it counts that can be seen within this time.
pub fn no_bin(item: &Item, within: Duration) -> Option<NoBin> {
    let item = item.clone();
    let look = move || {
        let file = disk::open(&item.path, FILE_READ_ATTRIBUTES, disk::ALL, false).ok()?;
        let path = disk::plain_path(&file).unwrap_or_else(|| item.path.clone());
        let inside = if item.folder { sum(&path, Instant::now() + within) } else { Sum::default() };
        obstacle(&item, &path, &inside).or((inside.cut && within >= LONG).then_some(NoBin::TooMuch))
    };
    shell::with_com(within + Duration::from_secs(2), look).flatten()
}

/// `path` has no link in it, so it says on which disk the thing is.
fn obstacle(item: &Item, path: &str, inside: &Sum) -> Option<NoBin> {
    const POLICY: &str = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";
    if item.cloud || inside.cloud {
        return Some(NoBin::Cloud);
    }
    if path.encode_utf16().count().max(inside.longest) > LONGEST_FOR_THE_SHELL {
        return Some(NoBin::TooLong);
    }
    let Some(settings) = settings_of_the_bin(path) else { return Some(NoBin::Drive) };
    let is_on = |root, key: &str, name: &str| number(root, key, name) == Some(1);
    if is_on(HKEY_LOCAL_MACHINE, POLICY, "NoRecycleFiles")
        || is_on(HKEY_CURRENT_USER, POLICY, "NoRecycleFiles")
        || is_on(HKEY_CURRENT_USER, &settings, "NukeOnDelete")
    {
        return Some(NoBin::Off);
    }
    // In megabytes
    let room = number(HKEY_CURRENT_USER, &settings, "MaxCapacity").map(|room| u64::from(room) << 20);
    room.is_some_and(|room| item.size + inside.size >= room).then_some(NoBin::TooLarge)
}

/// Where the user's settings for the bin of a disk stand in the registry. Only a disk that stays in the PC has a bin.
pub fn settings_of_the_bin(path: &str) -> Option<String> {
    let (mut top, mut volume) = ([0; 300], [0; 60]);
    // SAFETY: the texts live until the calls return, and Windows writes no more than there is room for.
    unsafe {
        GetVolumePathNameW(&HSTRING::from(path), &mut top).ok()?;
        if GetDriveTypeW(PCWSTR(top.as_ptr())) != DRIVE_FIXED {
            return None;
        }
        // Without a name, nothing is known about its bin, and then the bin itself has to say no.
        let _ = GetVolumeNameForVolumeMountPointW(PCWSTR(top.as_ptr()), &mut volume);
    }
    // "\\?\Volume{…}\"
    let volume = shell::until_zero(&volume);
    let id = volume.find('{').and_then(|at| volume.get(at..)).unwrap_or_default().trim_end_matches('\\');
    Some(format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{id}"))
}

pub fn recycle(allowed: &Folders, path: &str) -> Or<Moved> {
    let (allowed, path, name) = (allowed.clone(), path.to_owned(), name_of(path).to_owned());
    shell::with_shell(Duration::from_secs(5 * 60), move || put_in(&Grounds::now(&allowed), &path))
        .unwrap_or_else(|| Err(Refused::Silent.result(&name)))
}

fn put_in(grounds: &Grounds, path: &str) -> Or<Moved> {
    let name = short(name_of(path));
    let held = grounds.existing(path, Use::Move).map_err(|why| with_names(why, path).result(&name))?;
    let plain = held.plain_path();
    let inside = if held.item.folder { sum(&plain, Instant::now() + Duration::from_secs(60)) } else { Sum::default() };
    if let Some(why) = obstacle(&held.item, &plain, &inside) {
        return Err(sentence(why, &name));
    }
    if inside.cut {
        // What nobody has seen may be only in the cloud, and then it would not be in this bin.
        return Err(sentence(NoBin::TooMuch, &name));
    }
    let recycled = shell_recycles(&plain);
    let before = held.item.clone();
    drop(held);
    match recycled {
        // It is done only if the thing itself lies in the bin.
        Ok(now) => {
            let now =
                item_at(&now).filter(|now| file_rules::in_the_bin(&now.path) && file_rules::arrived(&before, now));
            let summary =
                || format!("Windows has taken {name} away, but it is not where it should be in the Recycle Bin.");
            now.map(|now| Moved { from: before.path, now }).ok_or_else(|| not(ResultCode::Failed, summary()))
        }
        Err(error) if is_there(&before.path) => Err(match reason(&error) {
            Some(why) => sentence(why, &name),
            None if before.folder => trouble_with_folder(error, &plain),
            None => trouble(error, &plain),
        }),
        Err(_) => Err(not(
            ResultCode::Failed,
            format!("{name} is gone, and Windows does not say whether it is in the Recycle Bin."),
        )),
    }
}

/// Returns where it is in the bin. For a thread of the shell.
pub fn shell_recycles(path: &str) -> Result<String> {
    let item = shell::item(path)?;
    // SAFETY: all of it belongs to this thread and frees itself.
    let recycled: IShellItem = unsafe {
        let bin: IShellItem = SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)?;
        let folder: ITransferSource = item.GetParent()?.BindToHandler(None, &BHID_Transfer)?;
        folder.RecycleItem(&item, &bin, TSF_NORMAL.0.cast_unsigned())?
    };
    shell::path_of(&recycled)
}

/// The shell's own words. Windows has no text for these numbers, and for some a wrong one.
fn reason(error: &Error) -> Option<NoBin> {
    match error.code() {
        COPYENGINE_E_RECYCLE_BIN_NOT_FOUND => Some(NoBin::Drive),
        COPYENGINE_E_RECYCLE_FORCE_NUKE => Some(NoBin::Off),
        COPYENGINE_E_RECYCLE_SIZE_TOO_BIG => Some(NoBin::TooLarge),
        COPYENGINE_E_RECYCLE_PATH_TOO_LONG => Some(NoBin::TooLong),
        _ => None,
    }
}

fn sentence(why: NoBin, name: &str) -> ActionResult {
    let why = match why {
        NoBin::Drive => "is on a drive without a Recycle Bin",
        NoBin::Off => "would be gone for good, because the Recycle Bin is switched off",
        NoBin::TooLarge => "is too large for the Recycle Bin",
        NoBin::TooLong => "lies too deep in its folders for the Recycle Bin",
        NoBin::Cloud => "is only in the cloud, so it cannot go into the Recycle Bin of this PC",
        NoBin::TooMuch => "holds so much that nobody could look through it",
    };
    not(ResultCode::NotSupported, format!("{name} {why}. It was not deleted."))
}
