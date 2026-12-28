//! Hears of every change in a folder and below it, on a thread that sleeps until something happens. On NTFS, Windows tells sizes and
//! times with each change. Elsewhere it tells only names. If it cannot keep up, it says that something was lost.

use std::{
    fs::{File, OpenOptions},
    mem::offset_of,
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    time::{Duration, Instant},
};

use windows::{
    Win32::{
        Devices::DeviceAndDriverInstallation::{
            CM_NOTIFY_ACTION, CM_NOTIFY_ACTION_DEVICEQUERYREMOVE, CM_NOTIFY_EVENT_DATA, CM_NOTIFY_FILTER,
            CM_NOTIFY_FILTER_0, CM_NOTIFY_FILTER_0_1, CM_NOTIFY_FILTER_TYPE_DEVICEHANDLE, CM_Register_Notification,
            CM_Unregister_Notification, CR_SUCCESS, HCMNOTIFICATION,
        },
        Foundation::{
            ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, ERROR_NOTIFY_ENUM_DIR, HANDLE,
            WAIT_EVENT, WAIT_OBJECT_0, WAIT_TIMEOUT, WIN32_ERROR,
        },
        Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE,
            FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
            FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_NOTIFY_EXTENDED_INFORMATION,
            FILE_NOTIFY_INFORMATION, ReadDirectoryChangesExW, ReadDirectoryNotifyExtendedInformation,
            ReadDirectoryNotifyInformation,
        },
        System::{
            IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
            Threading::{CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects, WaitForSingleObject},
        },
    },
    core::{Error, Result},
};

use super::disk::{ALL, exact, handle, kernel_path};
use crate::changes::{Change, LONG, SHORT, read};

// The build stops if Windows' records and ours differ.
const _: () = {
    type Long = FILE_NOTIFY_EXTENDED_INFORMATION;
    type Short = FILE_NOTIFY_INFORMATION;
    let Some(places) = LONG.facts else { unreachable!() };
    assert!(offset_of!(Short, Action) == SHORT.action && offset_of!(Long, Action) == LONG.action);
    assert!(offset_of!(Short, FileNameLength) == SHORT.name_length && offset_of!(Short, FileName) == SHORT.name);
    assert!(offset_of!(Long, FileNameLength) == LONG.name_length && offset_of!(Long, FileName) == LONG.name);
    assert!(offset_of!(Long, CreationTime) == places.created);
    assert!(offset_of!(Long, LastModificationTime) == places.changed && offset_of!(Long, FileSize) == places.size);
    assert!(offset_of!(Long, FileAttributes) == places.attributes && offset_of!(Long, Anonymous) == places.tag);
};

/// 64 KB is the most that a share allows. Windows keeps as much again while nobody reads.
const ROOM: usize = 64 * 1024;

/// Ends the waiting of a thread. Once it was rung, it stays so.
pub struct Bell(OwnedHandle);

impl Bell {
    pub fn new() -> Result<Self> {
        // SAFETY: the handle is new, and from here on the bell owns it.
        unsafe { CreateEventW(None, true, false, None).map(|bell| Self(OwnedHandle::from_raw_handle(bell.0))) }
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.0.as_raw_handle())
    }

    pub fn ring(&self) {
        // SAFETY: the handle is open as long as the bell lives.
        let _ = unsafe { SetEvent(self.handle()) };
    }

    /// Whether it was rung before the time was over.
    pub fn wait(&self, limit: Duration) -> bool {
        // SAFETY: as above.
        unsafe { WaitForSingleObject(self.handle(), millis(limit)) == WAIT_OBJECT_0 }
    }

    pub fn is_rung(&self) -> bool {
        self.wait(Duration::ZERO)
    }
}

fn millis(time: Duration) -> u32 {
    // The highest number would mean for ever.
    u32::try_from(time.as_millis()).unwrap_or(INFINITE).min(INFINITE - 1)
}

pub enum Woken {
    Changes(Vec<Change>),
    /// Nothing has happened until then.
    Late,
    /// Somebody has rung, the folder is gone, or its disk is to be taken away.
    Over,
}

/// A folder that is listened to, from the moment on that this is made.
pub struct Watch {
    // The folder is closed before `leaving` says so.
    folder: File,
    leaving: Option<Leaving>,
    ready: Bell,
    /// Windows writes into both while it is `asked`, so they never move.
    waiting: *mut OVERLAPPED,
    room: Vec<u64>,
    asked: bool,
    long: bool,
}

impl Watch {
    pub fn of(folder: &str) -> Result<Self> {
        let how = FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OVERLAPPED.0;
        let folder = OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY.0)
            .share_mode(ALL.0)
            .custom_flags(how)
            .open(exact(folder))?;
        let mut watch = Self {
            leaving: Leaving::of(&folder),
            folder,
            ready: Bell::new()?,
            waiting: Box::into_raw(Box::default()),
            // Numbers of eight bytes, because the records have to begin at such places.
            room: vec![0; ROOM / 8],
            asked: false,
            long: true,
        };
        if watch.ask().is_err_and(|error| is_too_much(&error)) {
            // Only NTFS tells sizes and times.
            watch.long = false;
        }
        if !watch.asked {
            watch.ask()?;
        }
        Ok(watch)
    }

    /// Whether it still listens to the place that it was made for. Somebody may have renamed the folder, and then it goes on there.
    pub fn is_at(&self, real: &str) -> bool {
        kernel_path(&self.folder).is_ok_and(|now| now == real)
    }

    /// Whether the user wants to take the disk away.
    pub fn has_to_leave(&self) -> bool {
        self.leaving.as_ref().is_some_and(|leaving| leaving.bells.leave.is_rung())
    }

    /// Waits for the next changes, at most until `until`.
    pub fn next(&mut self, stop: &Bell, until: Option<Instant>) -> Woken {
        let mut bells = vec![stop.handle()];
        bells.extend(self.leaving.as_ref().map(|leaving| leaving.bells.leave.handle()));
        let ready = WAIT_EVENT(WAIT_OBJECT_0.0 + u32::try_from(bells.len()).unwrap_or_default());
        bells.push(self.ready.handle());
        let limit = until.map_or(INFINITE, |until| millis(until.saturating_duration_since(Instant::now())));
        // SAFETY: all of them stay open while this waits.
        match unsafe { WaitForMultipleObjects(&bells, false, limit) } {
            woken if woken == ready => self.take(),
            WAIT_TIMEOUT => Woken::Late,
            _ => Woken::Over,
        }
    }

    fn take(&mut self) -> Woken {
        let mut length = 0;
        // SAFETY: `ready` was rung, so Windows is done with both of them.
        let done = unsafe { GetOverlappedResult(handle(&self.folder), self.waiting, &raw mut length, false) };
        self.asked = false;
        let changes = match done {
            Ok(()) if length == 0 => vec![Change::Lost],
            Ok(()) => {
                let bytes = self.room.iter().flat_map(|part| part.to_le_bytes()).take(length as usize);
                read(&bytes.collect::<Vec<u8>>(), if self.long { &LONG } else { &SHORT })
            }
            Err(error) if WIN32_ERROR::from_error(&error) == Some(ERROR_NOTIFY_ENUM_DIR) => vec![Change::Lost],
            Err(error) if self.long && is_too_much(&error) => {
                self.long = false;
                Vec::new()
            }
            // The folder was deleted, or the disk is gone.
            Err(_) => return Woken::Over,
        };
        if self.ask().is_ok() { Woken::Changes(changes) } else { Woken::Over }
    }

    fn ask(&mut self) -> Result<()> {
        const WHAT: FILE_NOTIFY_CHANGE = FILE_NOTIFY_CHANGE(
            FILE_NOTIFY_CHANGE_FILE_NAME.0
                | FILE_NOTIFY_CHANGE_DIR_NAME.0
                | FILE_NOTIFY_CHANGE_ATTRIBUTES.0
                | FILE_NOTIFY_CHANGE_SIZE.0
                | FILE_NOTIFY_CHANGE_LAST_WRITE.0,
        );
        let form = if self.long { ReadDirectoryNotifyExtendedInformation } else { ReadDirectoryNotifyInformation };
        let size = u32::try_from(size_of_val(self.room.as_slice())).unwrap_or_default();
        let folder = handle(&self.folder);
        // SAFETY: nobody else uses the two while Windows writes into them, and they live until it is done with them, see `drop`.
        unsafe {
            *self.waiting = OVERLAPPED { hEvent: self.ready.handle(), ..Default::default() };
            let room = self.room.as_mut_ptr().cast();
            ReadDirectoryChangesExW(folder, room, size, true, WHAT, None, Some(self.waiting), None, form)?;
        }
        self.asked = true;
        Ok(())
    }
}

/// Whether this kind of disk does not know the long form.
fn is_too_much(error: &Error) -> bool {
    matches!(
        WIN32_ERROR::from_error(error),
        Some(ERROR_INVALID_FUNCTION | ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED)
    )
}

impl Drop for Watch {
    fn drop(&mut self) {
        let mut length = 0;
        // SAFETY: after the wait, Windows does not touch the memory any more. `waiting` was made in `of`, and is freed once.
        unsafe {
            if self.asked {
                let _ = CancelIoEx(handle(&self.folder), Some(self.waiting));
                let _ = GetOverlappedResult(handle(&self.folder), self.waiting, &raw mut length, true);
            }
            drop(Box::from_raw(self.waiting));
        }
    }
}

/// Hears when the user wants to take the disk away. As long as a folder on it is open, Windows says that it is in use.
struct Leaving {
    number: HCMNOTIFICATION,
    /// In a box, because Windows has its address.
    bells: Box<Bells>,
}

struct Bells {
    leave: Bell,
    left: Bell,
}

impl Leaving {
    /// Nothing for a folder on another computer.
    fn of(folder: &File) -> Option<Self> {
        let bells = Box::new(Bells { leave: Bell::new().ok()?, left: Bell::new().ok()? });
        let filter = CM_NOTIFY_FILTER {
            cbSize: u32::try_from(size_of::<CM_NOTIFY_FILTER>()).ok()?,
            FilterType: CM_NOTIFY_FILTER_TYPE_DEVICEHANDLE,
            u: CM_NOTIFY_FILTER_0 { DeviceHandle: CM_NOTIFY_FILTER_0_1 { hTarget: handle(folder) } },
            ..Default::default()
        };
        let mut number = HCMNOTIFICATION::default();
        let address = (&raw const *bells).cast();
        // SAFETY: the filter is complete. The bells live until `drop` has ended this, and the function has the form that Windows wants.
        let result =
            unsafe { CM_Register_Notification(&raw const filter, Some(address), Some(asked), &raw mut number) };
        (result == CR_SUCCESS).then_some(Self { number, bells })
    }
}

/// Windows calls this on a thread of its own, and takes the disk away as soon as it returns.
unsafe extern "system" fn asked(
    _: HCMNOTIFICATION,
    bells: *const std::ffi::c_void,
    action: CM_NOTIFY_ACTION,
    _: *const CM_NOTIFY_EVENT_DATA,
    _: u32,
) -> u32 {
    if action == CM_NOTIFY_ACTION_DEVICEQUERYREMOVE {
        // SAFETY: this is the address from `of`, and `drop` waits until this function has returned.
        let bells = unsafe { &*bells.cast::<Bells>() };
        bells.leave.ring();
        bells.left.wait(Duration::from_secs(3));
    }
    0
}

impl Drop for Leaving {
    fn drop(&mut self) {
        // The folder is closed by now.
        self.bells.left.ring();
        // SAFETY: the number comes from the call in `of`, and this is not called from the function above.
        let _ = unsafe { CM_Unregister_Notification(self.number) };
    }
}
