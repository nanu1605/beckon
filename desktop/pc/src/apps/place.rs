//! Minimise, maximise, restore, and show the desktop.

use std::time::Duration;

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
            GWL_STYLE, GetWindowLongPtrW, IsHungAppWindow, IsZoomed, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE,
            ShowWindowAsync, WINDOW_STYLE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
        },
    },
};

use super::{
    does_not_answer,
    front::bring_to_front,
    open_windows::{all, class, in_front, is_in_alt_tab, is_minimised, is_out_of_reach},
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
    // SAFETY: as above.
    let hangs = unsafe { IsHungAppWindow(window) }.as_bool();
    Err(if hangs {
        does_not_answer()
    } else if is_out_of_reach(window) {
        let why = "That window belongs to a program with administrator rights, so only the user can change its size.";
        not(ResultCode::NeedsAdmin, why)
    } else {
        not(ResultCode::Failed, "The window has kept its size. The user can change it with its own buttons.")
    })
}

/// Whether the user looks at the desktop: all windows that can be put away are away, and no other one is in front. Who has the keyboard
/// says little. That can be the taskbar, or the quick bar into which the wish was written.
fn desktop_is_shown() -> bool {
    let is_left = |window: &Window| !window.minimised && style(handle(window.handle)).contains(WS_MINIMIZEBOX);
    let front = in_front();
    let covers_it = !is_minimised(front) && is_in_alt_tab(front, None) && !is_part_of_windows(&class(front), "");
    !covers_it && !all(&[], None).iter().any(is_left)
}

/// Shows the desktop, or brings the windows back, as the Windows key and D do. Explorer remembers which windows it has put away. True
/// if the desktop is what one sees now.
pub fn show_desktop() -> Or<bool> {
    let was_shown = desktop_is_shown();
    // SAFETY: the object is alive while it is used, and frees itself.
    let asked = unsafe {
        CoCreateInstance::<_, IShellDispatch4>(&Shell, None, CLSCTX_INPROC_SERVER)
            .and_then(|shell| shell.ToggleDesktop())
    };
    // It also says yes when Explorer has done nothing.
    if asked.is_ok() && wait(Duration::from_millis(1_500), || desktop_is_shown() != was_shown) {
        return Ok(!was_shown);
    }
    // Explorer brings back only what it has put away itself. If the user has done that, the desktop stays, and that is no failure.
    if was_shown {
        return Ok(true);
    }
    let why = "Windows has not shown the desktop. The user can press the Windows key and D.";
    Err(not(ResultCode::Failed, why))
}
