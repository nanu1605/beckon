//! Asking a window to close, and noticing that its app asks something first. Nothing is ever forced.

use std::{
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::{
    pc::Closed,
    results::{Or, not},
};
use beckon_protocol::{identity::SHORT_NAME, protocol::ResultCode};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            Variant::VARIANT,
        },
        UI::{
            Accessibility::{
                CUIAutomation8, IUIAutomation2, TreeScope_Descendants, UIA_IsDialogPropertyId,
                UIA_WindowIsModalPropertyId,
            },
            Input::KeyboardAndMouse::IsWindowEnabled,
            WindowsAndMessaging::{GA_ROOTOWNER, GetAncestor, IsWindowVisible, PostMessageW, WM_CLOSE},
        },
    },
    core::Result,
};

use super::{
    does_not_answer,
    front::bring_to_front,
    open_windows::{class, cloaked, desktops, everything, exists, hangs, is_in_alt_tab, is_ours},
};
use crate::{
    app_rules::asks_inside,
    shell::{handle, is_denied, number, with_com},
};

/// How long an app may take (spec 10.3, action 2).
const LIMIT: Duration = Duration::from_secs(2);
/// A window that says "Saving…" comes and goes, so a question has to stay for a moment.
const STAYS: Duration = Duration::from_millis(300);
/// A program that ends hides its window first, and some take a moment until they are gone. Only one that stays for so long runs on.
const RUNS_ON: Duration = Duration::from_secs(1);
/// When to look inside a window, and how long that may take.
const LOOK_INSIDE: Duration = Duration::from_millis(700);
const LOOKING: Duration = Duration::from_millis(800);

/// Whether a question keeps a window open that is a window of its own. While it is there, the window behind it takes no input:
/// message boxes, Office and Chrome all do it so. Some apps only put a new window over the old one.
fn asks_in_front_of(window: HWND, before: &[isize]) -> bool {
    // SAFETY: Windows checks the handles itself.
    unsafe {
        let is_new = |other: &HWND| !before.contains(&number(*other)) && IsWindowVisible(*other).as_bool();
        let belongs = |other: &HWND| GetAncestor(*other, GA_ROOTOWNER) == GetAncestor(window, GA_ROOTOWNER);
        IsWindowVisible(window).as_bool() && !IsWindowEnabled(window).as_bool()
            || everything().into_iter().map(handle).any(|other| other != window && is_new(&other) && belongs(&other))
    }
}

/// Whether an app shows a question inside its window. A screen reader can find it, and so can this.
fn shows_a_question(window: HWND) -> Result<bool> {
    // SAFETY: all objects are alive while they are used, and free themselves.
    unsafe {
        let automation: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        automation.SetConnectionTimeout(500)?;
        automation.SetTransactionTimeout(500)?;
        let yes = VARIANT::from(true);
        let dialog = automation.CreatePropertyCondition(UIA_IsDialogPropertyId, &yes)?;
        let modal = automation.CreatePropertyCondition(UIA_WindowIsModalPropertyId, &yes)?;
        let either = automation.CreateOrCondition(&dialog, &modal)?;
        let all = automation.ElementFromHandle(window)?;
        Ok(all.FindFirst(TreeScope_Descendants, &either).is_ok())
    }
}

fn may_be_closed(window: HWND, own: &[isize]) -> Or<()> {
    if is_ours(window, own) {
        let why = format!("{SHORT_NAME} does not close itself. The user can end it with its icon beside the clock.");
        return Err(not(ResultCode::NotSupported, why));
    }
    // What Alt + Tab does not show belongs to something that runs in the background.
    if !is_in_alt_tab(window, desktops().as_ref()) {
        return Err(not(ResultCode::NotSupported, "That is no window of an app, so it stays open."));
    }
    Ok(())
}

/// Asks a window to close, once. A second time could answer the question that the first one has brought up, and the text would be lost.
pub fn close(window: HWND, own: &[isize]) -> Or<Closed> {
    may_be_closed(window, own)?;
    // A window on another virtual desktop is not drawn from the beginning. That must not count as closed.
    let (before, was_cloaked) = (everything(), cloaked(window) != 0);
    // SAFETY: Windows checks the handle itself.
    if unsafe { IsWindowEnabled(window) }.as_bool() {
        // SAFETY: as above. The message carries nothing, and nobody waits for the program.
        let asked = unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        // Here Windows says so itself if the program has more rights than this one.
        if asked.is_err_and(|error| is_denied(&error)) {
            let why = "That window belongs to a program with administrator rights, so only the user can close it.";
            return Err(not(ResultCode::NeedsAdmin, why));
        }
    }
    // A window behind a question does not get the message: it would vanish under it.
    let closed = watch(window, &before, was_cloaked);
    if closed == Closed::Asks {
        bring_to_front(window);
    }
    // Windows hides the window of a program that hangs, and shows a picture of it. So "hidden" says nothing about it either.
    if matches!(closed, Closed::Still | Closed::Hidden) && hangs(window) {
        return Err(does_not_answer());
    }
    Ok(closed)
}

/// Looks what becomes of it.
fn watch(window: HWND, before: &[isize], was_cloaked: bool) -> Closed {
    let begin = Instant::now();
    let (mut asks_since, mut hidden_since, mut has_looked_inside) = (None, None, false);
    // Since when something is so, if it still is.
    let since = |is_so: bool, before: Option<Instant>| is_so.then(|| before.unwrap_or_else(Instant::now));
    loop {
        // SAFETY: Windows checks the handle itself.
        let is_hidden = !unsafe { IsWindowVisible(window) }.as_bool() || !was_cloaked && cloaked(window) != 0;
        // Windows keeps the empty frame of a closed app from the Store for the next one.
        if !exists(window) || is_hidden && class(window) == "ApplicationFrameWindow" {
            return Closed::Gone;
        }
        asks_since = since(asks_in_front_of(window, before), asks_since);
        if asks_since.is_some_and(|since| since.elapsed() > STAYS) {
            return Closed::Asks;
        }
        hidden_since = since(is_hidden, hidden_since);
        if hidden_since.is_some_and(|since| since.elapsed() > RUNS_ON) {
            return Closed::Hidden;
        }
        if begin.elapsed() > LIMIT {
            return if is_hidden { Closed::Hidden } else { Closed::Still };
        }
        let is_time = !has_looked_inside && !is_hidden && begin.elapsed() > LOOK_INSIDE;
        if is_time && asks_inside(&class(window)) {
            has_looked_inside = true;
            let window = number(window);
            // The app may take its time with the answer, so this has a thread of its own.
            let look = move || shows_a_question(handle(window)).unwrap_or(false);
            if with_com(LOOKING, look) == Some(true) {
                return Closed::Asks;
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
}
