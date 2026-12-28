//! What the user has copied (action 28). Only text, and only when they ask.
//!
//! Every call here can wait for another program: the one that has the clipboard open, the one that has copied something and is
//! asked for it only now, or the one that is told that its text is gone. So all of it happens on a thread of its own.

use std::{slice, thread::sleep, time::Duration};

use beckon_core::act::results::{Or, not};
use beckon_protocol::protocol::{
    ActionResult,
    ResultCode::{Failed, NotFound, NotSupported, Timeout},
};
use windows::{
    Win32::{
        Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
        System::{
            DataExchange::{
                CloseClipboard, CountClipboardFormats, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
                OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
            },
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock},
            Ole::{CF_DIB, CF_HDROP, CF_UNICODETEXT, CLIPBOARD_FORMAT},
        },
        UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE, WINDOW_EX_STYLE, WINDOW_STYLE},
    },
    core::{Error, PCWSTR, Result, w},
};

use crate::shell::with_com;

/// So many letters are read and written at most (10.3).
const MOST: usize = 20_000;
/// Another program can have the clipboard open for a moment, above all over Remote Desktop.
const TRIES: usize = 20;
const BETWEEN: Duration = Duration::from_millis(10);
const PATIENCE: Duration = Duration::from_secs(5);

fn busy(_: Error) -> ActionResult {
    not(Failed, "Another program is using the clipboard at the moment, so nothing was done. The user can try again.")
}

/// The copied text, and whether there was more than what is read of it.
pub fn read() -> Or<(String, bool)> {
    with_com(PATIENCE, get).unwrap_or_else(|| {
        Err(not(Timeout, "The app from which it was copied does not answer, so the copied text could not be read."))
    })
}

fn get() -> Or<(String, bool)> {
    let _open = Open::new(None).map_err(busy)?;
    if is_private() {
        let why = "What was copied is marked as private, as password managers and private browser windows do it, so it was not \
                   read.";
        return Err(not(NotSupported, why));
    }
    // A letter has at most two units with two bytes each. One more tells whether something is missing.
    let Some(bytes) = bytes(CF_UNICODETEXT.0.into(), (MOST + 1) * 4) else { return Err(no_text()) };
    let units = bytes.as_chunks().0.iter().map(|pair| u16::from_le_bytes(*pair));
    let units: Vec<u16> = units.take_while(|unit| *unit != 0).collect();
    let whole = String::from_utf16_lossy(&units).replace("\r\n", "\n");
    let text: String = whole.chars().take(MOST).collect();
    if text.is_empty() {
        return Err(not(NotFound, "The copied text is empty."));
    }
    let more = text.len() < whole.len();
    Ok((text, more))
}

/// Says what is there instead of a text.
fn no_text() -> ActionResult {
    // SAFETY: the call takes nothing.
    let nothing = unsafe { CountClipboardFormats() } == 0;
    if has(CF_UNICODETEXT) {
        // Many programs only promise a text, and hand it over when somebody wants it.
        not(Failed, "The app from which it was copied did not hand the text over. The user can copy it again.")
    } else if has(CF_HDROP) {
        not(NotFound, "What was copied is a file or a folder, not text.")
    } else if has(CF_DIB) {
        not(NotFound, "What was copied is a picture, not text.")
    } else if nothing {
        not(NotFound, "Nothing has been copied yet.")
    } else {
        not(NotFound, "What was copied is no text.")
    }
}

/// Takes the place of what was copied before.
pub fn write(text: &str) -> Or<()> {
    if text.is_empty() {
        return Err(not(Failed, "There was no text to copy, so nothing was changed."));
    }
    if text.chars().count() > MOST {
        return Err(not(NotSupported, "The text is longer than 20,000 letters, so it was not copied."));
    }
    let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    let units: Vec<u16> = text.encode_utf16().filter(|unit| *unit != 0).chain([0]).collect();
    with_com(PATIENCE, move || put(&units)).unwrap_or_else(|| {
        Err(not(Timeout, "Windows did not answer in time, so it is not known whether the text was copied."))
    })
}

/// The open clipboard. It closes by itself, because nobody else can copy or paste until then.
struct Open;

impl Open {
    fn new(owner: Option<HWND>) -> Result<Self> {
        // SAFETY: Windows checks the handle itself. What is opened here is closed below.
        let open = || unsafe { OpenClipboard(owner) }.map(|()| Self);
        for _ in 1..TRIES {
            if let Ok(open) = open() {
                return Ok(open);
            }
            sleep(BETWEEN);
        }
        open()
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: this thread has opened it.
        let _ = unsafe { CloseClipboard() };
    }
}

/// The first bytes of what is there in this form, at most `most`. If it was copied in another one, Windows may change it.
fn bytes(form: u32, most: usize) -> Option<Vec<u8>> {
    // SAFETY: the clipboard is open, so the memory stays until it is closed. Windows says how large it is, and no byte outside is
    // read. It is unlocked again and not freed, because it belongs to the clipboard.
    unsafe {
        let memory = HGLOBAL(GetClipboardData(form).ok()?.0);
        let start = GlobalLock(memory).cast::<u8>();
        if start.is_null() {
            return None;
        }
        let bytes = slice::from_raw_parts(start, GlobalSize(memory).min(most)).to_vec();
        let _ = GlobalUnlock(memory);
        Some(bytes)
    }
}

fn has(form: CLIPBOARD_FORMAT) -> bool {
    // SAFETY: the call takes a number.
    unsafe { IsClipboardFormatAvailable(form.0.into()) }.is_ok()
}

/// Whether the program that has copied it wants it kept nowhere. The first and the last name are Microsoft's, and the last one
/// counts only with a zero. The second one is older.
fn is_private() -> bool {
    let named = |name: PCWSTR| {
        // SAFETY: the name is a text that lives as long as the app. The other call takes a number.
        unsafe {
            let form = RegisterClipboardFormatW(name);
            IsClipboardFormatAvailable(form).ok().map(|()| form)
        }
    };
    named(w!("ExcludeClipboardContentFromMonitorProcessing")).is_some()
        || named(w!("Clipboard Viewer Ignore")).is_some()
        || named(w!("CanIncludeInClipboardHistory")).and_then(|form| bytes(form, 4)).is_some_and(|no| no == [0; 4])
}

/// `units` end with a zero.
fn put(units: &[u16]) -> Or<()> {
    let failed = |_: Error| not(Failed, "Windows did not take the text, so it was not copied.");
    // Without a window as its owner, the clipboard may take nothing. Nobody ever sees this one.
    let owner = Owner::new().map_err(failed)?;
    let memory = filled(units).map_err(failed)?;
    let _open = Open::new(Some(owner.0)).map_err(busy).inspect_err(|_| free(memory))?;
    // SAFETY: the clipboard is open. It takes the memory over, or it is freed here.
    unsafe { EmptyClipboard().and_then(|()| SetClipboardData(CF_UNICODETEXT.0.into(), Some(HANDLE(memory.0)))) }
        .map(|_| ())
        .map_err(failed)
        .inspect_err(|_| free(memory))
}

/// Memory of the kind that the clipboard takes, with the text in it.
fn filled(units: &[u16]) -> Result<HGLOBAL> {
    // SAFETY: the memory is as large as what is copied into it.
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, size_of_val(units))?;
        let start = GlobalLock(memory).cast::<u16>();
        if start.is_null() {
            let error = Error::from_thread();
            free(memory);
            return Err(error);
        }
        start.copy_from_nonoverlapping(units.as_ptr(), units.len());
        let _ = GlobalUnlock(memory);
        Ok(memory)
    }
}

fn free(memory: HGLOBAL) {
    // SAFETY: the memory was made here, and nobody else has it.
    let _ = unsafe { GlobalFree(Some(memory)) };
}

struct Owner(HWND);

impl Owner {
    fn new() -> Result<Self> {
        let (style, more) = (WINDOW_STYLE(0), WINDOW_EX_STYLE(0));
        let (nobody, parent) = (None, Some(HWND_MESSAGE));
        // SAFETY: the class is one of Windows' own, and all texts live as long as the app.
        unsafe { CreateWindowExW(more, w!("STATIC"), w!(""), style, 0, 0, 0, 0, parent, nobody, None, None) }.map(Self)
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: the window was made on this thread.
        let _ = unsafe { DestroyWindow(self.0) };
    }
}
