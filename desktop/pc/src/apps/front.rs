//! Bringing a window to the front although the user has only spoken.
//!
//! Windows lets a program do so only if, among other conditions, "the calling process received the last input event". So this program
//! sends an input that does nothing, and then it is the one. Every step is checked, because what the call returns says little, and the
//! change comes a moment later.
//!
//! Never on the main thread: `with_our_own_key` fetches every shortcut of its thread, also those that belong to somebody else.

use std::{
    thread,
    time::{Duration, Instant},
};

use windows::Win32::{
    Foundation::HWND,
    System::Threading::{AttachThreadInput, GetCurrentThreadId},
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
            KEYEVENTF_KEYUP, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN, RegisterHotKey, SendInput,
            UnregisterHotKey, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
        },
        WindowsAndMessaging::{
            ASFW_ANY, AllowSetForegroundWindow, BringWindowToTop, FLASHW_TIMERNOFG, FLASHW_TRAY, FLASHWINFO,
            FlashWindowEx, GetLastActivePopup, GetWindowThreadProcessId, IsWindowVisible, MSG, PM_REMOVE, PeekMessageW,
            SW_RESTORE, SetForegroundWindow, ShowWindowAsync, SwitchToThisWindow, WM_HOTKEY,
        },
    },
};

use super::open_windows::{hangs, in_front, is_minimised, main_window_of};
use crate::shell::{handle, number, size, wait};

/// No keyboard has this key, and no program does anything with it. UI Automation, a part of Windows, uses the same one.
const NOBODYS_KEY: VIRTUAL_KEY = VIRTUAL_KEY(0xB9);
const OUR_HOTKEY: i32 = 0x0B9;
/// How long a program has to come to the front once it is told so.
const A_MOMENT: Duration = Duration::from_millis(150);

pub fn send(inputs: &[INPUT]) -> bool {
    // SAFETY: the inputs are complete, and Windows is told their size.
    let taken = unsafe { SendInput(inputs, i32::try_from(size::<INPUT>()).unwrap_or_default()) };
    usize::try_from(taken) == Ok(inputs.len())
}

pub fn key(which: VIRTUAL_KEY, how: KEYBD_EVENT_FLAGS) -> INPUT {
    let key = KEYBDINPUT { wVk: which, dwFlags: how, ..Default::default() };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: key } }
}

/// A mouse that neither moves nor clicks. No program notices it.
fn send_nothing() {
    send(&[INPUT { r#type: INPUT_MOUSE, ..Default::default() }]);
}

/// Lets whatever program comes next bring its window to the front. To be called right before starting one. It ends with the next key
/// or click of the user.
pub fn let_others_come_forward() {
    send_nothing();
    // SAFETY: the call takes a number.
    let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
}

/// If the program has a question open, that is the window to go to, because the one behind it takes no input.
fn what_answers(window: HWND) -> HWND {
    // SAFETY: Windows checks the handles itself.
    unsafe {
        let last = GetLastActivePopup(window);
        if IsWindowVisible(last).as_bool() { last } else { window }
    }
}

/// Whether the user sees the window in front, or a question of it. A minimised window can be the one in front for Windows too, and nobody
/// sees it. Two windows with the same hidden owner have nothing else in common, so only what one can see counts.
pub fn is_in_front(window: HWND) -> bool {
    let front = in_front();
    !front.is_invalid() && !is_minimised(window) && main_window_of(front) == main_window_of(window)
}

fn plainly(window: HWND) {
    // SAFETY: Windows checks the handle itself.
    let _ = unsafe { SetForegroundWindow(window) };
}

fn after_an_empty_input(window: HWND) {
    send_nothing();
    plainly(window);
}

/// Pressing a shortcut gives its program the right to come to the front, so this presses one of its own. The key goes to nobody else,
/// because it is registered with exactly the keys that the user holds down.
fn with_our_own_key(window: HWND) {
    let held =
        [(VK_MENU, MOD_ALT), (VK_CONTROL, MOD_CONTROL), (VK_SHIFT, MOD_SHIFT), (VK_LWIN, MOD_WIN), (VK_RWIN, MOD_WIN)];
    // SAFETY: the shortcut belongs to this thread, which also gives it back. Windows writes only into `message`.
    unsafe {
        let is_down = |key: VIRTUAL_KEY| GetAsyncKeyState(i32::from(key.0)) < 0;
        let modifiers = held.into_iter().filter(|(key, _)| is_down(*key)).fold(MOD_NOREPEAT, |all, (_, one)| all | one);
        if RegisterHotKey(None, OUR_HOTKEY, modifiers, u32::from(NOBODYS_KEY.0)).is_err() {
            // Somebody else has it. Then the key would arrive in the app in front.
            return;
        }
        send(&[key(NOBODYS_KEY, KEYBD_EVENT_FLAGS(0)), key(NOBODYS_KEY, KEYEVENTF_KEYUP)]);
        let (mut message, end) = (MSG::default(), Instant::now() + A_MOMENT);
        while Instant::now() < end && !PeekMessageW(&raw mut message, None, WM_HOTKEY, WM_HOTKEY, PM_REMOVE).as_bool() {
            thread::sleep(Duration::from_millis(2));
        }
        plainly(window);
        let _ = UnregisterHotKey(None, OUR_HOTKEY);
    }
}

/// Shares the input with the program in front for a moment, as the Windows Terminal does. Whoever does this waits for that program, so
/// it happens on a thread that nobody needs, and never with a program that hangs.
fn with_shared_input(window: HWND) {
    let window = number(window);
    let share = move || {
        let front = in_front();
        // SAFETY: Windows checks the handles itself, and the input is separated again on the same thread.
        unsafe {
            let (theirs, ours) = (GetWindowThreadProcessId(front, None), GetCurrentThreadId());
            let one_hangs = hangs(front) || hangs(handle(window));
            if theirs != 0 && !one_hangs && AttachThreadInput(ours, theirs, true).as_bool() {
                let _ = BringWindowToTop(handle(window));
                plainly(handle(window));
                let _ = AttachThreadInput(ours, theirs, false);
            }
        }
    };
    let _ = thread::Builder::new().name("windows".to_owned()).spawn(share);
}

/// What the task switcher of Windows calls. It also brings back minimised windows of programs with administrator rights.
fn as_alt_tab_does(window: HWND) {
    // SAFETY: Windows checks the handle itself.
    unsafe { SwitchToThisWindow(window, true) };
}

/// Lets the button in the taskbar flash, so that the user sees where the window is.
fn flash(window: HWND) {
    let flash = FLASHWINFO {
        cbSize: size::<FLASHWINFO>(),
        hwnd: window,
        dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
        uCount: 3,
        dwTimeout: 0,
    };
    // SAFETY: the structure is complete.
    let _ = unsafe { FlashWindowEx(&raw const flash) };
}

/// Brings a window to the front, and back from the taskbar if it is there. False if Windows keeps it behind. Then its button in the
/// taskbar flashes.
pub fn bring_to_front(window: HWND) -> bool {
    if is_minimised(window) {
        // A minimised window cannot come to the front.
        // SAFETY: Windows checks the handle itself, and the call does not wait for the program.
        let _ = unsafe { ShowWindowAsync(window, SW_RESTORE) };
        if !wait(Duration::from_millis(400), || !is_minimised(window)) {
            as_alt_tab_does(window);
            wait(Duration::from_millis(400), || !is_minimised(window));
        }
    }
    let target = what_answers(window);
    if is_in_front(target) {
        return true;
    }
    let ways: [fn(HWND); 4] = [after_an_empty_input, with_our_own_key, with_shared_input, as_alt_tab_does];
    let worked = ways.into_iter().any(|go| {
        go(target);
        wait(A_MOMENT, || is_in_front(target))
    });
    if !worked {
        flash(window);
    }
    worked
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::{
        Input::KeyboardAndMouse::VK_ESCAPE,
        WindowsAndMessaging::{
            SPI_GETFOREGROUNDLOCKTIMEOUT, SPI_SETFOREGROUNDLOCKTIMEOUT, SW_MINIMIZE,
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW,
        },
    };

    use super::{
        super::{
            open_windows::class,
            tests::{Manner, Other, alone, press},
        },
        *,
    };

    /// So long after a key or a click, Windows lets no other program come to the front. A machine for tests may have another time than a
    /// PC, which has 200 seconds. Returns what it was before.
    fn keep_others_behind_for(time: u32) -> windows::core::Result<u32> {
        let (mut before, how) = (0_u32, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
        // SAFETY: Windows writes only into `before`. The new time stands in the place of an address, and nobody reads there.
        unsafe {
            SystemParametersInfoW(SPI_GETFOREGROUNDLOCKTIMEOUT, 0, Some((&raw mut before).cast()), how)?;
            let time = std::ptr::without_provenance_mut(time as usize);
            SystemParametersInfoW(SPI_SETFOREGROUNDLOCKTIMEOUT, 0, Some(time), how)?;
        }
        Ok(before)
    }

    #[test]
    fn a_window_comes_to_the_front_although_the_user_works_in_another_one() {
        let Some(_alone) = alone() else { return };
        let (wanted, used) = (Other::new(Manner::Goes), Other::new(Manner::Goes));
        send_nothing();
        let before = keep_others_behind_for(200_000);
        println!("others stay behind for {before:?} ms on this machine, and for 200000 now");
        // "Plainly" has to fail. Otherwise the others prove nothing.
        let names = ["plainly", "after an empty input", "with our own key", "with shared input", "as Alt + Tab does"];
        let ways: [fn(HWND); 5] = [plainly, after_an_empty_input, with_our_own_key, with_shared_input, as_alt_tab_does];
        for (name, go) in names.into_iter().zip(ways) {
            assert!(used.is_clicked());
            let begin = Instant::now();
            go(wanted.handle());
            let worked = wait(Duration::from_millis(600), || is_in_front(wanted.handle()));
            println!("{name}: {worked} after {} ms", begin.elapsed().as_millis());
        }
        for put_away in [false, true] {
            if put_away {
                // SAFETY: Windows checks the handle itself.
                let _ = unsafe { ShowWindowAsync(wanted.handle(), SW_MINIMIZE) };
                assert!(wait(Duration::from_secs(2), || is_minimised(wanted.handle())));
            }
            assert!(used.is_clicked());
            let begin = Instant::now();
            let worked = bring_to_front(wanted.handle());
            println!("all together: {worked} after {} ms", begin.elapsed().as_millis());
            assert!(worked && in_front() == wanted.handle());
        }
        // Only who could come to the front may change this.
        send_nothing();
        let _ = before.and_then(keep_others_behind_for);
    }

    #[test]
    fn with_the_start_menu_open_the_answer_is_true_too() {
        let Some(_alone) = alone() else { return };
        let wanted = Other::new(Manner::Goes);
        press(&[VK_LWIN]);
        let is_open = || class(in_front()) == "Windows.UI.Core.CoreWindow";
        println!("the Start menu is open: {}", wait(Duration::from_secs(3), is_open));
        let worked = bring_to_front(wanted.handle());
        println!("a window comes in front of it: {worked}, and there is {} now", class(in_front()));
        assert_eq!(worked, in_front() == wanted.handle());
        if is_open() {
            press(&[VK_ESCAPE]);
        }
    }
}
