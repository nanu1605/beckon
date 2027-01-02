//! The glass of the main window (spec 13.3): Windows draws the blurred desktop behind the whole window, and the page lays its dark tint over
//! it. That needs Windows 11 from build 22621 on. Everywhere else the window is solid.
//!
//! Three things have to be right, or plain white lies behind the page. The window may have no picture of its own in Windows, which nobody
//! would ever clear (`no_redirection_bitmap`). Windows has to be told that the window is a dark one. And it takes the glass away as soon as
//! another window is active, unless the window goes on saying that it is. No machine for tests has all of this, so the app looks by itself
//! whether the glass is there, and goes without it if not.

use beckon_core::glass::{Behind, judge};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    Graphics::{
        Dwm::{
            DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW, DWMWA_CAPTION_COLOR, DWMWA_COLOR_NONE, DWMWA_SYSTEMBACKDROP_TYPE,
            DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DWMWINDOWATTRIBUTE,
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
        },
        Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetPixel, ReleaseDC,
            SRCCOPY, SelectObject,
        },
    },
    UI::{
        Controls::MARGINS,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{DefWindowProcW, GA_ROOT, GetAncestor, WM_NCACTIVATE, WindowFromPoint},
    },
};

use crate::win::place_of;

/// So many points next to each other are looked at, in the middle of the title bar, where the page draws nothing else.
const LOOKS_AT: i32 = 64;
/// The number of our answer to the messages of the window. The first one belongs to `win::end`.
const SUBCLASS: usize = 2;

fn set<T>(window: HWND, what: DWMWINDOWATTRIBUTE, value: &T) -> bool {
    let size = u32::try_from(size_of::<T>()).unwrap_or_default();
    // SAFETY: Windows reads exactly the bytes of `value`, which lives until the call returns, and checks the handle itself.
    unsafe { DwmSetWindowAttribute(window, what, std::ptr::from_ref(value).cast(), size) }.is_ok()
}

/// Round corners, as far as Windows has them (15.4). They have nothing to do with the glass.
pub fn round(window: HWND) {
    set(window, DWMWA_WINDOW_CORNER_PREFERENCE, &DWMWCP_ROUND);
}

/// Lets Windows draw the glass. Has to be called on the thread of the window. Returns whether Windows knows what is meant.
pub fn begin(window: HWND) -> bool {
    let is_known = set(window, DWMWA_USE_IMMERSIVE_DARK_MODE, &1_i32)
        && set(window, DWMWA_SYSTEMBACKDROP_TYPE, &DWMSBT_TRANSIENTWINDOW);
    if is_known {
        // SAFETY: the function below has the form that Windows wants, and it ends with the window.
        unsafe {
            let _ = SetWindowSubclass(window, Some(hears), SUBCLASS, 0);
            DefWindowProcW(window, WM_NCACTIVATE, WPARAM(1), LPARAM(-1));
        }
    }
    is_known
}

/// A second way, for a Windows that draws the glass only behind its own frame: the frame then reaches into the whole window.
pub fn reach_in(window: HWND) {
    let all = MARGINS { cxLeftWidth: -1, cxRightWidth: -1, cyTopHeight: -1, cyBottomHeight: -1 };
    // SAFETY: Windows only reads the four numbers, and checks the handle itself.
    let _ = unsafe { DwmExtendFrameIntoClientArea(window, &raw const all) };
    set(window, DWMWA_CAPTION_COLOR, &DWMWA_COLOR_NONE);
}

pub fn end(window: HWND) {
    let none = MARGINS::default();
    // SAFETY: as above.
    unsafe {
        let _ = RemoveWindowSubclass(window, Some(hears), SUBCLASS);
        let _ = DwmExtendFrameIntoClientArea(window, &raw const none);
    }
    set(window, DWMWA_SYSTEMBACKDROP_TYPE, &DWMSBT_NONE);
}

/// Windows takes the glass away from a window that is not active, and asks this message first. Firefox and Electron answer like this too.
unsafe extern "system" fn hears(window: HWND, message: u32, w: WPARAM, l: LPARAM, _: usize, _: usize) -> LRESULT {
    let (w, l) = if message == WM_NCACTIVATE { (WPARAM(1), LPARAM(-1)) } else { (w, l) };
    // SAFETY: Windows gets back what it has sent, but for this one message.
    unsafe { DefSubclassProc(window, message, w, l) }
}

/// Looks at a few points in the middle of the title bar. They are used for this sum and kept nowhere (17.7).
pub fn look(window: HWND, scale: f64) -> Behind {
    let Some(place) = place_of(window) else { return Behind::Covered };
    #[expect(clippy::cast_possible_truncation, reason = "half of the title bar has a few dozen pixels")]
    let y = place.top + (24.0 * scale).round() as i32;
    let x = i32::midpoint(place.left, place.right) - LOOKS_AT / 2;
    let is_ours = |x: i32| {
        // SAFETY: both calls take a point or a handle and return a handle.
        unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) == window }
    };
    if !is_ours(x) || !is_ours(x + LOOKS_AT - 1) {
        return Behind::Covered;
    }
    // SAFETY: every object that is made here is also freed here, and the picture is large enough for what goes into it.
    let (is_read, colours) = unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let picture = CreateCompatibleBitmap(screen, LOOKS_AT, 1);
        let before = SelectObject(memory, picture.into());
        let is_read = BitBlt(memory, 0, 0, LOOKS_AT, 1, Some(screen), x, y, SRCCOPY).is_ok();
        let colours: Vec<u32> = (0..LOOKS_AT).map(|at| GetPixel(memory, at, 0).0).collect();
        SelectObject(memory, before);
        let _ = (DeleteObject(picture.into()), DeleteDC(memory), ReleaseDC(None, screen));
        (is_read, colours)
    };
    if !is_read {
        return Behind::Covered;
    }
    judge(&colours)
}
