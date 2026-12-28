//! Minimise, maximise, restore, and show the desktop.

use std::{
    sync::{Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use beckon_core::act::{
    pc::{Size, Window},
    results::{Or, not},
};
use beckon_protocol::protocol::ResultCode;
use windows::Win32::{
    Foundation::HWND,
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::{
        Shell::{IShellDispatch4, Shell},
        WindowsAndMessaging::{
            GWL_STYLE, GetWindowLongPtrW, IsZoomed, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, ShowWindowAsync,
            WINDOW_STYLE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
        },
    },
};

use super::{
    does_not_answer,
    front::bring_to_front,
    open_windows::{
        all, class, exists, fills_most_of_the_screen, hangs, in_front, is_in_alt_tab, is_minimised, is_out_of_reach,
    },
};
use crate::{
    app_rules::is_part_of_windows,
    shell::{handle, wait},
};

fn style(window: HWND) -> WINDOW_STYLE {
    // SAFETY: Windows checks the handle itself.
    WINDOW_STYLE(unsafe { GetWindowLongPtrW(window, GWL_STYLE) } as u32)
}

fn fills_the_screen(window: HWND) -> bool {
    // SAFETY: Windows checks the handle itself.
    unsafe { IsZoomed(window) }.as_bool()
}

/// Changes the size of a window. What the call returns only says that the wish is on its way, so this looks afterwards.
pub fn resize(window: HWND, to: Size) -> Or<()> {
    let is_so = || match to {
        Size::Minimised => is_minimised(window),
        Size::Maximised => fills_the_screen(window) && !is_minimised(window),
        Size::Normal => !fills_the_screen(window) && !is_minimised(window),
    };
    if is_so() {
        return Ok(());
    }
    if to == Size::Maximised && !style(window).contains(WS_MAXIMIZEBOX) {
        return Err(not(ResultCode::NotSupported, "This window has a fixed size, so it cannot fill the screen."));
    }
    let was_down = is_minimised(window);
    if to != Size::Minimised {
        bring_to_front(window);
    }
    // One that filled the screen before it was minimised fills it again, and that is what "restore" means then.
    if is_so() || to == Size::Normal && was_down && !is_minimised(window) {
        return Ok(());
    }
    let how = match to {
        Size::Minimised => SW_MINIMIZE,
        Size::Maximised => SW_MAXIMIZE,
        Size::Normal => SW_RESTORE,
    };
    // SAFETY: Windows checks the handle itself. This does not wait for the program.
    let _ = unsafe { ShowWindowAsync(window, how) };
    if wait(Duration::from_millis(800), is_so) {
        return Ok(());
    }
    Err(if hangs(window) {
        does_not_answer()
    } else if is_out_of_reach(window) {
        let why = "That window belongs to a program with administrator rights, so only the user can change its size.";
        not(ResultCode::NeedsAdmin, why)
    } else {
        not(ResultCode::Failed, "The window has kept its size. The user can change it with its own buttons.")
    })
}

/// The windows that can be put away and are not, the foremost one first.
fn left() -> Vec<isize> {
    let is_left = |window: &Window| !window.minimised && style(handle(window.handle)).contains(WS_MINIMIZEBOX);
    all(&[], None).iter().filter(|window| is_left(window)).map(|window| window.handle).collect()
}

/// Whether the user looks at the desktop: all windows that can be put away are away, and no other one covers it, such as a game. A small
/// question that is still open may lie on it. Who has the keyboard says little. That can be the taskbar, or the quick bar into which the
/// wish was written.
fn desktop_is_shown() -> bool {
    let front = in_front();
    let is_window = !is_minimised(front) && is_in_alt_tab(front, None) && !is_part_of_windows(&class(front), "");
    !(is_window && fills_most_of_the_screen(front)) && left().is_empty()
}

/// How long all windows together may take to go away or to come back.
const ALL_OF_THEM: Duration = Duration::from_millis(1_200);

/// What was put away for the desktop the last time, the foremost one first.
static AWAY: Mutex<Vec<isize>> = Mutex::new(Vec::new());

fn away() -> MutexGuard<'static, Vec<isize>> {
    AWAY.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Shows the desktop, or brings the windows back, as the Windows key and D do.
pub fn show_desktop(on: bool) -> Or<()> {
    let (is_shown, now) = (desktop_is_shown(), left());
    let some_are_away = || away().iter().map(|window| handle(*window)).any(|one| exists(one) && is_minimised(one));
    let is_so_already = if on { is_shown } else { !is_shown && !some_are_away() };
    if is_so_already {
        return Ok(());
    }
    if on && !now.is_empty() {
        *away() = now;
    }
    // Whoever has opened something on the desktop wants the others beside it. The switch would only put that away too.
    if (on || is_shown) && with_the_switch(on) || one_by_one(on) {
        if !on {
            away().clear();
        }
        return Ok(());
    }
    Err(not(
        ResultCode::Failed,
        if on {
            "Windows has not shown the desktop. The user can press the Windows key and D."
        } else {
            "Windows brings back only what it has put away all at once. The user can click on the others in the taskbar."
        },
    ))
}

/// Explorer has one switch for both ways, so whoever uses it has to look first which way it would go.
fn with_the_switch(on: bool) -> bool {
    // SAFETY: the object is alive while it is used, and frees itself.
    let asked = unsafe {
        CoCreateInstance::<_, IShellDispatch4>(&Shell, None, CLSCTX_INPROC_SERVER)
            .and_then(|shell| shell.ToggleDesktop())
    };
    // It also says yes when Explorer has done nothing.
    asked.is_ok() && wait(ALL_OF_THEM, || desktop_is_shown() == on)
}

/// Explorer forgets what it has put away as soon as another window comes to the front, and then its switch goes the wrong way. This app
/// remembers it too.
pub fn one_by_one(on: bool) -> bool {
    let mut away = away();
    if on {
        let more = left().into_iter().filter(|window| !away.contains(window)).collect::<Vec<_>>();
        away.extend(more);
    }
    let open: Vec<HWND> = away.iter().copied().map(handle).filter(|window| exists(*window)).collect();
    if !on && open.is_empty() {
        return false;
    }
    // The foremost one comes last, so that it lies on top again.
    for window in open.iter().rev().filter(|window| is_minimised(**window) != on) {
        // SAFETY: Windows checks the handle itself. This does not wait for the program.
        let _ = unsafe { ShowWindowAsync(*window, if on { SW_MINIMIZE } else { SW_RESTORE }) };
    }
    let all_are_so = || open.iter().all(|window| is_minimised(*window) == on || !exists(*window));
    if !wait(ALL_OF_THEM, || all_are_so() && (!on || desktop_is_shown())) {
        return false;
    }
    if let Some(foremost) = open.first().filter(|_| !on) {
        bring_to_front(*foremost);
    }
    true
}
