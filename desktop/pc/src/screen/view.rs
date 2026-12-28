//! Whether anything may be looked at now, and what the user means by "the screen" and "this window".

use std::mem::size_of;

use beckon_core::{
    act::{
        pc::Window,
        results::{Or, not},
    },
    place::Rect,
};
use beckon_protocol::{
    actions::SystemScreenshotParametersArea as Area,
    protocol::ResultCode::{Failed, NotFound, NotSupported},
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, POINT, RECT, TRUE},
        Graphics::{
            Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
            Gdi::{
                EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITORINFO,
                MonitorFromPoint, MonitorFromWindow,
            },
        },
        System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW},
        UI::{
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            Shell::{QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState},
            WindowsAndMessaging::{GetCursorPos, GetLastActivePopup, IsWindowVisible, IsZoomed},
        },
    },
    core::{BOOL, w},
};

use super::SWITCHED_OFF;
use crate::{
    pictures::{around, common},
    shell::{handle, own_desktop_is_in_front, until_zero},
};

/// A screen of the desktop. To anybody but Windows, its handle is only a number.
#[derive(Clone, Copy, Debug)]
pub struct Screen {
    pub handle: isize,
    pub edges: Rect,
    /// 1.5 at 150%.
    pub scale: f64,
}

/// What a picture is taken of.
pub struct View {
    pub area: Rect,
    /// The screens of which something is in it. Each of them shows that a picture was taken.
    pub screens: Vec<Screen>,
    /// The number of the screen that is meant, counted from the left, and how many there are.
    pub number: (usize, usize),
}

/// Says why nothing may be looked at now, if so. Never goes around what Windows or the user has switched off.
pub fn may_look(locked: bool) -> Or<()> {
    if locked {
        return Err(not(Failed, "The PC is locked, so there is nothing to see until the user has unlocked it."));
    }
    if !own_desktop_is_in_front() {
        let why = "Windows is asking for a password or for permission, and no app may see that. The user has to answer it first.";
        return Err(not(Failed, why));
    }
    if !screenshots_are_allowed() {
        return Err(not(NotSupported, SWITCHED_OFF));
    }
    // SAFETY: the call takes nothing and returns a number.
    if unsafe { SHQueryUserNotificationState() }.is_ok_and(|state| state == QUNS_RUNNING_D3D_FULL_SCREEN) {
        let why = "A game has the whole screen to itself, so nothing could show that a picture is taken. The user has to leave \
                   its full screen first.";
        return Err(not(NotSupported, why));
    }
    Ok(())
}

/// Whether the switches for screenshots in the settings of Windows 11 are on: the one for the whole PC, that of this user, and
/// that for desktop apps. The newer way to take a picture says so itself, but the older one would go around them.
fn screenshots_are_allowed() -> bool {
    let all = w!(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\graphicsCaptureProgrammatic"
    );
    let desktop = w!(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\graphicsCaptureProgrammatic\\NonPackaged"
    );
    [(HKEY_LOCAL_MACHINE, all), (HKEY_CURRENT_USER, all), (HKEY_CURRENT_USER, desktop)].into_iter().all(
        |(root, key)| {
            let mut text = [0_u16; 16];
            let mut size = u32::try_from(size_of_val(&text)).unwrap_or_default();
            let place = Some((&raw mut text).cast());
            // SAFETY: Windows writes at most `size` bytes into `text`, and ends the text with a zero.
            let known =
                unsafe { RegGetValueW(root, key, w!("Value"), RRF_RT_REG_SZ, None, place, Some(&raw mut size)) };
            known.is_err() || until_zero(&text) != "Deny"
        },
    )
}

/// Finds out what is meant. `in_use` is the window that the user works in, or did before they turned to the assistant. Its screen
/// is the one that is meant, and without such a window it is the one with the mouse.
pub fn view(area: Area, in_use: Option<Window>) -> Or<View> {
    let all = screens();
    let window = in_use.filter(|window| !window.minimised).map(|window| handle(window.handle));
    let mouse = pointer().map_or_else(POINT::default, |(x, y)| POINT { x, y });
    // SAFETY: Windows checks the handle itself, and always names a screen.
    let meant = unsafe {
        match window {
            Some(window) => MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST),
            None => MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST),
        }
    };
    let at = all.iter().position(|screen| screen.handle == meant.0 as isize);
    let everywhere = all.iter().map(|screen| screen.edges).reduce(around);
    let (Some(at), Some(everywhere)) = (at, everywhere) else {
        return Err(not(Failed, "Windows names no screen at the moment, so there is nothing to see."));
    };
    let area = match (area, window) {
        (Area::AllScreens, _) => Some(everywhere),
        (Area::Screen, _) => Some(all[at].edges),
        (Area::Window, None) => None,
        (Area::Window, Some(window)) => edges_of(window).and_then(|edges| common(edges, everywhere)),
    };
    let Some(area) = area else {
        let why = "No window is in front, so there is none to look at. The user can ask for the whole screen instead.";
        return Err(not(NotFound, why));
    };
    let number = (at + 1, all.len());
    let screens = all.into_iter().filter(|screen| common(screen.edges, area).is_some()).collect();
    Ok(View { area, screens, number })
}

/// Where the mouse is.
pub fn pointer() -> Option<(i32, i32)> {
    let mut at = POINT::default();
    // SAFETY: Windows writes only into `at`.
    unsafe { GetCursorPos(&raw mut at) }.ok().map(|()| (at.x, at.y))
}

fn rect(RECT { left, top, right, bottom }: RECT) -> Rect {
    Rect { left, top, right, bottom }
}

/// What one sees of a window and of a question that it has open. That is a window of its own, and mostly what the user means.
fn edges_of(window: HWND) -> Option<Rect> {
    // SAFETY: Windows checks the handle itself.
    let last = unsafe { GetLastActivePopup(window) };
    match (visible_edges(window), (last != window).then(|| visible_edges(last)).flatten()) {
        (Some(own), Some(question)) if common(own, question).is_some() => Some(around(own, question)),
        // Between two that lie apart, there would be windows that nobody has asked for.
        (own, question) => question.or(own),
    }
}

/// Whether one sees a window if nothing lies above it. The Start menu and others are only taken out of sight when they close, and
/// in their place would be something that nobody has asked for.
fn is_shown(window: HWND) -> bool {
    let mut hidden = 0_u32;
    let size = u32::try_from(size_of_val(&hidden)).unwrap_or_default();
    // SAFETY: Windows writes only into `hidden`, and checks the handle itself.
    unsafe {
        let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut hidden).cast(), size);
        IsWindowVisible(window).as_bool() && hidden == 0
    }
}

/// `GetWindowRect` would add an invisible border of 7 points (at 100%) on three sides. A window that fills its screen can stick
/// out a little, and that would show on the screen beside it.
fn visible_edges(window: HWND) -> Option<Rect> {
    if !is_shown(window) {
        return None;
    }
    let mut edges = RECT::default();
    let size = u32::try_from(size_of::<RECT>()).unwrap_or_default();
    // SAFETY: Windows writes only into `edges`, and checks the handle itself. It always names a screen.
    let (known, screen) = unsafe {
        let place = (&raw mut edges).cast();
        let known = DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, place, size);
        (known, IsZoomed(window).as_bool().then(|| MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST)))
    };
    known.ok()?;
    let edges = rect(edges);
    common(edges, screen.and_then(describe).map_or(edges, |screen| screen.edges))
}

fn describe(screen: HMONITOR) -> Option<Screen> {
    let mut info =
        MONITORINFO { cbSize: u32::try_from(size_of::<MONITORINFO>()).unwrap_or_default(), ..Default::default() };
    let (mut dpi, mut same) = (96, 96);
    // SAFETY: Windows checks the handle itself, and both calls write only into the places given to them.
    unsafe {
        GetMonitorInfoW(screen, &raw mut info).as_bool().then_some(())?;
        let _ = GetDpiForMonitor(screen, MDT_EFFECTIVE_DPI, &raw mut dpi, &raw mut same);
    }
    Some(Screen { handle: screen.0 as isize, edges: rect(info.rcMonitor), scale: f64::from(dpi) / 96.0 })
}

/// All screens, from the left to the right.
fn screens() -> Vec<Screen> {
    unsafe extern "system" fn add(screen: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else uses it
        // meanwhile.
        unsafe { &mut *(list.0 as *mut Vec<Screen>) }.extend(describe(screen));
        TRUE
    }
    let mut screens: Vec<Screen> = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(add), LPARAM(&raw mut screens as isize)) };
    screens.sort_by_key(|screen| (screen.edges.left, screen.edges.top));
    screens
}
