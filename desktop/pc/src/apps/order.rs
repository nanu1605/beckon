//! In which order the windows were used, and going to the next one.
//!
//! Windows does not tell anybody when a window was last used. So this app remembers it itself from its start on: Windows calls it
//! whenever another window comes to the front. That costs nothing while nothing happens.

use std::{
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::{pc::Window, results::Or};
use windows::Win32::{
    Foundation::HWND,
    System::SystemInformation::GetTickCount,
    UI::{
        Accessibility::{HWINEVENTHOOK, SetWinEventHook},
        WindowsAndMessaging::{
            DispatchMessageW, EVENT_SYSTEM_FOREGROUND, GetMessageW, MSG, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT,
        },
    },
};

use super::{
    front::bring_to_front,
    not_in_front,
    open_windows::{
        all, class, cloaked, describe, desktops, in_front, is_in_alt_tab, is_minimised, is_ours, is_shown,
        main_window_of,
    },
};
use crate::{
    app_rules::{Trail, is_part_of_windows, order},
    shell::{handle, number},
};

/// The windows that were in front, the last one first, and when they came there. More than this nobody goes back.
static USED: Mutex<Vec<(isize, u32)>> = Mutex::new(Vec::new());
const MOST: usize = 200;
/// When a small window of this app goes, Windows can put the desktop in front for a moment, in milliseconds, before it finds the next one.
/// Nobody has gone there. Whoever has clicked on the desktop and then held the button of the card was there longer ago.
const IN_PASSING: u32 = 1_000;
/// Within this time, "next" goes on from where the last one led.
const GOES_ON: Duration = Duration::from_secs(20);

fn used() -> MutexGuard<'static, Vec<(isize, u32)>> {
    USED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The clock of Windows.
pub fn now() -> u32 {
    // SAFETY: the call takes nothing.
    unsafe { GetTickCount() }
}

fn note(window: HWND, at: u32) {
    let window = number(main_window_of(window));
    let mut used = used();
    used.retain(|(other, _)| *other != window);
    used.insert(0, (window, at));
    used.truncate(MOST);
}

unsafe extern "system" fn came_to_the_front(
    _: HWINEVENTHOOK,
    _: u32,
    window: HWND,
    object: i32,
    _: i32,
    _: u32,
    at: u32,
) {
    if object == OBJID_WINDOW.0 {
        note(window, at);
    }
}

/// Listens for as long as the app runs. Windows reports to the thread that has asked, and only while it fetches its messages.
pub fn listen() {
    let listen = || {
        let event = EVENT_SYSTEM_FOREGROUND;
        let mut message = MSG::default();
        // SAFETY: the function above has the form that Windows wants, and it lives as long as the app. Windows writes only into
        // `message`, and gets back what it has written.
        unsafe {
            SetWinEventHook(event, event, None, Some(came_to_the_front), 0, 0, WINEVENT_OUTOFCONTEXT);
            while GetMessageW(&raw mut message, None, 0, 0).0 > 0 {
                DispatchMessageW(&raw const message);
            }
        }
    };
    let _ = thread::Builder::new().name("windows in use".to_owned()).spawn(listen);
}

/// When a window has come to the front the last time, on the clock of Windows.
pub fn came_at(window: isize) -> Option<u32> {
    used().iter().find(|(other, _)| *other == window).map(|(_, at)| *at)
}

/// The window that was in front last and does not belong to this app. The taskbar, the Start menu and notifications only come in between, but
/// whoever has gone to the desktop works in no window any more.
pub fn last_of_others(own: &[isize]) -> Option<HWND> {
    last_of(|window| !is_ours(window, own))
}

/// The window that was in front before one of the small ones of this app. That can also be its main window.
pub fn last_but(small: &[isize]) -> Option<HWND> {
    last_of(|window| !small.contains(&number(window)) && cloaked(window) == 0)
}

fn last_of(counts: impl Fn(HWND) -> bool) -> Option<HWND> {
    let (used, now) = (used().clone(), now());
    let is_desktop = |window: &HWND| ["Progman", "WorkerW"].contains(&class(*window).as_str());
    let comes_between = |window: &HWND| is_part_of_windows(&class(*window), &describe(*window).program);
    let others = used.into_iter().map(|(window, at)| (handle(window), at));
    let mut others = others.filter(|(window, _)| counts(*window) && is_shown(*window));
    let is_it = |(window, at): &(HWND, u32)| {
        if is_desktop(window) {
            now.wrapping_sub(*at) > IN_PASSING
        } else {
            !is_minimised(*window) && !comes_between(window)
        }
    };
    others.find(is_it).map(|(window, _)| window)
}

fn sorted(mut windows: Vec<Window>) -> Vec<Window> {
    // The one that was in front when this app began has never come there since.
    let front = in_front();
    if used().first().is_none_or(|(last, _)| *last != number(main_window_of(front))) {
        note(front, now());
    }
    let lying: Vec<isize> = windows.iter().map(|window| window.handle).collect();
    let order = order(&lying, &used().iter().map(|(window, _)| *window).collect::<Vec<_>>());
    windows.sort_by_key(|window| order.iter().position(|one| *one == window.handle));
    windows
}

/// All windows but those of this app, on the present desktop or on all of them. The one used last comes first.
pub fn windows(own: &[isize], everywhere: bool) -> Vec<Window> {
    sorted(all(own, everywhere.then(desktops).flatten().as_ref()))
}

/// Where the last step has led, and when it was.
pub type LastStep = Mutex<Option<(Trail, Instant)>>;

/// Goes to the next window, or to the one before. Only those on the present desktop count, as with Alt + Tab.
pub fn step(back: bool, own: &[isize], last: &LastStep) -> Or<Option<Window>> {
    let windows = windows(own, false);
    let now: Vec<isize> = windows.iter().map(|window| window.handle).collect();
    let mut front = number(main_window_of(in_front()));
    // Whoever types into the quick bar is still in the window behind it. The main window of this app is one to go away from.
    if own.contains(&front) && !is_in_alt_tab(handle(front), None) {
        front = now.first().copied().unwrap_or_default();
    }
    let to = {
        let mut last = last.lock().unwrap_or_else(PoisonError::into_inner);
        let (trail, when) = last.take().unzip();
        let goes_on = when.is_some_and(|when: Instant| when.elapsed() < GOES_ON);
        let mut trail: Trail = trail.unwrap_or_default();
        let to = trail.step(now, front, goes_on, back);
        *last = Some((trail, Instant::now()));
        to
    };
    let Some(window) = windows.into_iter().find(|window| Some(window.handle) == to) else { return Ok(None) };
    let there = handle(window.handle);
    if bring_to_front(there) { Ok(Some(window)) } else { Err(not_in_front(there)) }
}
