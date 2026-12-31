//! Who gets the text: the window in front, whether Windows lets us type into it, and what kind of program it is.

use std::{mem::size_of, time::Duration};

use beckon_core::act::{
    pc::Window,
    results::{Or, not},
};
use beckon_protocol::protocol::{
    ActionResult,
    ResultCode::{Failed, NeedsAdmin, NotSupported},
};
use windows::{
    Win32::{
        Foundation::{HANDLE, HWND, LPARAM},
        Security::{
            GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
            TokenIntegrityLevel,
        },
        System::Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
        UI::WindowsAndMessaging::{
            EnumChildWindows, GA_ROOTOWNER, GUI_INMENUMODE, GUI_POPUPMENUMODE, GUI_SYSTEMMENUMODE, GUITHREADINFO,
            GetAncestor, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsChild,
            IsHungAppWindow, IsWindowVisible,
        },
    },
    core::{BOOL, Owned, PWSTR, Result},
};

use crate::{
    apps,
    letters::{Program, does_not_answer, is_web, program, takes_whole_texts},
    shell::{handle, is_denied, own_desktop_is_in_front, until_zero, wait},
};

/// How long the quick bar may take to give the focus back.
const GIVEN_BACK: Duration = Duration::from_millis(500);
/// How long the field in a window may take to get the keyboard after the window has come to the front.
const SETTLES: Duration = Duration::from_secs(1);

pub struct Target {
    pub window: HWND,
    /// The part of the window with the keyboard, if Windows knows it. A browser has only one for the whole page.
    pub focus: HWND,
    pub program: Program,
    /// Whether only a clear answer about the field counts. A web page can give it, once it is ready for the question. And where
    /// Windows itself knows of nothing that has the keyboard, it would take the letters all the same, and nobody would get them.
    pub has_to_know: bool,
    /// The page of the Notepad of Windows 11, which gets a text as a whole. Here if it has the keyboard.
    pub page: Option<HWND>,
}

fn administrator() -> ActionResult {
    not(NeedsAdmin, "This app runs with administrator rights, so Windows lets nobody type into it for the user.")
}

/// Waits until the window that is meant is in front, and finds out who would get the text now.
pub fn find(wanted: &Window) -> Or<Target> {
    if !own_desktop_is_in_front() {
        let why = "The PC is locked, or Windows is asking for a password or for permission. No app may type there.";
        return Err(not(NeedsAdmin, why));
    }
    let meant = handle(wanted.handle);
    // Before the rights: in the place of an app that hangs, Windows puts a window of its own, which belongs to the system.
    if hangs(meant) {
        return Err(does_not_answer());
    }
    if is_out_of_reach(wanted.process) {
        return Err(administrator());
    }
    let came = wait(GIVEN_BACK, || in_front(meant).is_some()) || apps::to_front(wanted).is_ok();
    wait(SETTLES, || !info().hwndFocus.is_invalid());
    let Some(window) = in_front(meant).filter(|_| came) else {
        let why = "The window did not come to the front, so nothing was typed. The user has to click into it first.";
        return Err(not(Failed, why));
    };
    let info = info();
    let focus = info.hwndFocus;
    // The frame of an app from the Store belongs to another program than the app itself.
    let (outer, inner) = (process_of(window), process_of(focus));
    if [outer, inner].into_iter().any(|process| process != wanted.process && is_out_of_reach(process)) {
        return Err(administrator());
    }
    if has_a_menu(&info) {
        let why = "A menu is open in this window, and every letter would choose something in it. The user has to close it first.";
        return Err(not(Failed, why));
    }
    if hangs(window) {
        return Err(does_not_answer());
    }
    let class = class_of(window);
    let program = program(&class, &file_of(inner), &wanted.title);
    if program == Program::Remote {
        let why = "This window shows another computer, and letters from an app do not get through to it.";
        return Err(not(NotSupported, why));
    }
    let has_to_know = is_web(&class) || is_web(&class_of(focus)) || focus.is_invalid();
    let page = takes_whole_texts(&class_of(focus)).then_some(focus);
    Ok(Target { window, focus, program, has_to_know, page })
}

impl Target {
    /// The page that the window shows, although something else in it has the keyboard, such as its tabs.
    pub fn page_inside(&self) -> Option<HWND> {
        unsafe extern "system" fn look(window: HWND, pages: LPARAM) -> BOOL {
            // SAFETY: the address is that of the list below, which nobody else uses until the search is over. Windows checks the handle.
            unsafe {
                if takes_whole_texts(&class_of(window)) && IsWindowVisible(window).as_bool() {
                    (*(pages.0 as *mut Vec<HWND>)).push(window);
                }
            }
            true.into()
        }
        let mut pages: Vec<HWND> = Vec::new();
        // SAFETY: the list lives until the call returns. Windows checks the handle itself.
        let _ = unsafe { EnumChildWindows(Some(self.window), Some(look), LPARAM(&raw mut pages as isize)) };
        // With several of them, it is not clear which one the user sees.
        <[HWND; 1]>::try_from(pages).ok().map(|[page]| page)
    }

    /// Whether the letters still go where they began to go. The user can click elsewhere or open a menu in the middle of a text.
    /// A field may open another one inside itself with the first letter. Excel opens one beside itself, so there only the window
    /// counts.
    pub fn is_still_there(&self) -> bool {
        let info = info();
        let now = info.hwndFocus;
        // SAFETY: the calls take nothing or handles that Windows checks, and return a value.
        let (window, inside) = unsafe { (GetForegroundWindow(), IsChild(self.focus, now).as_bool()) };
        let beside = !now.is_invalid() && self.program == Program::Spreadsheet;
        window == self.window && !has_a_menu(&info) && (now == self.focus || inside || beside)
    }
}

/// The window that the user is in, if it is the one that is meant or a question that it has open.
fn in_front(meant: HWND) -> Option<HWND> {
    // SAFETY: Windows checks the handles itself.
    unsafe {
        let front = GetForegroundWindow();
        let is_meant = !front.is_invalid() && GetAncestor(front, GA_ROOTOWNER) == GetAncestor(meant, GA_ROOTOWNER);
        is_meant.then_some(front)
    }
}

/// Whether an app has not answered Windows for some seconds.
fn hangs(window: HWND) -> bool {
    // SAFETY: Windows checks the handle itself.
    unsafe { IsHungAppWindow(window) }.as_bool()
}

/// Whether a menu is open. It gets the keys without having the keyboard.
fn has_a_menu(info: &GUITHREADINFO) -> bool {
    info.flags.0 & (GUI_INMENUMODE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE).0 != 0
}

/// What has the keyboard now. This does not wait for the other program.
fn info() -> GUITHREADINFO {
    let mut info =
        GUITHREADINFO { cbSize: u32::try_from(size_of::<GUITHREADINFO>()).unwrap_or_default(), ..Default::default() };
    // SAFETY: Windows writes only into `info`, which says how large it is. If it cannot, `info` stays empty.
    let _ = unsafe { GetGUIThreadInfo(0, &raw mut info) };
    info
}

pub fn class_of(window: HWND) -> String {
    let mut name = [0; 256];
    // SAFETY: Windows checks the handle itself, and writes no more than fits.
    let length = unsafe { GetClassNameW(window, &mut name) };
    String::from_utf16_lossy(&name[..usize::try_from(length).unwrap_or_default()])
}

fn process_of(window: HWND) -> u32 {
    let mut process = 0;
    // SAFETY: Windows checks the handle itself, and writes only into `process`.
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut process)) };
    process
}

/// The file name of a program, such as `winword.exe`. Nothing if Windows does not say.
fn file_of(process: u32) -> String {
    let mut path = [0; 1024];
    let mut length = u32::try_from(path.len()).unwrap_or_default();
    // SAFETY: the handle is closed by its owner, and Windows writes no more than `length` letters.
    let _ = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).and_then(|handle| {
            let handle = Owned::new(handle);
            QueryFullProcessImageNameW(*handle, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &raw mut length)
        })
    };
    until_zero(&path).rsplit('\\').next().unwrap_or_default().to_owned()
}

/// Whether Windows keeps our letters from a program. `SendInput` itself would not say so. On an account without administrator
/// rights, a program that has them belongs to somebody else, and then Windows does not even let us ask.
fn is_out_of_reach(process: u32) -> bool {
    match (level(Some(process)), level(None)) {
        (Ok(theirs), Ok(ours)) => theirs > ours,
        (Err(error), _) => is_denied(&error),
        _ => false,
    }
}

/// How trusted a program is, or this app: 0x2000 for a normal one, 0x3000 with administrator rights.
fn level(process: Option<u32>) -> Result<u32> {
    // Room for the longest answer, and it has to begin where a pointer can begin.
    let mut answer = [0_u64; 16];
    let mut token = HANDLE::default();
    let size = u32::try_from(size_of_val(&answer)).unwrap_or_default();
    // SAFETY: every handle that is opened here is closed by its owner. Windows writes no more into `answer` than fits, and what it
    // returns points into `answer`, which lives until the end of the function.
    unsafe {
        let other = match process {
            Some(id) => Some(Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id)?)),
            None => None,
        };
        let program = other.as_ref().map_or_else(|| GetCurrentProcess(), |other| **other);
        OpenProcessToken(program, TOKEN_QUERY, &raw mut token)?;
        let token = Owned::new(token);
        GetTokenInformation(*token, TokenIntegrityLevel, Some(answer.as_mut_ptr().cast()), size, &mut 0)?;
        let sid = (*answer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let last = u32::from(*GetSidSubAuthorityCount(sid)).saturating_sub(1);
        Ok(*GetSidSubAuthority(sid, last))
    }
}
