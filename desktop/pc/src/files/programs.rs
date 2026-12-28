//! Which program Windows uses for a kind of file or address, how it is started, and how its window comes to the front although the user
//! has only spoken.

use std::{
    path::Path,
    process, thread,
    time::{Duration, Instant},
};

use beckon_core::act::{
    pc::{Program, Window},
    results::not,
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_ACCESS_DISABLED_BY_POLICY, ERROR_CANCELLED, ERROR_ELEVATION_REQUIRED,
            ERROR_NO_ASSOCIATION, HWND, LPARAM, TRUE, WIN32_ERROR,
        },
        Storage::Packaging::Appx::GetApplicationUserModelId,
        System::{
            SystemInformation::GetSystemDirectoryW,
            Threading::{
                OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            },
        },
        UI::{
            Input::KeyboardAndMouse::{GetLastInputInfo, INPUT, INPUT_MOUSE, LASTINPUTINFO, SendInput},
            Shell::{
                ASSOCF_INIT_IGNOREUNKNOWN, ASSOCF_IS_PROTOCOL, ASSOCF_NOTRUNCATE, ASSOCF_REMAPRUNDLL, ASSOCSTR,
                ASSOCSTR_APPID, ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME, AssocQueryStringW,
                SEE_MASK_FLAG_LOG_USAGE, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW,
            },
            WindowsAndMessaging::{
                ASFW_ANY, AllowSetForegroundWindow, EnumWindows, GetForegroundWindow, GetWindowTextLengthW,
                GetWindowThreadProcessId, IsWindowVisible, SW_SHOWNORMAL,
            },
        },
    },
    core::{BOOL, Error, HSTRING, Owned, PCWSTR, PWSTR, Result, w},
};

use crate::{apps, shell};

/// What Windows knows about the program for a kind of file (`.pdf`) or address (`https`). The registry has the user's choice in a
/// place that newer versions of Windows 11 have changed, so only Windows itself is asked.
pub fn asked(what: ASSOCSTR, kind: &str) -> Option<String> {
    // Without this, "Open with" would answer for kinds that nobody knows.
    let mut how = ASSOCF_NOTRUNCATE | ASSOCF_INIT_IGNOREUNKNOWN;
    if !kind.starts_with('.') {
        how |= ASSOCF_IS_PROTOCOL;
    }
    if what == ASSOCSTR_EXECUTABLE {
        // The old Photo Viewer is a part that another program loads. Then that part is what counts.
        how |= ASSOCF_REMAPRUNDLL;
    }
    let mut text = [0; 1024];
    let mut size = u32::try_from(text.len()).ok()?;
    let room = Some(PWSTR(text.as_mut_ptr()));
    // SAFETY: the texts live until the call returns, and Windows writes no more than there is room for.
    let found = unsafe { AssocQueryStringW(how, what, &HSTRING::from(kind), None, room, &raw mut size) };
    Some(shell::until_zero(&text)).filter(|text| found.is_ok() && !text.is_empty())
}

/// The program for a kind of file or address, if there is one. For a thread of the shell.
pub fn program_for(kind: &str) -> Option<Program> {
    let path = asked(ASSOCSTR_EXECUTABLE, kind).unwrap_or_default();
    let id = asked(ASSOCSTR_APPID, kind).unwrap_or_default();
    // Some programs leave their entry behind when they are removed. An app from the Store may have nothing but its id.
    let is_there = if path.is_empty() { !id.is_empty() } else { Path::new(&path).try_exists().unwrap_or(true) };
    let file = Path::new(&path).file_stem().and_then(|name| name.to_str()).unwrap_or_default();
    // This one only asks the user which program to use.
    if !is_there || file.eq_ignore_ascii_case("OpenWith") {
        return None;
    }
    // "@" stands before a name that has to be looked up in another file.
    let name = asked(ASSOCSTR_FRIENDLYAPPNAME, kind).filter(|name| !name.starts_with('@'));
    Some(Program { name: name.unwrap_or_else(|| file.to_owned()), path, id })
}

pub fn is_same(one: &Program, other: &Program) -> bool {
    is_path(&one.path, &other.path) || is_path(&one.id, &other.id)
}

fn is_path(one: &str, other: &str) -> bool {
    !one.is_empty() && one.eq_ignore_ascii_case(other)
}

/// Starts a program, or opens an address with the one that it belongs to. No error window appears, but a question of Windows still
/// would, and then this waits for the user.
pub fn start(what: &str, words: &str) -> Result<()> {
    let (what, words) = (HSTRING::from(what), HSTRING::from(words));
    // Without this, the program would keep the folder of this app busy, and an update could not replace it.
    let mut folder = [0; 260];
    // SAFETY: Windows writes no more than there is room for, and ends the text with a zero.
    unsafe { GetSystemDirectoryW(Some(&mut folder)) };
    let mut order = SHELLEXECUTEINFOW {
        cbSize: u32::try_from(size_of::<SHELLEXECUTEINFOW>()).unwrap_or_default(),
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI | SEE_MASK_FLAG_LOG_USAGE,
        lpVerb: w!("open"),
        lpFile: PCWSTR(what.as_ptr()),
        lpParameters: PCWSTR(words.as_ptr()),
        lpDirectory: PCWSTR(folder.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    let_the_next_come_forward();
    // SAFETY: the order is complete, and its texts live until the call returns.
    unsafe { ShellExecuteExW(&raw mut order) }
}

/// Why Windows did not open something. `what` stands in the sentence, such as "the page".
pub fn reason(error: &Error, what: &str) -> ActionResult {
    match WIN32_ERROR::from_error(error) {
        Some(ERROR_NO_ASSOCIATION) => not(ResultCode::NotSupported, format!("This PC has no program for {what}.")),
        Some(ERROR_CANCELLED) => {
            not(ResultCode::Cancelled, format!("Windows asked whether to open {what}, and the answer was no."))
        }
        Some(ERROR_ELEVATION_REQUIRED) => {
            not(ResultCode::NeedsAdmin, format!("Windows wants administrator rights to open {what}."))
        }
        Some(ERROR_ACCESS_DENIED | ERROR_ACCESS_DISABLED_BY_POLICY) => {
            not(ResultCode::Failed, format!("Windows does not allow {what} to be opened on this PC."))
        }
        _ => not(ResultCode::Failed, format!("Windows could not open {what}.")),
    }
}

/// Lets whatever comes next bring its window to the front. Whoever has only spoken has touched nothing, so Windows would leave that
/// window behind the others. An input that does nothing makes this app the one that was used last, and then it may pass the right on.
/// That ends with the next key or click of the user, so it has to happen right before a program is started.
pub fn let_the_next_come_forward() {
    let nothing = INPUT { r#type: INPUT_MOUSE, ..Default::default() };
    // SAFETY: the input is complete, and it is a mouse that neither moves nor clicks.
    unsafe {
        SendInput(&[nothing], i32::try_from(size_of::<INPUT>()).unwrap_or_default());
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }
}

/// Looks whether the program that was just started comes to the front, and helps if its window stays behind the others. This may take a
/// few seconds, so nobody waits for it. If the user does something else meanwhile, the window stays where it is.
pub fn see_it_come(program: Program) {
    const A_MOMENT: Duration = Duration::from_millis(100);
    let quiet = last_input();
    thread::spawn(move || {
        let end = Instant::now() + Duration::from_secs(6);
        let mut behind = 0;
        while Instant::now() < end {
            thread::sleep(A_MOMENT);
            // SAFETY: the call takes nothing and returns a handle or nothing.
            let front = unsafe { GetForegroundWindow() };
            if last_input() != quiet || is_of(process_of(front), &program) {
                return;
            }
            // Most programs come by themselves, but not at once.
            let window = window_of(&program);
            behind = if window.is_some() { behind + 1 } else { 0 };
            if let Some(window) = window.filter(|_| behind == 10) {
                let _ = apps::to_front(&window);
                return;
            }
        }
    });
}

/// When the last key, click or movement came. The number itself means nothing.
fn last_input() -> u32 {
    let mut last =
        LASTINPUTINFO { cbSize: u32::try_from(size_of::<LASTINPUTINFO>()).unwrap_or_default(), ..Default::default() };
    // SAFETY: the structure is complete, and Windows writes only into it.
    let _ = unsafe { GetLastInputInfo(&raw mut last) };
    last.dwTime
}

/// The topmost window of a program that has a title.
fn window_of(program: &Program) -> Option<Window> {
    unsafe extern "system" fn add(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else uses it
        // meanwhile.
        unsafe { &mut *(list.0 as *mut Vec<HWND>) }.push(window);
        TRUE
    }
    let mut windows = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut windows as isize)) };
    let is_seen = |window: HWND| {
        // SAFETY: Windows checks the handle itself.
        unsafe { IsWindowVisible(window).as_bool() && GetWindowTextLengthW(window) > 0 }
    };
    windows.into_iter().find_map(|window| {
        let process = process_of(window);
        // Our own windows would have to answer first, and none of them is meant.
        (process != process::id() && is_seen(window) && is_of(process, program)).then(|| Window {
            handle: shell::number(window),
            process,
            ..Window::default()
        })
    })
}

fn process_of(window: HWND) -> u32 {
    let mut process = 0;
    // SAFETY: Windows checks the handle itself, and writes only into `process`.
    unsafe { GetWindowThreadProcessId(window, Some(&raw mut process)) };
    process
}

fn is_of(process: u32, program: &Program) -> bool {
    // SAFETY: the handle is new, and closed once.
    let Ok(process) =
        (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).map(|it| Owned::new(it)) })
    else {
        return false;
    };
    let (mut path, mut id) = ([0; 1024], [0; 1024]);
    let (mut path_size, mut id_size) = (1024, 1024);
    // SAFETY: the handle is open, and Windows writes no more than there is room for.
    let (has_path, has_id) = unsafe {
        let room = PWSTR(path.as_mut_ptr());
        let has_path = QueryFullProcessImageNameW(*process, PROCESS_NAME_WIN32, room, &raw mut path_size).is_ok();
        let room = Some(PWSTR(id.as_mut_ptr()));
        (has_path, GetApplicationUserModelId(*process, &raw mut id_size, room).is_ok())
    };
    (has_path && is_path(&program.path, &shell::until_zero(&path)))
        || (has_id && is_path(&program.id, &shell::until_zero(&id)))
}
