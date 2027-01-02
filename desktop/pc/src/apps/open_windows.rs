//! The windows that Alt + Tab shows, whose they are, and which are out of reach.

use std::{ffi::c_void, process, time::Duration};

use beckon_core::act::pc::Window;
use windows::{
    Wdk::System::SystemInformation::{NtQuerySystemInformation, SYSTEM_INFORMATION_CLASS},
    Win32::{
        Foundation::{HANDLE, HWND, LPARAM, RECT, TRUE, UNICODE_STRING},
        Graphics::{
            Dwm::{DWM_CLOAKED_SHELL, DWMWA_CLOAKED, DwmGetWindowAttribute},
            Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
        },
        Security::{
            GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
            TokenIntegrityLevel,
        },
        Storage::{
            EnhancedStorage::PKEY_AppUserModel_ID, FileSystem::QueryDosDeviceW,
            Packaging::Appx::GetApplicationUserModelId,
        },
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            Threading::{
                GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            },
        },
        UI::{
            Shell::{
                IVirtualDesktopManager,
                PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
                VirtualDesktopManager,
            },
            WindowsAndMessaging::{
                EnumWindows, FindWindowExW, GW_OWNER, GWL_EXSTYLE, GetClassNameW, GetForegroundWindow, GetPropW,
                GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsHungAppWindow,
                IsIconic, IsWindow, IsWindowVisible, WINDOW_EX_STYLE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
                WS_EX_TOOLWINDOW,
            },
        },
    },
    core::{BOOL, GUID, HSTRING, Owned, PWSTR, Result, w},
};

use super::{front::bring_to_front, order::last_of_others};
use crate::{
    app_rules::is_part_of_windows,
    shell::{handle, is_denied, number, size, until_zero, wait},
};

// One window.

pub fn class(window: HWND) -> String {
    let mut name = [0; 128];
    // SAFETY: Windows checks the handle itself, and writes no more than there is room for.
    unsafe { GetClassNameW(window, &mut name) };
    until_zero(&name)
}

/// The title as Windows knows it. This does not wait for the program, so one that hangs does no harm. Only for a window of this app
/// itself, Windows sends the question on to its thread and waits for the answer.
fn title(window: HWND) -> String {
    let mut text = [0; 512];
    // SAFETY: as above.
    unsafe { GetWindowTextW(window, &mut text) };
    until_zero(&text)
}

pub fn exists(window: HWND) -> bool {
    // SAFETY: Windows checks the handle itself.
    unsafe { IsWindow(Some(window)) }.as_bool()
}

/// Whether somebody could see the window if nothing lay above it: it may be minimised, but neither hidden nor empty.
pub fn is_shown(window: HWND) -> bool {
    let mut place = RECT::default();
    // SAFETY: Windows checks the handle itself and writes only into `place`.
    unsafe {
        IsWindowVisible(window).as_bool()
            && GetWindowRect(window, &raw mut place).is_ok()
            && place.right > place.left
            && place.bottom > place.top
    }
}

pub fn is_minimised(window: HWND) -> bool {
    // SAFETY: Windows checks the handle itself.
    unsafe { IsIconic(window) }.as_bool()
}

/// Whether the program behind a window does not answer. Windows says so only after some seconds.
pub fn hangs(window: HWND) -> bool {
    // SAFETY: Windows checks the handle itself.
    unsafe { IsHungAppWindow(window) }.as_bool()
}

/// Why Windows does not draw a window although it calls it visible: 0 if it does. That happens to sleeping apps of the Store, and to
/// all windows on another desktop.
pub fn cloaked(window: HWND) -> u32 {
    let mut why = 0_u32;
    // SAFETY: Windows checks the handle itself and writes no more than the size that it is told.
    let _ = unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut why).cast(), size::<u32>()) };
    why
}

fn extended_style(window: HWND) -> WINDOW_EX_STYLE {
    // SAFETY: Windows checks the handle itself.
    WINDOW_EX_STYLE(unsafe { GetWindowLongPtrW(window, GWL_EXSTYLE) } as u32)
}

fn owner(window: HWND) -> Option<HWND> {
    // SAFETY: Windows checks the handle itself.
    unsafe { GetWindow(window, GW_OWNER) }.ok()
}

/// The window that Alt + Tab shows for this one: a question counts for the window behind it. With WS_EX_APPWINDOW, a window has a place
/// there itself, although it belongs to another one. Whoever wants that one closed does not mean the whole app.
pub fn main_window_of(window: HWND) -> HWND {
    let mut main = window;
    while !extended_style(main).contains(WS_EX_APPWINDOW)
        && let Some(behind) = owner(main).filter(|behind| is_shown(*behind))
    {
        main = behind;
    }
    main
}

/// The window that has the keyboard, or nothing.
/// Whether a window takes more than half of its screen.
pub fn fills_most_of_the_screen(window: HWND) -> bool {
    let (mut place, mut screen) =
        (RECT::default(), MONITORINFO { cbSize: size::<MONITORINFO>(), ..Default::default() });
    // SAFETY: Windows checks the handle itself, and writes only into these two.
    let is_known = unsafe {
        let its = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        GetWindowRect(window, &raw mut place).is_ok() && GetMonitorInfoW(its, &raw mut screen).as_bool()
    };
    let area = |place: RECT| i64::from(place.right - place.left) * i64::from(place.bottom - place.top);
    is_known && 2 * area(place) > area(screen.rcMonitor)
}

pub fn in_front() -> HWND {
    // SAFETY: the call takes nothing and returns a handle or nothing.
    unsafe { GetForegroundWindow() }
}

// Which windows are there for the user.

/// Knows which windows are on another virtual desktop. Without it, a window on another desktop counts as one that is not there.
pub fn desktops() -> Option<IVirtualDesktopManager> {
    // SAFETY: the call makes an object that frees itself.
    unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_INPROC_SERVER) }.ok()
}

/// Whether a window is on another virtual desktop. A sleeping app from the Store is on no desktop at all. Windows says of it too that it
/// is not on the present one, but then the number of its desktop is 0.
fn is_elsewhere(window: HWND, desktops: &IVirtualDesktopManager) -> bool {
    // SAFETY: the object is alive, and Windows checks the handle itself.
    unsafe {
        desktops.IsWindowOnCurrentVirtualDesktop(window).is_ok_and(|here| !here.as_bool())
            && desktops.GetWindowDesktopId(window).is_ok_and(|desktop| desktop != GUID::zeroed())
    }
}

/// Whether Alt + Tab shows this window, as far as Microsoft describes it: a tool window and one that cannot be activated never, a
/// window that belongs to another one only if that one is hidden, and WS_EX_APPWINDOW overrules both.
pub fn is_in_alt_tab(window: HWND, desktops: Option<&IVirtualDesktopManager>) -> bool {
    let style = extended_style(window);
    let is_app = style.contains(WS_EX_APPWINDOW);
    let is_aside = style.contains(WS_EX_TOOLWINDOW) || style.contains(WS_EX_NOACTIVATE);
    if !is_shown(window) || !is_app && is_aside {
        return false;
    }
    let mut above = owner(window).filter(|_| !is_app);
    // A hidden tool window as the owner is the usual way to keep a window out of the list.
    while let Some(owned_by) = above {
        if is_shown(owned_by) || extended_style(owned_by).contains(WS_EX_TOOLWINDOW) {
            return false;
        }
        above = owner(owned_by);
    }
    // SAFETY: Windows checks the handle itself. This mark stays on a window that has asked for no button in the taskbar.
    let is_taken_out = !unsafe { GetPropW(window, w!("ITaskList_Deleted")) }.is_invalid();
    let why = cloaked(window);
    let is_drawn = why == 0 || why == DWM_CLOAKED_SHELL && desktops.is_some_and(|all| is_elsewhere(window, all));
    !is_taken_out && is_drawn
}

/// Every window on the desktop, from front to back.
pub fn everything() -> Vec<isize> {
    unsafe extern "system" fn add(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else uses it
        // meanwhile.
        unsafe { &mut *(list.0 as *mut Vec<isize>) }.push(number(window));
        TRUE
    }
    let mut windows = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut windows as isize)) };
    windows
}

/// The windows of all apps but this one, from front to back. A window without a title is one that only its program knows.
pub fn all(own: &[isize], desktops: Option<&IVirtualDesktopManager>) -> Vec<Window> {
    let shown = everything().into_iter().map(handle);
    shown
        .filter(|window| is_in_alt_tab(*window, desktops) && !is_ours(*window, own))
        .map(describe)
        .filter(|window| !window.title.is_empty())
        .filter(|window| !is_part_of_windows(&class(handle(window.handle)), &window.program))
        .collect()
}

pub fn is_ours(window: HWND, own: &[isize]) -> bool {
    own.contains(&number(window)) || process_of(window) == process::id()
}

/// The window that the user works in. If a small one of this app is in front, it is the one before it. For the bar, that is `before`. Whoever has
/// held the button of the card with the mouse is in the card, and means the window that they came from. Nobody works on the desktop or in
/// the taskbar, and the main window of this app is never touched.
pub fn in_use(before: Option<isize>, own: &[isize]) -> Option<Window> {
    // While one window hands over to the next, there is none for a moment. Or the desktop is in front, or the card that has just gone: Windows
    // still names it, and then it is no window any more. On a busy PC that can take a while, and now and then Windows gives the keyboard to
    // nobody. Then the window that was in front before gets it from here, unless the user has gone to the desktop themselves.
    let is_settled = || {
        let front = in_front();
        if is_ours(front, own) {
            before.is_some() || is_in_alt_tab(front, None)
        } else {
            exists(front) && is_shown(front) && !is_desktop_or_taskbar(front)
        }
    };
    let last = || last_of_others(own).filter(|last| !is_desktop_or_taskbar(*last));
    if !wait(Duration::from_millis(600), is_settled)
        && !is_ours(in_front(), own)
        && let Some(last) = last()
    {
        bring_to_front(last);
        wait(Duration::from_millis(900), is_settled);
    }
    let front = in_front();
    let window = match before {
        _ if !is_ours(front, own) => front,
        Some(before) => handle(before),
        None if is_in_alt_tab(front, None) => return None,
        None => last()?,
    };
    let window = if exists(window) { window } else { last()? };
    (!is_desktop_or_taskbar(window)).then(|| describe(window))
}

/// What is in front, without a name. For the log, if there is no window to work in.
pub fn kind_of_front(own: &[isize]) -> &'static str {
    let front = in_front();
    if front.is_invalid() {
        "nobody"
    } else if !exists(front) {
        "gone"
    } else if is_ours(front, own) {
        "ours"
    } else if is_desktop_or_taskbar(front) {
        "desktop"
    } else {
        "another"
    }
}

fn is_desktop_or_taskbar(window: HWND) -> bool {
    ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].contains(&class(window).as_str())
}

// Whose they are.

pub fn look_into(process: u32) -> Result<Owned<HANDLE>> {
    // SAFETY: the call takes a number, and the handle is closed by its owner. This right is enough for all questions here, and
    // Windows gives it for programs of the same user, also for those with administrator rights.
    unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).map(|process| Owned::new(process)) }
}

/// The path of a program, or nothing. `opened` is its process, if this app may look into it.
pub fn program_of(process: u32, opened: Option<HANDLE>) -> String {
    let asked = opened.map(|process| {
        let (mut path, mut length) = ([0; 1024], 1024);
        let into = PWSTR(path.as_mut_ptr());
        // SAFETY: Windows writes at most `length` letters into `path`.
        let _ = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, into, &raw mut length) };
        until_zero(&path)
    });
    asked.filter(|path| !path.is_empty()).or_else(|| file_of(process)).unwrap_or_default()
}

/// The file of a process that this app may not open, such as a program with administrator rights or a virus scanner. Microsoft does not
/// describe this question, but other programs that show processes have asked it for years.
fn file_of(process: u32) -> Option<String> {
    const FILE_OF_PROCESS: SYSTEM_INFORMATION_CLASS = SYSTEM_INFORMATION_CLASS(88);
    #[repr(C)]
    struct Question {
        process: usize,
        name: UNICODE_STRING,
    }
    let mut path = vec![0_u16; 32_767];
    let name = UNICODE_STRING { Length: 0, MaximumLength: 65_534, Buffer: PWSTR(path.as_mut_ptr()) };
    let mut question = Question { process: process as usize, name };
    let (asked, room) = ((&raw mut question).cast(), size::<Question>());
    // SAFETY: Windows writes the path into the vector, whose size stands in the question, and nothing else.
    unsafe { NtQuerySystemInformation(FILE_OF_PROCESS, asked, room, std::ptr::null_mut()) }.ok().ok()?;
    let path = String::from_utf16_lossy(path.get(..usize::from(question.name.Length) / 2)?);
    // It begins with the name of the disk, such as `\Device\HarddiskVolume3`, and not with a letter.
    ('A'..='Z').find_map(|letter| {
        let mut disk = [0; 512];
        // SAFETY: Windows writes no more than there is room for.
        let length = unsafe { QueryDosDeviceW(&HSTRING::from(format!("{letter}:")), Some(&mut disk)) };
        let rest = (length > 0).then(|| path.strip_prefix(&until_zero(&disk))).flatten()?;
        rest.starts_with('\\').then(|| format!("{letter}:{rest}"))
    })
}

/// The id of an app that comes as a package. Only these have one that others can read. What another app gives itself stays its secret.
pub fn id_of_process(process: HANDLE) -> String {
    let (mut id, mut length) = ([0; 256], 256);
    // SAFETY: Windows writes at most `length` letters into `id`.
    let _ = unsafe { GetApplicationUserModelId(process, &raw mut length, Some(PWSTR(id.as_mut_ptr()))) };
    until_zero(&id)
}

/// The id that stands on the window itself: web apps, the frames of apps from the Store, also minimised ones, and the Control Panel.
fn id_of_window(window: HWND) -> String {
    // SAFETY: Windows checks the handle itself, and the store frees itself.
    let id = unsafe {
        SHGetPropertyStoreForWindow::<IPropertyStore>(window).and_then(|store| store.GetValue(&PKEY_AppUserModel_ID))
    };
    id.map(|id| id.to_string()).unwrap_or_default()
}

fn process_with(window: HWND) -> u32 {
    let mut process = 0;
    // SAFETY: Windows checks the handle itself and writes only into `process`.
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut process)) };
    process
}

/// Windows hides a window whose program has not answered for some seconds, and puts a picture in its place. The picture belongs to Windows
/// and has the same title, with a few words behind it. This is the window itself.
fn behind_the_picture(picture: HWND) -> Option<HWND> {
    let shown = title(picture);
    let is_it = |window: &HWND| {
        let its = || Some(title(*window)).filter(|title| !title.is_empty());
        hangs(*window) && !is_picture(*window) && its().is_some_and(|title| shown.starts_with(&title))
    };
    everything().into_iter().map(handle).find(is_it)
}

pub fn is_picture(window: HWND) -> bool {
    class(window) == "Ghost"
}

/// The process of the app behind a window. The frame around an app of the Store belongs to a helper of Windows. The app itself is in a
/// window inside, but only as long as the frame is not minimised.
fn process_of(window: HWND) -> u32 {
    let its = if class(window) == "ApplicationFrameWindow" {
        // SAFETY: Windows checks the handle itself, and the text lives as long as the program.
        unsafe { FindWindowExW(Some(window), None, w!("Windows.UI.Core.CoreWindow"), None) }.ok()
    } else if is_picture(window) {
        behind_the_picture(window)
    } else {
        None
    };
    process_with(its.unwrap_or(window))
}

pub fn describe(window: HWND) -> Window {
    let process = process_of(window);
    let opened = look_into(process).ok();
    let mut id = id_of_window(window);
    if id.is_empty() {
        id = opened.as_ref().map(|process| id_of_process(**process)).unwrap_or_default();
    }
    Window {
        handle: number(window),
        title: title(window),
        id,
        program: program_of(process, opened.as_deref().copied()),
        process,
        minimised: is_minimised(window),
    }
}

/// How trusted a process is: 0x2000 for most programs, 0x3000 for those with administrator rights.
fn trust(process: HANDLE) -> Result<u32> {
    let mut token = HANDLE::default();
    // The label is followed by the text that it points to.
    let (mut label, mut length) = ([0_u64; 16], 0);
    // SAFETY: Windows writes only into the places given to it, and no more than the size that it is told. What the label points to
    // lies behind it in the same memory.
    unsafe {
        OpenProcessToken(process, TOKEN_QUERY, &raw mut token)?;
        let token = Owned::new(token);
        let into: *mut c_void = label.as_mut_ptr().cast();
        GetTokenInformation(*token, TokenIntegrityLevel, Some(into), size::<[u64; 16]>(), &raw mut length)?;
        let sid = (*label.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let last = u32::from(*GetSidSubAuthorityCount(sid)).saturating_sub(1);
        Ok(*GetSidSubAuthority(sid, last))
    }
}

/// Whether Windows keeps this app away from a window, because its program has more rights. On an account without administrator rights,
/// such a program runs as somebody else, and already the question is refused. This is to explain what did not work, and never a reason not
/// to try.
pub fn is_out_of_reach(window: HWND) -> bool {
    // SAFETY: this handle stands for the process itself and need not be closed.
    let ours = trust(unsafe { GetCurrentProcess() }).unwrap_or(0x2000);
    match look_into(process_with(window)).and_then(|process| trust(*process)) {
        Ok(theirs) => theirs > ours,
        Err(error) => is_denied(&error),
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WINDOW_STYLE, WS_POPUP, WS_VISIBLE};

    use super::*;
    use crate::apps::tests::desktop;

    #[test]
    fn a_question_counts_for_the_window_behind_it_and_nothing_else_does() {
        // These windows can come to the front, and that would disturb the others.
        let _desktop = desktop();
        let new = |owner: Option<HWND>, kind: WINDOW_EX_STYLE, shown: WINDOW_STYLE| {
            let (class, style) = (w!("STATIC"), WS_POPUP | shown);
            // SAFETY: the class belongs to Windows, and the window lives and ends on this thread.
            unsafe { CreateWindowExW(kind, class, w!("x"), style, 0, 0, 9, 9, owner, None, None, None) }.unwrap()
        };
        let (plain, hidden) = (WINDOW_EX_STYLE(0), WINDOW_STYLE(0));
        let main = new(None, plain, WS_VISIBLE);
        let (question, second) = (new(Some(main), plain, WS_VISIBLE), new(Some(main), WS_EX_APPWINDOW, WS_VISIBLE));
        // Some old programs keep a hidden window that all others belong to.
        let keeper = new(None, plain, hidden);
        let (one, other) = (new(Some(keeper), plain, WS_VISIBLE), new(Some(keeper), plain, WS_VISIBLE));
        assert_eq!([main, question, second, one, other].map(main_window_of), [main, main, second, one, other]);
        assert_eq!(
            [main, question, second, keeper, one].map(|window| is_in_alt_tab(window, None)),
            [true, false, true, false, true]
        );
        for window in [main, keeper] {
            // SAFETY: as above. Whatever belongs to a window ends with it.
            unsafe { DestroyWindow(window) }.unwrap();
        }
        assert!(!exists(second) && !exists(other));
    }

    #[test]
    fn a_program_is_known_even_if_it_may_not_be_opened() {
        let (us, file) = (process::id(), std::env::current_exe().unwrap().to_string_lossy().to_lowercase());
        let opened = look_into(us).unwrap();
        assert_eq!([program_of(us, Some(*opened)), program_of(us, None)].map(|path| path.to_lowercase()), [&*file; 2]);
        assert_eq!(program_of(0, None), "");
    }

    #[test]
    fn a_window_that_is_not_there_does_no_harm() {
        let nothing = handle(0);
        assert!(!exists(nothing) && !is_shown(nothing) && !is_in_alt_tab(nothing, None));
        assert_eq!(describe(nothing), Window::default());
        assert!(all(&[], None).iter().all(|window| window.handle != 0 && window.process != 0));
        // SAFETY: this handle stands for the process itself and need not be closed.
        assert!(trust(unsafe { GetCurrentProcess() }).is_ok_and(|level| level >= 0x1000));
    }
}
