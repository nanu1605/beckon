//! Apps and their windows (actions 1 to 4).
//!
//! | File | What it does |
//! |---|---|
//! | `list` | The list of apps, their names, and how to hear of changes |
//! | `start`, `rights` | Starting an app, and knowing before that it would ask for an administrator |
//! | `open_windows` | The windows that Alt + Tab shows, whose they are, and which are out of reach |
//! | `order` | Which window was used last, and the next one |
//! | `front` | Bringing a window to the front although nobody has touched anything |
//! | `close` | Closing, and noticing that the app asks something |
//! | `place` | Minimise, maximise, restore, show the desktop |
//!
//! Everything here has a thread of its own and a limit. The rules that need no Windows stand in `app_rules`.

mod close;
mod front;
mod list;
pub(crate) mod open_windows;
mod order;
mod place;
mod rights;
mod start;
#[cfg(test)]
pub(crate) mod tests;

use std::{path::Path, sync::Arc, time::Duration};

use beckon_core::act::{
    pc::{App, Closed, Size, Window},
    results::{Or, not},
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::Win32::Foundation::HWND;

pub(crate) use self::{
    front::{key, let_others_come_forward, send},
    start::{last_input, run},
};
use crate::{
    app_rules::is_part_of_windows,
    shell::{handle, number, with_com, with_shell},
};

/// How long each of these may take. Most of them are done in a few hundredths of a second.
const LOOKING: Duration = Duration::from_secs(4);
const MOVING: Duration = Duration::from_secs(6);

/// The list of apps, which is kept up to date, and the order in which the windows were used.
pub struct Apps {
    list: Arc<list::List>,
    last_step: Arc<order::LastStep>,
}

impl Apps {
    pub fn new(folder: &Path) -> Self {
        order::listen();
        Self { list: list::List::follow(folder), last_step: Arc::default() }
    }

    pub fn all(&self) -> Vec<App> {
        self.list.all()
    }

    pub fn windows(&self, own: &[isize]) -> Vec<Window> {
        let look = |everywhere| {
            let own = own.to_vec();
            with_com(LOOKING, move || order::windows(&own, everywhere))
        };
        // Only Explorer knows about the other desktops. If it hangs, those here are still open, and somebody may want to close them.
        look(true).or_else(|| look(false)).unwrap_or_default()
    }

    pub fn start(&self, app: &App, target: Option<&str>) -> Or<()> {
        start::start(app, target, self.all())
    }

    pub fn step(&self, back: bool, own: &[isize]) -> Or<Option<Window>> {
        let (own, last) = (own.to_vec(), Arc::clone(&self.last_step));
        with_com(MOVING, move || order::step(back, &own, &last)).unwrap_or_else(|| Err(silent()))
    }
}

pub fn in_use(before: Option<isize>, own: &[isize]) -> Option<Window> {
    let own = own.to_vec();
    with_com(LOOKING, move || open_windows::in_use(before, &own)).flatten()
}

pub fn kind_of_front(own: &[isize]) -> &'static str {
    open_windows::kind_of_front(own)
}

/// A click has given one of the small windows of this app the keyboard. The one that the user has worked in before gets it back. Returns
/// whether that has worked, or nothing if something else is in front by now, such as what the click has opened, or if there is no other one.
pub fn give_back(clicked: isize, small: &[isize]) -> Option<bool> {
    let small = small.to_vec();
    let give = move || {
        let before = order::last_but(&small)?;
        (number(open_windows::in_front()) == clicked).then(|| front::bring_to_front(before))
    };
    with_com(MOVING, give).flatten()
}

pub fn to_front(window: &Window) -> Or<()> {
    with_window(window, |window| if front::bring_to_front(window) { Ok(()) } else { Err(not_in_front(window)) })
}

pub fn close(window: &Window, own: &[isize]) -> Or<Closed> {
    let own = own.to_vec();
    with_window(window, move |window| {
        // It has gone out of sight by itself meanwhile, as some do beside the clock.
        if open_windows::is_shown(window) { close::close(window, &own) } else { Ok(Closed::Hidden) }
    })
}

pub fn resize(window: &Window, to: Size) -> Or<()> {
    with_window(window, move |window| place::resize(window, to))
}

pub fn show_desktop(on: bool) -> Or<()> {
    with_shell(MOVING, move || place::show_desktop(on)).unwrap_or_else(|| Err(silent()))
}

/// Does something with the window of an app, and never with a part of Windows. A question that an app asks counts for the window behind
/// it.
fn with_window<T: Send + 'static>(window: &Window, work: impl FnOnce(HWND) -> Or<T> + Send + 'static) -> Or<T> {
    let window = window.handle;
    let work = move || {
        let window = open_windows::main_window_of(handle(window));
        if !open_windows::exists(window) {
            return Err(not(ResultCode::NotFound, "That window is not open any more."));
        }
        // Windows puts a picture in the place of a window whose program has not answered for some seconds. The window itself is hidden then,
        // and must not count as closed.
        let is_away = !open_windows::is_shown(window) && open_windows::hangs(window);
        if open_windows::is_picture(window) || is_away {
            return Err(does_not_answer());
        }
        if is_part_of_windows(&open_windows::class(window), &open_windows::describe(window).program) {
            return Err(not(ResultCode::NotSupported, "That is a part of Windows, so it stays as it is."));
        }
        work(window)
    };
    with_com(MOVING, work).unwrap_or_else(|| Err(silent()))
}

fn does_not_answer() -> ActionResult {
    let why = "That program does not answer at the moment. The user can wait, or end it in the Task Manager.";
    not(ResultCode::Timeout, why)
}

fn silent() -> ActionResult {
    not(ResultCode::Timeout, "Windows has not answered in time, so it is not known what became of the window.")
}

/// Windows has kept a window behind the others, or its program does not let anybody touch it.
fn not_in_front(window: HWND) -> ActionResult {
    if open_windows::hangs(window) {
        return does_not_answer();
    }
    if open_windows::is_out_of_reach(window) {
        let why =
            "That window belongs to a program with administrator rights, so only the user can bring it to the front.";
        return not(ResultCode::NeedsAdmin, why);
    }
    let why =
        "Windows has kept the window behind the others. Its button in the taskbar flashes, and a click there shows it.";
    not(ResultCode::Failed, why)
}
