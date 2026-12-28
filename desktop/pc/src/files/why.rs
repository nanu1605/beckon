//! Why something with a file did not work: what Windows' numbers mean for the user, and which programs have the file open.

use std::{process, time::Duration};

use beckon_core::act::{
    paths,
    results::{not, short},
    scope::Refused,
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_BAD_NET_NAME, ERROR_BAD_NETPATH, ERROR_CLOUD_FILE_NETWORK_UNAVAILABLE,
            ERROR_CLOUD_FILE_PROVIDER_NOT_RUNNING, ERROR_CLOUD_FILE_REQUEST_TIMEOUT, ERROR_CLOUD_FILE_UNSUCCESSFUL,
            ERROR_DISK_FULL, ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND, ERROR_FILE_TOO_LARGE,
            ERROR_FILENAME_EXCED_RANGE, ERROR_HANDLE_DISK_FULL, ERROR_INVALID_DRIVE, ERROR_LOCK_VIOLATION,
            ERROR_MORE_DATA, ERROR_NOT_READY, ERROR_PATH_NOT_FOUND, ERROR_SHARING_VIOLATION, ERROR_SUCCESS,
            ERROR_USER_MAPPED_FILE, ERROR_WRITE_PROTECT, WIN32_ERROR,
        },
        System::{
            Registry::{HKEY, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RegGetValueW},
            RestartManager::{
                CCH_RM_SESSION_KEY, RM_PROCESS_INFO, RmEndSession, RmGetList, RmRegisterResources, RmStartSession,
            },
        },
        UI::Shell::{
            COPYENGINE_E_ACCESS_DENIED_DEST, COPYENGINE_E_ACCESS_DENIED_SRC, COPYENGINE_E_ACCESSDENIED_READONLY,
            COPYENGINE_E_DISK_FULL, COPYENGINE_E_DISK_FULL_CLEAN, COPYENGINE_E_FILE_TOO_LARGE,
            COPYENGINE_E_INTERNET_ITEM_UNAVAILABLE, COPYENGINE_E_NET_DISCONNECT_DEST, COPYENGINE_E_NET_DISCONNECT_SRC,
            COPYENGINE_E_NEWFILE_NAME_TOO_LONG, COPYENGINE_E_NEWFOLDER_NAME_TOO_LONG, COPYENGINE_E_PATH_NOT_FOUND_DEST,
            COPYENGINE_E_PATH_NOT_FOUND_SRC, COPYENGINE_E_PATH_TOO_DEEP_DEST, COPYENGINE_E_PATH_TOO_DEEP_SRC,
            COPYENGINE_E_REMOVABLE_FULL, COPYENGINE_E_REQUIRES_ELEVATION, COPYENGINE_E_SHARING_VIOLATION_DEST,
            COPYENGINE_E_SHARING_VIOLATION_SRC,
        },
    },
    core::{Error, HSTRING, PCWSTR, PWSTR},
};

use super::name_of;
use crate::shell;

/// Why Windows does not let anybody look at something.
pub fn why(error: impl Into<Error>) -> Refused {
    let error = error.into();
    match WIN32_ERROR::from_error(&error) {
        Some(
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_INVALID_DRIVE | ERROR_NOT_READY | ERROR_BAD_NETPATH
            | ERROR_BAD_NET_NAME,
        ) => return Refused::Gone,
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_USER_MAPPED_FILE) => {
            return Refused::InUse(Vec::new());
        }
        Some(ERROR_ACCESS_DENIED | ERROR_ELEVATION_REQUIRED) => return Refused::NoRight,
        Some(ERROR_FILENAME_EXCED_RANGE) => return Refused::Path(paths::Refused::TooLong),
        _ => {}
    }
    // The shell has numbers of its own.
    match error.code() {
        COPYENGINE_E_PATH_NOT_FOUND_SRC
        | COPYENGINE_E_PATH_NOT_FOUND_DEST
        | COPYENGINE_E_NET_DISCONNECT_SRC
        | COPYENGINE_E_NET_DISCONNECT_DEST => Refused::Gone,
        COPYENGINE_E_SHARING_VIOLATION_SRC | COPYENGINE_E_SHARING_VIOLATION_DEST => Refused::InUse(Vec::new()),
        COPYENGINE_E_ACCESS_DENIED_SRC
        | COPYENGINE_E_ACCESS_DENIED_DEST
        | COPYENGINE_E_ACCESSDENIED_READONLY
        | COPYENGINE_E_REQUIRES_ELEVATION => Refused::NoRight,
        COPYENGINE_E_PATH_TOO_DEEP_SRC
        | COPYENGINE_E_PATH_TOO_DEEP_DEST
        | COPYENGINE_E_NEWFILE_NAME_TOO_LONG
        | COPYENGINE_E_NEWFOLDER_NAME_TOO_LONG => Refused::Path(paths::Refused::TooLong),
        _ => Refused::Other,
    }
}

/// Why nothing may be changed in a place that is there. Windows' protection against ransomware answers as if a right was missing, and
/// to a program that makes a new file even as if the folder was not there.
pub fn why_not_changed(error: impl Into<Error>) -> Refused {
    match why(error) {
        Refused::NoRight | Refused::Gone if is_guarded() => Refused::Guarded,
        other => other,
    }
}

/// The same as a sentence about what is at `path`, with a few reasons more.
pub fn trouble(error: impl Into<Error>, path: &str) -> ActionResult {
    let error = error.into();
    let name = short(name_of(path));
    let win32 = WIN32_ERROR::from_error(&error);
    let is_full = matches!(win32, Some(ERROR_DISK_FULL | ERROR_HANDLE_DISK_FULL))
        || matches!(error.code(), COPYENGINE_E_DISK_FULL | COPYENGINE_E_DISK_FULL_CLEAN | COPYENGINE_E_REMOVABLE_FULL);
    if is_full {
        not(ResultCode::Failed, format!("There is not enough room on the disk for {name}."))
    } else if win32 == Some(ERROR_FILE_TOO_LARGE) || error.code() == COPYENGINE_E_FILE_TOO_LARGE {
        not(ResultCode::NotSupported, format!("{name} is too large for that disk."))
    } else if win32 == Some(ERROR_WRITE_PROTECT) {
        not(ResultCode::Failed, "That disk is write-protected.")
    } else if is_offline(&error) {
        not(ResultCode::Offline, format!("{name} is only in the cloud, and Windows cannot fetch it at the moment."))
    } else {
        with_names(why_not_changed(error), path).result(&name)
    }
}

/// The same for a folder that could not be moved or recycled although the right is there. Nobody can move a folder while a file in it
/// is open, and then Windows answers as if a right was missing.
pub fn trouble_with_folder(error: impl Into<Error>, path: &str) -> ActionResult {
    let error = error.into();
    match why_not_changed(error.clone()) {
        Refused::NoRight => Refused::InUse(Vec::new()).result(name_of(path)),
        _ => trouble(error, path),
    }
}

/// Whether a file that is only in the cloud could not be fetched.
pub fn is_offline(error: &Error) -> bool {
    matches!(
        WIN32_ERROR::from_error(error),
        Some(
            ERROR_CLOUD_FILE_NETWORK_UNAVAILABLE
                | ERROR_CLOUD_FILE_PROVIDER_NOT_RUNNING
                | ERROR_CLOUD_FILE_REQUEST_TIMEOUT
                | ERROR_CLOUD_FILE_UNSUCCESSFUL
        )
    ) || error.code() == COPYENGINE_E_INTERNET_ITEM_UNAVAILABLE
}

/// Whether "Controlled folder access" is on, which keeps programs that Microsoft does not know out of the user's folders. The first
/// place is for companies. 1 means that it blocks: the other numbers only watch, or guard no files. If Windows does not let this user
/// read it, nobody can tell, and it counts as a missing right.
fn is_guarded() -> bool {
    const NAME: &str = r"Microsoft\Windows Defender\Windows Defender Exploit Guard\Controlled Folder Access";
    [r"SOFTWARE\Policies", "SOFTWARE"]
        .iter()
        .any(|root| number(HKEY_LOCAL_MACHINE, &format!(r"{root}\{NAME}"), "EnableControlledFolderAccess") == Some(1))
}

/// A number from the registry.
pub fn number(root: HKEY, key: &str, name: &str) -> Option<u32> {
    let mut value = 0_u32;
    let mut size = u32::try_from(size_of_val(&value)).ok()?;
    let (key, name) = (HSTRING::from(key), HSTRING::from(name));
    // SAFETY: only a number of four bytes is taken, and that is the room that is given.
    let found = unsafe {
        let room = Some((&raw mut value).cast());
        RegGetValueW(root, &key, &name, RRF_RT_REG_DWORD, None, room, Some(&raw mut size))
    };
    (found == ERROR_SUCCESS).then_some(value)
}

/// Adds the names of the programs, for "It is open in Excel".
pub fn with_names(why: Refused, path: &str) -> Refused {
    match why {
        Refused::InUse(_) => {
            let path = path.to_owned();
            Refused::InUse(shell::with_com(Duration::from_secs(3), move || used_by(&path)).unwrap_or_default())
        }
        other => other,
    }
}

/// The programs that have a file open, apart from this one. This needs no more rights than the user has, but it works only for files.
fn used_by(path: &str) -> Vec<String> {
    let (mut session, mut key) = (0, [0; CCH_RM_SESSION_KEY as usize + 1]);
    // SAFETY: the key has the room that Windows asks for.
    if unsafe { RmStartSession(&raw mut session, None, PWSTR(key.as_mut_ptr())) } != ERROR_SUCCESS {
        return Vec::new();
    }
    let path = HSTRING::from(path);
    // SAFETY: the text lives until the call returns, and the session was begun above.
    let asked = unsafe { RmRegisterResources(session, Some(&[PCWSTR(path.as_ptr())]), None, None) };
    let programs = if asked == ERROR_SUCCESS { programs(session) } else { Vec::new() };
    // SAFETY: it belongs to the call above.
    let _ = unsafe { RmEndSession(session) };
    let own = process::id();
    let mut names: Vec<String> = programs
        .iter()
        .filter(|program| program.Process.dwProcessId != own)
        .map(|program| shell::until_zero(&program.strAppName))
        .filter(|name| !name.is_empty())
        .collect();
    names.sort();
    names.dedup();
    names
}

fn programs(session: u32) -> Vec<RM_PROCESS_INFO> {
    let mut room = 8;
    // While somebody asks, one more may open it.
    for _ in 0..3 {
        let mut all = vec![RM_PROCESS_INFO::default(); room];
        let (mut needed, mut count, mut reasons) = (0, u32::try_from(room).unwrap_or(0), 0);
        // SAFETY: there is room for `count` of them, and Windows writes no more.
        let found =
            unsafe { RmGetList(session, &raw mut needed, &raw mut count, Some(all.as_mut_ptr()), &raw mut reasons) };
        match found {
            ERROR_SUCCESS => {
                all.truncate(count as usize);
                return all;
            }
            ERROR_MORE_DATA => room = needed as usize + 4,
            _ => break,
        }
    }
    Vec::new()
}
