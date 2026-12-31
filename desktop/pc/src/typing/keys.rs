//! Typing: letters as Unicode, in small pieces, and only as long as the same field has the keyboard. Where that comes out wrong, the field
//! gets the text as a whole.

use std::{
    mem::size_of,
    sync::atomic::{AtomicBool, Ordering::SeqCst},
    thread::sleep,
    time::{Duration, Instant},
};

use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP,
            KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MapVirtualKeyW, SendInput, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU,
            VK_RETURN, VK_RWIN, VK_SHIFT,
        },
        WindowsAndMessaging::{SMTO_ABORTIFHUNG, SendMessageTimeoutW},
    },
};

use super::target::Target;
use crate::{
    letters::{LineBreak, Piece, Stopped, pieces},
    shell::wait,
};

/// Windows drops what comes after about 5,000 letters in one go, and says nothing. Some programs lose letters long before.
const LETTERS_IN_ONE_GO: usize = 32;
/// A field that gets the text as a whole takes 500 letters in 2 milliseconds.
const LETTERS_IN_ONE_MESSAGE: usize = 1_000;
/// How long it may take for that, in milliseconds.
const LONGEST_MESSAGE: u32 = 3_000;
/// "Put this in the place of what is chosen", or where the cursor is. It is the same for every field that Windows brings, and Windows
/// itself carries the text over to the other program.
const EM_REPLACESEL: u32 = 0xC2;
/// Between two pieces. So 5,000 letters take 2 to 3 seconds, "stop typing" works at once, and slow programs keep up.
const PAUSE: Duration = Duration::from_millis(10);
/// How long the user may still hold a key, such as that of the shortcut.
const PATIENCE: Duration = Duration::from_millis(1_500);
/// While a program opens another field or a list, nothing has the keyboard for a moment. What came then would be lost.
const A_MOMENT: Duration = Duration::from_millis(300);

/// Types a text. Returns how many letters have gone out, and why it has ended too early, if so.
pub fn type_text(
    target: &Target,
    text: &str,
    line_break: LineBreak,
    stop: &AtomicBool,
) -> (usize, Result<(), Stopped>) {
    let mut typed = 0;
    if let Some(page) = target.page {
        for piece in pieces(text, LETTERS_IN_ONE_MESSAGE) {
            let part = match (&piece, line_break) {
                (Piece::Letters(letters), _) => letters.as_str(),
                (Piece::LineBreak, LineBreak::Enter | LineBreak::ShiftEnter) => "\r\n",
                (Piece::LineBreak, LineBreak::Space | LineBreak::AltEnter) => " ",
            };
            if let Err(why) = insert(target, page, part, stop) {
                return (typed, Err(why));
            }
            typed += if piece == Piece::LineBreak { 1 } else { part.chars().count() };
        }
        return (typed, Ok(()));
    }
    for piece in pieces(text, LETTERS_IN_ONE_GO) {
        let (events, letters) = match (piece, line_break) {
            (Piece::Letters(letters), _) => {
                (letters.encode_utf16().flat_map(letter).collect(), letters.chars().count())
            }
            // In Excel, Alt + Enter breaks a line only while a cell is being written. Before that, it repeats the last action.
            (Piece::LineBreak, LineBreak::AltEnter) if typed > 0 => (enter(Some(VK_MENU)), 1),
            (Piece::LineBreak, LineBreak::Space | LineBreak::AltEnter) => (letter(u16::from(b' ')).to_vec(), 1),
            (Piece::LineBreak, LineBreak::Enter) => (enter(None), 1),
            (Piece::LineBreak, LineBreak::ShiftEnter) => (enter(Some(VK_SHIFT)), 1),
        };
        if let Err(why) = send(target, &events, stop) {
            return (typed, Err(why));
        }
        typed += letters;
    }
    (typed, Ok(()))
}

/// Puts a text where the cursor is. The user can take it back with Ctrl + Z, as if they had typed it.
fn insert(target: &Target, page: HWND, text: &str, stop: &AtomicBool) -> Result<(), Stopped> {
    wait_for(target, stop)?;
    let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
    let (undo, place) = (WPARAM(1), LPARAM(text.as_ptr() as isize));
    // SAFETY: the text ends with a zero and lives until the call returns. Windows only reads it.
    let answer =
        unsafe { SendMessageTimeoutW(page, EM_REPLACESEL, undo, place, SMTO_ABORTIFHUNG, LONGEST_MESSAGE, None) };
    if answer.0 == 0 { Err(Stopped::Refused) } else { Ok(()) }
}

/// Only if the user has said so.
pub fn press_enter(target: &Target, stop: &AtomicBool) -> Result<(), Stopped> {
    // On its tabs, the key itself would do something else.
    target.page.map_or_else(|| send(target, &enter(None), stop), |page| insert(target, page, "\r\n", stop))
}

fn send(target: &Target, events: &[INPUT], stop: &AtomicBool) -> Result<(), Stopped> {
    wait_for(target, stop)?;
    let size = i32::try_from(size_of::<INPUT>()).unwrap_or_default();
    // SAFETY: the events are complete, and Windows only reads them.
    let taken = unsafe { SendInput(events, size) };
    if usize::try_from(taken) != Ok(events.len()) {
        return Err(Stopped::Refused);
    }
    sleep(PAUSE);
    Ok(())
}

/// Waits until it is safe to type on. The keys are never let go for the user: whoever still holds one would have it down again
/// without Windows knowing, or the other way round.
fn wait_for(target: &Target, stop: &AtomicBool) -> Result<(), Stopped> {
    let since = Instant::now();
    loop {
        if stop.load(SeqCst) {
            return Err(Stopped::ByTheUser);
        }
        if !wait(A_MOMENT, || target.is_still_there()) {
            return Err(Stopped::Elsewhere);
        }
        if !a_key_is_held() {
            return Ok(());
        }
        if since.elapsed() > PATIENCE {
            return Err(Stopped::KeyHeld);
        }
        sleep(Duration::from_millis(20));
    }
}

/// Whether a key is down that would turn letters into shortcuts.
fn a_key_is_held() -> bool {
    [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN].into_iter().any(|key| {
        // SAFETY: the call takes a number and returns one.
        unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 }
    })
}

fn event(key: VIRTUAL_KEY, unit: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    let ki = KEYBDINPUT { wVk: key, wScan: unit, dwFlags: flags, ..Default::default() };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki } }
}

/// A letter goes down and up at once. Of an emoji, each half does.
fn letter(unit: u16) -> [INPUT; 2] {
    let none = VIRTUAL_KEY(0);
    [event(none, unit, KEYEVENTF_UNICODE), event(none, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]
}

/// A real key, with the scan code that a keyboard would send: some programs look only at that.
pub(super) fn key(key: VIRTUAL_KEY, up: bool) -> INPUT {
    // SAFETY: the call takes numbers and returns one.
    let scan = unsafe { MapVirtualKeyW(u32::from(key.0), MAPVK_VK_TO_VSC) };
    event(key, u16::try_from(scan).unwrap_or_default(), if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) })
}

fn enter(with: Option<VIRTUAL_KEY>) -> Vec<INPUT> {
    let press = [key(VK_RETURN, false), key(VK_RETURN, true)];
    let (before, after) = (with.map(|held| key(held, false)), with.map(|held| key(held, true)));
    before.into_iter().chain(press).chain(after).collect()
}
