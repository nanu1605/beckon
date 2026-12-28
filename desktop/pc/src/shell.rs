//! What all the other parts need. Windows can keep a call for as long as it likes: extensions of other companies run in it, drivers,
//! services and servers. So each of these gets a thread of its own and a limit, and nothing can stop it once it has begun: after the
//! limit, nobody knows whether it was done, unless somebody looks.

use std::{
    sync::{
        Arc, Once,
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        mpsc::{Receiver, RecvTimeoutError, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::paths::LONGEST_FOR_THE_SHELL;
use windows::{
    Win32::{
        Foundation::{ERROR_ACCESS_DENIED, ERROR_FILENAME_EXCED_RANGE, HANDLE, HWND, WIN32_ERROR},
        System::{
            Com::{
                COINIT, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, COINIT_MULTITHREADED, CoIncrementMTAUsage,
                CoInitializeEx, CoTaskMemFree, CoUninitialize,
            },
            StationsAndDesktops::{
                CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, GetUserObjectInformationW, OpenInputDesktop,
                UOI_NAME,
            },
        },
        UI::{
            Shell::{IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH},
            WindowsAndMessaging::{DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage},
        },
    },
    core::{HSTRING, PWSTR, Result},
};

/// To send a window to another thread, which `HWND` itself does not allow.
pub fn number(window: HWND) -> isize {
    window.0 as isize
}

pub fn handle(number: isize) -> HWND {
    HWND(number as *mut _)
}

/// The size of a value, as Windows wants to know it.
pub fn size<T>() -> u32 {
    u32::try_from(size_of::<T>()).unwrap_or_default()
}

/// Does something with the shell on a thread of its own, of the kind that the shell wants (STA). Nothing if it took longer than
/// `limit`. The thread lives on for two seconds afterwards, because what an "Open with" handler has begun would end with it.
pub fn with_shell<T: Send + 'static>(limit: Duration, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    on_own_thread(COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE, limit, work, || answer_for(Duration::from_secs(2)))
}

/// Does something with a driver or a service of Windows on a thread of its own (MTA).
pub fn with_com<T: Send + 'static>(limit: Duration, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    on_own_thread(COINIT_MULTITHREADED, limit, work, || {})
}

/// Something that can take as long as it likes, such as a film on its way to a slow stick. It says whenever it has come further, and whoever
/// waits for it counts only the time in which nothing has happened.
#[derive(Clone, Default)]
pub struct Pulse(Arc<(AtomicU64, AtomicBool)>);

impl Pulse {
    /// Without any sign for so many seconds, it has to stop, and after so many more, nobody waits any longer.
    const STANDS_STILL: u32 = 180;
    const IS_LOST: u32 = 900;

    pub fn beat(&self) {
        self.0.0.fetch_add(1, SeqCst);
    }

    /// Whether it has stood still for so long that it has to stop.
    pub fn must_stop(&self) -> bool {
        self.0.1.load(SeqCst)
    }

    fn wait<T>(&self, hear: &Receiver<T>, second: Duration) -> Option<T> {
        // Whole seconds are counted, and not the clock. While the PC sleeps, nothing goes on, and that is nobody's fault.
        let (mut last, mut quiet) = (0, 0);
        loop {
            match hear.recv_timeout(second) {
                Ok(result) => return Some(result),
                Err(RecvTimeoutError::Disconnected) => return None,
                Err(RecvTimeoutError::Timeout) => {}
            }
            let now = self.0.0.load(SeqCst);
            quiet = if now == last { quiet + 1 } else { 0 };
            last = now;
            if quiet >= Self::STANDS_STILL {
                self.0.1.store(true, SeqCst);
            }
            if quiet >= Self::STANDS_STILL + Self::IS_LOST {
                return None;
            }
        }
    }
}

/// The same as `with_shell`, for as long as it goes on.
pub fn with_shell_while<T: Send + 'static>(pulse: &Pulse, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let kind = COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE;
    let hear = begin(kind, work, || answer_for(Duration::from_secs(2)))?;
    pulse.wait(&hear, Duration::from_secs(1))
}

/// The same as `with_com`, for as long as it goes on.
pub fn with_com_while<T: Send + 'static>(pulse: &Pulse, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    pulse.wait(&begin(COINIT_MULTITHREADED, work, || {})?, Duration::from_secs(1))
}

/// Lets COM run on between two calls of `with_com`, for as long as the app lives. To be called before the first of them. The
/// crate `windows` keeps some objects of WinRT for good, but with the last thread that ends COM, Windows unloads the libraries
/// that they come from. The next picture or notification would then crash the app.
pub fn keep_com() {
    static KEPT: Once = Once::new();
    KEPT.call_once(|| {
        // SAFETY: the call takes nothing, and what it returns would only be needed to end it again.
        let _ = unsafe { CoIncrementMTAUsage() };
    });
}

fn on_own_thread<T: Send + 'static>(
    kind: COINIT,
    limit: Duration,
    work: impl FnOnce() -> T + Send + 'static,
    after: impl FnOnce() + Send + 'static,
) -> Option<T> {
    begin(kind, work, after)?.recv_timeout(limit).ok()
}

fn begin<T: Send + 'static>(
    kind: COINIT,
    work: impl FnOnce() -> T + Send + 'static,
    after: impl FnOnce() + Send + 'static,
) -> Option<Receiver<T>> {
    let (tell, hear) = sync_channel(1);
    thread::Builder::new()
        .name("windows".to_owned())
        .spawn(move || {
            // SAFETY: this thread has just begun, and it ends what it has begun.
            if unsafe { CoInitializeEx(None, kind) }.is_ok() {
                let _ = tell.send(work());
                after();
                // SAFETY: it belongs to the call above, and everything that `work` has made with COM is gone by now.
                unsafe { CoUninitialize() };
            }
        })
        .ok()?;
    Some(hear)
}

/// Answers what Windows and other programs ask this thread.
pub fn answer_for(time: Duration) {
    let end = Instant::now() + time;
    let mut message = MSG::default();
    while Instant::now() < end {
        // SAFETY: Windows writes only into `message`, and gets back what it has written.
        while unsafe { PeekMessageW(&raw mut message, None, 0, 0, PM_REMOVE) }.as_bool() {
            // SAFETY: as above.
            unsafe {
                let _ = TranslateMessage(&raw const message);
                DispatchMessageW(&raw const message);
            }
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// Takes over a text that the shell has made for the caller.
pub fn take(text: PWSTR) -> String {
    if text.is_null() {
        return String::new();
    }
    // SAFETY: the shell ends its texts with a zero, and leaves it to the caller to free them.
    unsafe {
        let copy = text.to_string().unwrap_or_default();
        CoTaskMemFree(Some(text.0.cast_const().cast()));
        copy
    }
}

/// The letters before the first zero.
pub fn until_zero(letters: &[u16]) -> String {
    let end = letters.iter().position(|letter| *letter == 0).unwrap_or(letters.len());
    String::from_utf16_lossy(&letters[..end])
}

/// A file or a folder for the shell. It wants a path without `\\?\` and shorter than 260: from there on, it asks whether to delete
/// for good.
pub fn item(path: &str) -> Result<IShellItem> {
    if path.encode_utf16().count() > LONGEST_FOR_THE_SHELL {
        return Err(ERROR_FILENAME_EXCED_RANGE.into());
    }
    // SAFETY: the text lives until the call returns.
    unsafe { SHCreateItemFromParsingName(&HSTRING::from(path), None) }
}

pub fn path_of(item: &IShellItem) -> Result<String> {
    // SAFETY: the shell makes the text for the caller, and `take` frees it once.
    unsafe { item.GetDisplayName(SIGDN_FILESYSPATH).map(take) }
}

/// Whether Windows refuses something because it needs more rights than this app has.
pub fn is_denied(error: &windows::core::Error) -> bool {
    WIN32_ERROR::from_error(error) == Some(ERROR_ACCESS_DENIED)
}

/// Looks again and again until something is so, or the time is over.
pub fn wait(limit: Duration, is_so: impl Fn() -> bool) -> bool {
    let end = Instant::now() + limit;
    loop {
        if is_so() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// Whether the user's own desktop is what one sees, and what gets the keys. While the PC is locked, or Windows asks for a
/// password or for permission, another one does, and no app of the user can open that.
pub fn own_desktop_is_in_front() -> bool {
    let mut name = [0_u16; 32];
    let size = u32::try_from(size_of_val(&name)).unwrap_or_default();
    // SAFETY: Windows writes no more than there is room for, and the handle is closed again.
    let known = unsafe {
        let Ok(desktop) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) else { return false };
        let place = Some((&raw mut name).cast());
        let known = GetUserObjectInformationW(HANDLE(desktop.0), UOI_NAME, place, size, None);
        let _ = CloseDesktop(desktop);
        known
    };
    known.is_ok() && until_zero(&name) == "Default"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_goes_on_is_waited_for_and_who_stands_still_is_not() {
        let (pulse, (tell, hear)) = (Pulse::default(), sync_channel(1));
        let theirs = pulse.clone();
        // A second is a hundredth of one here. It goes on for longer than it could stand still.
        let work = thread::spawn(move || {
            for _ in 0..40 {
                theirs.beat();
                thread::sleep(Duration::from_millis(50));
            }
            let stopped = theirs.must_stop();
            while !theirs.must_stop() {
                thread::sleep(Duration::from_millis(5));
            }
            let _ = tell.send(stopped);
        });
        assert_eq!(pulse.wait(&hear, Duration::from_millis(5)), Some(false));
        work.join().unwrap();
    }
}
