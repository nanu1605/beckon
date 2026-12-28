//! Starting an app, and handing it a file or an address. Windows itself starts the entry of the Start menu.

use std::{
    path::Path,
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::{
    paths::{split, stem_and_ending},
    pc::{App, Window},
    results::{Or, With, not, short},
    windows::is_of,
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{
            E_APPLICATION_NOT_REGISTERED, ERROR_CANCELLED, ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND,
            ERROR_PATH_NOT_FOUND, HANDLE, HWND, POINT, WIN32_ERROR,
        },
        Security::{TOKEN_DUPLICATE, TOKEN_QUERY},
        System::{
            Com::{CLSCTX_LOCAL_SERVER, CoAllowSetForegroundWindow, CoCreateInstance, IDataObject},
            Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock, SetEnvironmentVariableW},
            Threading::{GetCurrentProcess, OpenProcessToken},
        },
        UI::{
            Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
            Shell::{
                AO_NOERRORUI, ASSOC_FILTER_NONE, ApplicationActivationManager, BHID_DataObject,
                IApplicationActivationManager, IAssocHandler, IEnumAssocHandlers, IObjectWithAppUserModelID,
                IShellItem, SEE_MASK_FLAG_LOG_USAGE, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHAssocEnumHandlers,
                SHAssocEnumHandlersForProtocolByApplication, SHCreateItemFromParsingName, SHELLEXECUTEINFOW,
                ShellExecuteExW,
            },
            WindowsAndMessaging::{GetCursorPos, SW_SHOWNORMAL},
        },
    },
    core::{Error, HRESULT, HSTRING, Interface, Owned, PCWSTR, Result, w},
};

use super::{
    front::{bring_to_front, is_in_front, let_others_come_forward},
    list::is_gone,
    open_windows::{all, describe, in_front, is_ours},
    order::{came_at, now},
    rights::wants_admin,
};
use crate::{
    app_rules::{Busy, Doing, Next, is_later, opened, parameter, runs_what_it_gets},
    shell::{handle, number, size, take, with_com, with_shell},
};

/// How long Windows may take until it has taken the order. The first start of a big app can take some seconds, because Windows looks
/// for viruses in it.
const LIMIT: Duration = Duration::from_secs(12);
/// How long the first window of an app may take.
const FIRST_WINDOW: Duration = Duration::from_secs(30);
/// An app that is open already is quick. If nothing new comes for so long, it has only shown again what it had open. A browser shows an
/// address in the window that it has.
const ONLY_THE_OLD_ONE: Duration = Duration::from_secs(5);
const ONLY_A_NEW_PAGE: Duration = Duration::from_secs(1);
/// So many tenths of a second somebody sees to it that a new window stays in front, unless the user does something else.
const STAYS: u32 = 15;

/// Why an app was not started.
enum Problem {
    Gone,
    NeedsAdmin,
    /// Windows has asked whether it may start, and somebody has said no.
    Refused,
    /// It does not open such things.
    CannotOpen,
    /// It runs whatever it is handed.
    Runs,
    Failed(HRESULT),
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        match WIN32_ERROR::from_error(&error) {
            // This comes instead of a question for an administrator.
            Some(ERROR_ELEVATION_REQUIRED) => Self::NeedsAdmin,
            // Windows asks before an old installer gets more rights, and also before a program starts that it does not know.
            Some(ERROR_CANCELLED) => Self::Refused,
            Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => Self::Gone,
            _ if error.code() == E_APPLICATION_NOT_REGISTERED => Self::Gone,
            _ => Self::Failed(error.code()),
        }
    }
}

impl Problem {
    fn result(self, name: &str) -> ActionResult {
        use ResultCode::{Cancelled, Failed, NeedsAdmin, NotFound, NotSupported};
        match self {
            Self::Gone => not(NotFound, format!("{name} is not on this PC any more.")),
            Self::NeedsAdmin => not(
                NeedsAdmin,
                format!("{name} needs administrator rights, so only the user can open it, from the Start menu."),
            ),
            Self::Refused => {
                not(Cancelled, format!("Windows has asked whether {name} may start, and the answer was no."))
            }
            Self::CannotOpen => not(NotSupported, format!("{name} cannot open this. Another app may do it.")),
            Self::Runs => {
                not(NotSupported, format!("{name} runs programs or commands, so nothing was opened with it."))
            }
            Self::Failed(error) => {
                not(Failed, format!("Windows could not open {name}.")).with("error", format!("{:#010x}", error.0))
            }
        }
    }
}

/// Starts an app, alone or with one file or one address of a website. Returns as soon as Windows has taken the order.
pub fn start(app: &App, target: Option<&str>, apps: Vec<App>) -> Or<()> {
    let name = short(&app.name);
    let (app, target) = (app.clone(), target.map(str::to_owned));
    let work = move || {
        let (before, since) = (all(&[], None), now());
        begin(&app, target.as_deref())?;
        let is_page = target.is_some_and(|target| target.contains("://"));
        let patience = if is_page { ONLY_A_NEW_PAGE } else { ONLY_THE_OLD_ONE };
        // Nobody waits for this, because the first window of a big app can take long.
        with_com(Duration::ZERO, move || come_forward(&app, &apps, &before, since, patience));
        Ok(())
    };
    match with_shell(LIMIT, work) {
        Some(started) => started.map_err(|problem: Problem| problem.result(&name)),
        None => {
            let why = format!("Windows is still busy with {name}, so it is not known whether it opens.");
            Err(not(ResultCode::Timeout, why))
        }
    }
}

fn begin(app: &App, target: Option<&str>) -> std::result::Result<(), Problem> {
    if is_gone(app) {
        return Err(Problem::Gone);
    }
    if wants_admin(app) {
        return Err(Problem::NeedsAdmin);
    }
    take_new_variables();
    let_others_come_forward();
    match target {
        Some(target) => hand_over(app, target).map_err(|problem| match problem {
            // The app is there. What Windows has not found is the file, or a way to hand it to this app.
            Problem::Gone => Problem::CannotOpen,
            other => other,
        }),
        None => open(app),
    }
}

/// A program that is started gets a copy of the variables of this app, which can be days old. Whatever was installed since would be
/// missing in a terminal that is opened from here.
fn take_new_variables() {
    let (mut token, mut block) = (HANDLE::default(), std::ptr::null_mut());
    // SAFETY: Windows makes the block for this user and gets it back. It holds one text after the other, each with a zero at its end,
    // and an empty one after the last. The handle is closed by its owner.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &raw mut token).is_err() {
            return;
        }
        let token = Owned::new(token);
        if CreateEnvironmentBlock(&raw mut block, Some(*token), false).is_err() {
            return;
        }
        let mut at = PCWSTR(block.cast_const().cast());
        while !at.is_empty() {
            let line = at.as_wide();
            // Some names begin with "=", such as that of the folder on each drive.
            if let Some(end) = line.iter().skip(1).position(|letter| *letter == u16::from(b'=')).map(|end| end + 1) {
                let (name, value) = (HSTRING::from_wide(&line[..end]), HSTRING::from_wide(&line[end + 1..]));
                let _ = SetEnvironmentVariableW(&name, &value);
            }
            at = PCWSTR(at.0.add(line.len() + 1));
        }
        let _ = DestroyEnvironmentBlock(block);
    }
}

fn entry(app: &App) -> String {
    format!(r"shell:AppsFolder\{}", app.id)
}

fn open(app: &App) -> std::result::Result<(), Problem> {
    // A program from "App Paths" has no entry in the Start menu, and that of a game is an address such as `steam://rungameid/730`.
    if app.id.is_empty() {
        return Ok(run(&app.target, None)?);
    }
    if app.id.contains("://") {
        return Ok(run(&app.id, None)?);
    }
    // For an app that is gone, Windows could open something else instead.
    // SAFETY: the text outlives the call.
    if unsafe { SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(entry(app)), None) }.is_err() {
        return Err(Problem::Gone);
    }
    if app.package.is_empty() { Ok(run(&entry(app), None)?) } else { Ok(activate(&app.id)?) }
}

/// Starts what is at `place`: a program, an entry of the Start menu, or an address. No window with an error appears. A program begins in
/// its own folder, as after a double click. In that of this app, old ones would look for their files in vain, and it could not be removed
/// as long as they run. This has to run in `with_shell`.
pub fn run(place: &str, parameters: Option<String>) -> Result<()> {
    let (file, parameters) = (HSTRING::from(place), HSTRING::from(parameters.unwrap_or_default()));
    let folder = split(place).filter(|_| Path::new(place).is_absolute()).map(|(folder, _)| HSTRING::from(folder));
    let mut order = SHELLEXECUTEINFOW {
        cbSize: size::<SHELLEXECUTEINFOW>(),
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI | SEE_MASK_FLAG_LOG_USAGE,
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: if parameters.is_empty() { PCWSTR::null() } else { PCWSTR(parameters.as_ptr()) },
        lpDirectory: folder.as_ref().map_or(PCWSTR::null(), |folder| PCWSTR(folder.as_ptr())),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    // SAFETY: the structure is complete, and its texts outlive the call.
    unsafe { ShellExecuteExW(&raw mut order) }
}

/// Starts an app that comes as a package. If it wants administrator rights, that is an error here, and no question appears.
fn activate(id: &str) -> Result<()> {
    // SAFETY: the object is alive while it is used, and frees itself. It lives in a process of Windows, which may then come to the
    // front, and so may the app that it starts.
    unsafe {
        let manager: IApplicationActivationManager =
            CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        let _ = CoAllowSetForegroundWindow(&manager, None);
        manager.ActivateApplication(&HSTRING::from(id), None, AO_NOERRORUI).map(|_| ())
    }
}

/// The entry of "Open with" that is this app, for a kind of file or for the addresses of websites. The list holds classic apps, apps of
/// the Store, and those in between, such as Notepad.
fn handler_for(app: &App, target: &str) -> Result<Option<IAssocHandler>> {
    // SAFETY: all objects are alive while they are used, and free themselves. `Next` writes no more than there is room for.
    unsafe {
        let all: IEnumAssocHandlers = if target.contains("://") {
            SHAssocEnumHandlersForProtocolByApplication(w!("https"))?
        } else {
            let ending = split(target).map_or("", |(_, name)| stem_and_ending(name, false).1);
            SHAssocEnumHandlers(&HSTRING::from(ending), ASSOC_FILTER_NONE)?
        };
        loop {
            // It says "yes" at the end too, and brings nothing.
            let mut one = [None];
            all.Next(&mut one, None)?;
            let [Some(handler)] = one else { return Ok(None) };
            let handler: IAssocHandler = handler;
            // Each of these texts is made for the caller, so all of them are taken over, whichever fits first.
            let program = handler.GetName().map(take).unwrap_or_default();
            let named = handler.cast::<IObjectWithAppUserModelID>().and_then(|named| named.GetAppID());
            let (id, shown) = (named.map(take).unwrap_or_default(), handler.GetUIName().map(take).unwrap_or_default());
            let is_same = |ours: &str, theirs: &str| !ours.is_empty() && ours.eq_ignore_ascii_case(theirs);
            let is_it = is_same(&app.target, &program) || is_same(&app.id, &id) || is_same(&app.name, &shown);
            if is_it {
                return Ok(Some(handler));
            }
        }
    }
}

fn hand_over(app: &App, target: &str) -> std::result::Result<(), Problem> {
    // A shell or a script language runs whatever it is handed, also a text that is harmless by itself. The user is only asked about
    // files that run anyway, so this must not happen here.
    if runs_what_it_gets(app) {
        return Err(Problem::Runs);
    }
    let parameters = parameter(target).ok_or(Problem::CannotOpen)?;
    let is_program = app.package.is_empty() && Path::new(&app.target).is_file();
    // An entry with arguments of its own starts something special, so it gets nothing more.
    let is_classic = is_program && app.arguments.is_empty();
    let is_address = target.contains("://");
    match handler_for(app, target).ok().flatten() {
        // A browser takes an address on its command line, also one that comes as a package. Its arguments in the Start menu only say where
        // the click came from.
        Some(_) if is_address => {
            let place = if is_program { app.target.clone() } else { entry(app) };
            Ok(run(&place, Some(parameters))?)
        }
        // As if the user had chosen the app in "Open with".
        Some(handler) => {
            // SAFETY: all objects are alive while they are used, and the text outlives the call.
            unsafe {
                let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(target), None)?;
                Ok(handler.Invoke(&item.BindToHandler::<_, IDataObject>(None, &BHID_DataObject)?)?)
            }
        }
        // Most classic apps take any file or folder, although they are not in the list for it.
        None if is_classic && !is_address => Ok(run(&app.target, Some(parameters))?),
        None => Err(Problem::CannotOpen),
    }
}

/// When the last key, click or movement came. The number itself means nothing.
pub fn last_input() -> u32 {
    let mut last = LASTINPUTINFO { cbSize: size::<LASTINPUTINFO>(), dwTime: 0 };
    // SAFETY: the structure is complete, and Windows writes only into it.
    let _ = unsafe { GetLastInputInfo(&raw mut last) };
    last.dwTime
}

/// What the user does now, while an app starts.
fn doing(app: &App, apps: &[App], before: &[Window]) -> Doing {
    let (mut pointer, front) = (POINT::default(), in_front());
    // SAFETY: Windows writes only into `pointer`.
    let _ = unsafe { GetCursorPos(&raw mut pointer) };
    let was_there = before.iter().any(|window| window.handle == number(front));
    let is_its = || is_of(&describe(front), app, apps);
    let says_something = !front.is_invalid() && !is_ours(front, &[]) && (was_there || !is_its());
    Doing { input: last_input(), pointer: (pointer.x, pointer.y), front: says_something.then(|| number(front)) }
}

/// Waits for the window of an app that has just been started, and brings it to the front if Windows leaves it behind. `since` is when it
/// was started.
fn come_forward(app: &App, apps: &[App], before: &[Window], since: u32, patience: Duration) {
    let (begin, mut busy) = (Instant::now(), Busy::new(doing(app, apps, before)));
    // The picture that a big app shows while it loads can be the first of its windows, and then another one is in front.
    let is_new_one =
        |front: HWND| before.iter().all(|old| old.handle != number(front)) && is_of(&describe(front), app, apps);
    while begin.elapsed() < FIRST_WINDOW {
        // Looking costs a little each time, and whoever has waited for long does not mind a moment more.
        thread::sleep((begin.elapsed() / 10).clamp(Duration::from_millis(100), Duration::from_secs(1)));
        busy.look(doing(app, apps, before));
        let open = all(&[], None);
        let Some(window) = opened(app, apps, before, &open, begin.elapsed() > patience) else { continue };
        let window = handle(window.handle);
        for looks in 0..STAYS {
            let front = in_front();
            // While one window hands over to the next, there is none for a moment, and nobody should come in between.
            let is_there = front.is_invalid() || is_in_front(window) || is_new_one(front);
            let came = came_at(number(window)).filter(|came| is_later(*came, since));
            match busy.next(doing(app, apps, before), is_there, came, looks) {
                Next::Leave => return,
                // If Windows keeps it behind, once is enough.
                Next::Bring if !bring_to_front(window) => return,
                Next::Bring | Next::Wait => thread::sleep(Duration::from_millis(100)),
            }
        }
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_gets_the_variables_of_today() {
        let name = "NUMBER_OF_PROCESSORS";
        // SAFETY: both texts live until the call returns.
        unsafe { SetEnvironmentVariableW(&HSTRING::from(name), w!("old")) }.unwrap();
        take_new_variables();
        assert!(std::env::var(name).unwrap().parse::<u32>().is_ok());
    }
}
