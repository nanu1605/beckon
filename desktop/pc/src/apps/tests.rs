//! Tries all this on a real Windows, with the windows of another program. That program is this test itself, started once more, and its
//! window behaves as it is told. The tests take over the whole desktop, so they only run on a machine for tests, one after the other.
//! They write down what they see, because no two Windows are the same.

use std::{
    env, fmt, fs,
    path::Path,
    process::{self, Child, Command, Stdio},
    sync::{
        Mutex, MutexGuard, OnceLock, PoisonError,
        atomic::{AtomicI32, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::{
    names::{Meant, Query, pick},
    paths::split,
    pc::{App, Closed, Size, Window},
    results::Or,
    windows::is_of,
};
use beckon_protocol::protocol::ResultCode;
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        System::{Environment::SetEnvironmentVariableW, LibraryLoader::GetModuleHandleW},
        UI::{
            Input::KeyboardAndMouse::{
                INPUT, INPUT_0, INPUT_MOUSE, IsWindowEnabled, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN,
                MOUSEEVENTF_LEFTUP, MOUSEINPUT, VIRTUAL_KEY, VK_CONTROL, VK_D, VK_F4, VK_LWIN,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW, GetMessageW,
                GetWindowRect, HWND_NOTOPMOST, HWND_TOPMOST, IDNO, IsZoomed, MB_YESNOCANCEL, MSG, MessageBoxW,
                PostMessageW, PostQuitMessage, RegisterClassW, SW_HIDE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
                SetCursorPos, SetTimer, SetWindowPos, ShowWindow, TranslateMessage, WINDOW_EX_STYLE, WM_APP, WM_CLOSE,
                WM_DESTROY, WM_TIMER, WNDCLASSW, WS_MAXIMIZEBOX, WS_OVERLAPPEDWINDOW, WS_POPUP, WS_THICKFRAME,
                WS_VISIBLE,
            },
        },
    },
    core::{HSTRING, PCWSTR, w},
};

use super::{
    Apps,
    front::{key, send},
    open_windows::{
        all, describe, desktops, everything, hangs, in_front, is_minimised, is_out_of_reach, is_picture, is_shown,
        main_window_of,
    },
    order,
    start::run,
};
use crate::shell::{handle, keep_com, number, wait, with_shell};

const SOON: Duration = Duration::from_secs(10);

/// Waits until no other test uses the desktop.
pub fn desktop() -> MutexGuard<'static, ()> {
    static DESKTOP: Mutex<()> = Mutex::new(());
    DESKTOP.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The same for a test that clicks, presses keys and opens apps. On the PC of somebody who works there, nothing of this is tried.
pub fn alone() -> Option<MutexGuard<'static, ()>> {
    if env::var_os("CI").is_none() {
        println!("Not tried here, because it would take over the desktop.");
        return None;
    }
    keep_com();
    Some(desktop())
}

/// Does something, and writes down what came of it and how long it took.
pub fn tried<T: fmt::Debug>(what: &str, work: impl FnOnce() -> Or<T>) -> Or<T> {
    let begin = Instant::now();
    let result = work();
    let told = match &result {
        Ok(good) => format!("{good:?}"),
        Err(result) => serde_json::to_string(result).unwrap(),
    };
    println!("{what}: {told} after {} ms", begin.elapsed().as_millis());
    result
}

/// Presses some keys together, as a person does.
pub fn press(keys: &[VIRTUAL_KEY]) {
    let down = keys.iter().map(|which| key(*which, KEYBD_EVENT_FLAGS(0)));
    let up = keys.iter().rev().map(|which| key(*which, KEYEVENTF_KEYUP));
    send(&down.chain(up).collect::<Vec<_>>());
}

// The other program.

/// What its window does when it is asked to close.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manner {
    Goes,
    /// Out of sight at once, and really gone a moment later, as big programs do.
    GoesSlowly,
    /// It shows another window for a moment, such as "Saving…".
    Saves,
    Asks,
    Hides,
    Stays,
    /// It goes too, but nobody can change its size.
    HasOneSize,
}

impl Manner {
    const ALL: [Self; 7] =
        [Self::Goes, Self::GoesSlowly, Self::Saves, Self::Asks, Self::Hides, Self::Stays, Self::HasOneSize];
}

static MANNER: OnceLock<Manner> = OnceLock::new();
/// The variable that tells the other program what to do: its manner, its title, and its place.
const WISH: &str = "TRIAL_WINDOW";
/// As a title, this stands for the folder in which the program has begun.
const ITS_FOLDER: &str = "its folder";
const ITSELF: [&str; 3] = ["--exact", "apps::tests::another_program", "--ignored"];
/// To its window: click on yourself, and answer nobody for a while.
const CLICK: u32 = WM_APP;
const HANG: u32 = WM_APP + 1;

fn click_on(window: HWND) {
    let mut place = RECT::default();
    // SAFETY: Windows checks the handle itself and writes only into `place`.
    unsafe {
        let _ = GetWindowRect(window, &raw mut place);
        let _ = SetCursorPos(i32::midpoint(place.left, place.right), i32::midpoint(place.top, place.bottom));
    }
    let button = |how| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: how, ..Default::default() } },
    };
    send(&[button(MOUSEEVENTF_LEFTDOWN), button(MOUSEEVENTF_LEFTUP)]);
}

fn asked_to_close(window: HWND) {
    let manner = MANNER.get().copied().unwrap_or(Manner::Goes);
    let (plain, small) = (WINDOW_EX_STYLE(0), WS_POPUP | WS_VISIBLE);
    // SAFETY: the window belongs to this thread, and so does what it makes. All texts are constants.
    unsafe {
        match manner {
            Manner::Hides | Manner::GoesSlowly => {
                let _ = ShowWindow(window, SW_HIDE);
            }
            Manner::Saves => {
                let (class, title) = (w!("STATIC"), w!("Saving…"));
                let _ = CreateWindowExW(plain, class, title, small, 300, 300, 200, 60, Some(window), None, None, None);
            }
            Manner::Asks if MessageBoxW(Some(window), w!("Save it?"), w!("Question"), MB_YESNOCANCEL) != IDNO => return,
            _ => {}
        }
        if matches!(manner, Manner::Hides | Manner::Stays) {
            return;
        }
        thread::sleep(Duration::from_millis(match manner {
            Manner::GoesSlowly => 700,
            Manner::Saves => 200,
            _ => 0,
        }));
        let _ = DestroyWindow(window);
    }
}

unsafe extern "system" fn behave(window: HWND, message: u32, word: WPARAM, long: LPARAM) -> LRESULT {
    match message {
        CLICK => {
            // It comes above all others for a moment, so that the click meets no other window.
            for place in [HWND_TOPMOST, HWND_NOTOPMOST] {
                let as_it_is = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                // SAFETY: the window belongs to this thread.
                let _ = unsafe { SetWindowPos(window, Some(place), 0, 0, 0, 0, as_it_is) };
            }
            click_on(window);
        }
        HANG => thread::sleep(Duration::from_secs(60)),
        WM_CLOSE => asked_to_close(window),
        // SAFETY: the call takes a number.
        WM_DESTROY | WM_TIMER => unsafe { PostQuitMessage(0) },
        // SAFETY: Windows gets back what it has handed over.
        _ => return unsafe { DefWindowProcW(window, message, word, long) },
    }
    LRESULT(0)
}

/// The other program. It ends with its window, or after a minute and a half.
#[test]
#[ignore = "the others start it"]
fn another_program() {
    let Ok(wish) = env::var(WISH) else { return };
    let [manner, title, place] = wish.split('|').collect::<Vec<_>>()[..] else { panic!("no such wish") };
    let manner = Manner::ALL.into_iter().find(|one| format!("{one:?}") == manner).unwrap();
    let title = if title == ITS_FOLDER { env::current_dir().unwrap().display().to_string() } else { title.to_owned() };
    MANNER.set(manner).unwrap();
    let mut style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
    if manner == Manner::HasOneSize {
        style &= !(WS_MAXIMIZEBOX | WS_THICKFRAME);
    }
    // They lie beside each other, so that a click meets the right one.
    let place: i32 = place.parse().unwrap();
    let (left, top) = (10 + place % 3 * 330, 10 + place / 3 % 2 * 260);
    // SAFETY: the function above has the form that Windows wants. The window lives and ends on this thread, and Windows writes only into
    // `message`.
    unsafe {
        let program = GetModuleHandleW(None).unwrap().into();
        let class = WNDCLASSW {
            lpfnWndProc: Some(behave),
            hInstance: program,
            lpszClassName: w!("Trial"),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&raw const class), 0);
        let (plain, title) = (WINDOW_EX_STYLE(0), HSTRING::from(title));
        let window =
            CreateWindowExW(plain, w!("Trial"), &title, style, left, top, 320, 240, None, None, Some(program), None)
                .unwrap();
        SetTimer(Some(window), 1, 90_000, None);
        let mut message = MSG::default();
        while GetMessageW(&raw mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&raw const message);
            DispatchMessageW(&raw const message);
        }
    }
    process::exit(0);
}

fn called(title: &str) -> Option<Window> {
    all(&[], None).into_iter().find(|window| window.title == title)
}

/// The other program, for as long as it is needed.
pub struct Other {
    program: Child,
    pub window: Window,
}

impl Other {
    pub fn new(manner: Manner) -> Self {
        static COUNT: AtomicI32 = AtomicI32::new(0);
        let place = COUNT.fetch_add(1, SeqCst);
        let title = format!("Trial {place} of {}", process::id());
        let program = Command::new(env::current_exe().unwrap())
            .args(ITSELF)
            .env(WISH, format!("{manner:?}|{title}|{place}"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        assert!(wait(SOON, || called(&title).is_some()), "the other program shows no window");
        Self { program, window: called(&title).unwrap() }
    }

    pub fn handle(&self) -> HWND {
        handle(self.window.handle)
    }

    fn tell(&self, what: u32) {
        // SAFETY: Windows checks the handle itself, and the message carries nothing.
        unsafe { PostMessageW(Some(self.handle()), what, WPARAM(0), LPARAM(0)) }.unwrap();
    }

    /// As if the user had clicked on its window. The click comes from the other program, so this one here has done nothing for it.
    pub fn is_clicked(&self) -> bool {
        // Now and then, Windows lets nobody be in front for a moment. A person clicks again then.
        (0..2).any(|_| {
            self.tell(CLICK);
            let is_in_front = wait(Duration::from_secs(2), || in_front() == self.handle());
            if !is_in_front {
                println!("A click has not helped. In front is {:?}", describe(in_front()));
            }
            is_in_front
        })
    }
}

impl Drop for Other {
    fn drop(&mut self) {
        let _ = self.program.kill();
        let _ = self.program.wait();
    }
}

// What our code makes of it.

#[test]
fn a_window_closes_in_its_own_way_and_the_truth_is_told() {
    let Some(_alone) = alone() else { return };
    for (manner, expected) in [
        (Manner::Goes, Closed::Gone),
        (Manner::GoesSlowly, Closed::Gone),
        (Manner::Saves, Closed::Gone),
        (Manner::Asks, Closed::Asks),
        (Manner::Hides, Closed::Hidden),
        (Manner::Stays, Closed::Still),
    ] {
        let other = Other::new(manner);
        let close = || super::close(&other.window, &[]);
        assert_eq!(tried(&format!("one that {manner:?}"), close).ok(), Some(expected), "{manner:?}");
        if manner == Manner::Asks {
            let question = in_front();
            assert!(question != other.handle() && main_window_of(question) == other.handle(), "it is in front");
            // A second message could answer the question.
            assert_eq!(tried("asked again", close).ok(), Some(Closed::Asks));
            assert_eq!(in_front(), question);
            // SAFETY: Windows checks the handle itself.
            assert!(!unsafe { IsWindowEnabled(other.handle()) }.as_bool());
        }
    }
}

#[test]
fn a_program_that_hangs_is_called_so() {
    let Some(_alone) = alone() else { return };
    let other = Other::new(Manner::Goes);
    assert!(other.is_clicked());
    other.tell(HANG);
    assert!(wait(SOON, || hangs(other.handle())));
    // After a click that nobody answers, Windows hides the window and shows a picture of it.
    click_on(other.handle());
    let has_picture = wait(SOON, || everything().into_iter().any(|window| is_picture(handle(window))));
    println!("There is a picture of it: {has_picture}, and the window itself is shown: {}", is_shown(other.handle()));
    let its = |window: &Window| window.title.starts_with(&other.window.title);
    let seen: Vec<Window> = all(&[], None).into_iter().filter(its).collect();
    println!("It is seen as {seen:?}");
    // Whatever is seen of it, it is still the window of its app.
    assert!(!seen.is_empty() && seen.iter().all(|window| window.process == other.window.process));
    let does_not_answer = |result: Or<()>| result.is_err_and(|result| result.code == ResultCode::Timeout);
    for window in [&seen[0], &other.window] {
        // Windows may put it in front all the same.
        let _ = tried("to the front", || super::to_front(window));
        assert!(does_not_answer(tried("larger", || super::resize(window, Size::Maximised))));
        assert!(does_not_answer(tried("closed", || super::close(window, &[]).map(|_| ()))));
    }
}

#[test]
fn a_window_gets_large_small_and_normal_again() {
    let Some(_alone) = alone() else { return };
    let other = Other::new(Manner::Goes);
    // SAFETY: Windows checks the handle itself.
    let fills_the_screen = || unsafe { IsZoomed(other.handle()) }.as_bool();
    for (to, is_down, is_large) in [
        (Size::Maximised, false, true),
        (Size::Minimised, true, false),
        // It filled the screen before it was put away.
        (Size::Normal, false, true),
        (Size::Normal, false, false),
    ] {
        assert!(tried(&format!("{to:?}"), || super::resize(&other.window, to)).is_ok());
        assert_eq!((is_minimised(other.handle()), fills_the_screen()), (is_down, is_large), "{to:?}");
    }
    let fixed = Other::new(Manner::HasOneSize);
    let refused = tried("one with a fixed size", || super::resize(&fixed.window, Size::Maximised));
    assert!(refused.is_err_and(|result| result.code == ResultCode::NotSupported));
    assert!(tried("the same, put away", || super::resize(&fixed.window, Size::Minimised)).is_ok());
}

#[test]
fn next_leads_to_the_window_before_and_then_further() {
    let Some(_alone) = alone() else { return };
    order::listen();
    // Twice a minute, a program of GitHub's own machine opens a window there and is in front. Then "next" rightly leads somewhere else.
    assert!((0..4).any(|_| goes_through_three_windows()), "another program comes in between every time");
}

/// False if a window of somebody else has come in between.
fn goes_through_three_windows() -> bool {
    wait_until_it_is_quiet();
    let others: Vec<Other> = (0..3).map(|_| Other::new(Manner::Goes)).collect();
    for other in &others {
        assert!(other.is_clicked());
        thread::sleep(Duration::from_millis(200));
    }
    let titles: Vec<&str> = others.iter().map(|other| other.window.title.as_str()).collect();
    let is_strange = |title: &str| !titles.contains(&title);
    let used: Vec<String> = order::windows(&[], true).into_iter().take(3).map(|window| window.title).collect();
    if used.iter().any(|title| is_strange(title)) {
        println!("somebody else has come in between: {used:?}");
        return false;
    }
    assert_eq!(used, [titles[2], titles[1], titles[0]]);
    let last = order::LastStep::default();
    for (back, expected) in [(false, 1), (false, 0), (true, 1), (true, 2)] {
        let there = tried(if back { "back" } else { "next" }, || order::step(back, &[], &last)).ok().flatten();
        let first = order::windows(&[], true).into_iter().next().map(|window| window.title).unwrap_or_default();
        if there.as_ref().is_some_and(|window| is_strange(&window.title)) || is_strange(&first) {
            println!("somebody else has come in between: {first}");
            return false;
        }
        assert_eq!(there.map(|window| window.title).as_deref(), Some(titles[expected]));
        assert_eq!(in_front(), others[expected].handle());
    }
    true
}

/// Whether the taskbar is there for this user. Who runs this as another user on the desktop of somebody cannot ask their Explorer.
fn has_explorer() -> bool {
    // SAFETY: the texts are constants.
    let taskbar = unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) };
    let is_there = taskbar.is_ok_and(|taskbar| !is_out_of_reach(taskbar));
    println!("Explorer is there for this user: {is_there}");
    is_there
}

/// Waits until no window has come or gone for two seconds. A real app that another test has started may still be on its way.
fn wait_until_it_is_quiet() {
    let now = || all(&[], None).iter().map(|window| window.handle).collect::<Vec<_>>();
    let (mut last, mut since, begin) = (now(), Instant::now(), Instant::now());
    while since.elapsed() < Duration::from_secs(2) && begin.elapsed() < Duration::from_secs(30) {
        thread::sleep(Duration::from_millis(100));
        let next = now();
        if next != last {
            (last, since) = (next, Instant::now());
        }
    }
    println!("it was quiet after {} ms, with {} windows", begin.elapsed().as_millis(), last.len());
}

#[test]
fn the_desktop_comes_into_view_and_goes_again() {
    let Some(_alone) = alone() else { return };
    let others = [Other::new(Manner::Goes), Other::new(Manner::Goes)];
    wait_until_it_is_quiet();
    let are_away = || others.iter().all(|other| is_minimised(other.handle()));
    has_explorer(); // Without it, there is no switch, and the windows are told one by one.
    assert!(!super::place::one_by_one(false), "nothing was put away yet");
    // What is so already stays so.
    assert!(tried("all windows, which are there", || super::show_desktop(false)).is_ok() && !are_away());
    assert!(tried("the desktop", || super::show_desktop(true)).is_ok() && are_away());
    assert!(tried("the desktop once more", || super::show_desktop(true)).is_ok() && are_away());
    assert!(tried("the windows again", || super::show_desktop(false)).is_ok() && !are_away());
    // They come one after the other, and the last one takes the keyboard from whoever clicks too early.
    wait_until_it_is_quiet();

    // Something new is opened on the desktop. The others come back beside it.
    assert!(tried("the desktop", || super::show_desktop(true)).is_ok() && are_away());
    let new = Other::new(Manner::Goes);
    assert!(new.is_clicked() && are_away());
    assert!(tried("the windows again", || super::show_desktop(false)).is_ok());
    assert!(wait(SOON, || others.iter().chain([&new]).all(|other| !is_minimised(other.handle()))));
    drop(new);
    wait_until_it_is_quiet();

    // Explorer does it with one switch. If it doesn't, every window is told by itself, and the foremost one is in front again.
    assert!(others[0].is_clicked() && others[1].is_clicked());
    let tried_by_itself = |on: bool| {
        let begin = Instant::now();
        let has_worked = super::place::one_by_one(on);
        let (took, front) = (begin.elapsed().as_millis(), describe(in_front()));
        println!(
            "one by one, {on}: {has_worked} after {took} ms, in front is {front:?}, open are {:?}",
            all(&[], None)
        );
        has_worked
    };
    assert!(tried_by_itself(true) && are_away());
    assert!(tried_by_itself(false));
    assert!(wait(SOON, || others.iter().all(|other| !is_minimised(other.handle()))));
    assert!(wait(SOON, || in_front() == others[1].handle()));
}

#[test]
fn windows_on_another_desktop_are_open_too() {
    let Some(_alone) = alone() else { return };
    let (one, two) = (Other::new(Manner::Goes), Other::new(Manner::Goes));
    let is_open = |other: &Other, everywhere: bool| {
        let desktops = everywhere.then(desktops).flatten();
        all(&[], desktops.as_ref()).iter().any(|window| window.handle == other.window.handle)
    };
    assert!(is_open(&one, false) && is_open(&one, true));
    // This makes a new desktop and goes there.
    press(&[VK_LWIN, VK_CONTROL, VK_D]);
    if !wait(SOON, || !is_open(&one, false)) {
        println!("Windows has made no other desktop. Explorer: {}", has_explorer());
        return;
    }
    assert!(is_open(&one, true) && is_open(&two, true));
    assert_eq!(tried("closed from the other desktop", || super::close(&one.window, &[])).ok(), Some(Closed::Gone));
    let came = tried("the other one to the front", || super::to_front(&two.window)).is_ok();
    println!("it is on the desktop that one sees: {}", is_open(&two, false));
    assert_eq!(came, in_front() == two.handle());
    // Removes the desktop that one sees, and all its windows go to the one that is left.
    press(&[VK_LWIN, VK_CONTROL, VK_F4]);
    // Windows draws this for a moment, and the next test needs a quiet desktop.
    thread::sleep(Duration::from_secs(1));
    assert!(wait(SOON, || is_open(&two, false)) && came);
}

#[test]
fn a_program_begins_in_its_own_folder() {
    let Some(_alone) = alone() else { return };
    let program = env::current_exe().unwrap().to_str().unwrap().to_owned();
    let folder = split(&program).unwrap().0.to_owned();
    assert_ne!(env::current_dir().unwrap().to_str(), Some(folder.as_str()));
    let name = HSTRING::from(WISH);
    let wish = HSTRING::from(format!("Goes|{ITS_FOLDER}|0"));
    // SAFETY: both texts live until the calls return. What is started gets a copy of the variables.
    unsafe { SetEnvironmentVariableW(&name, &wish) }.unwrap();
    let started = with_shell(SOON, move || run(&program, Some(ITSELF.join(" "))).is_ok());
    // SAFETY: as above.
    unsafe { SetEnvironmentVariableW(&name, PCWSTR::null()) }.unwrap();
    assert_eq!(started, Some(true));
    assert!(wait(SOON, || called(&folder).is_some()), "it is elsewhere: {:?}", all(&[], None));
    let window = called(&folder).unwrap();
    assert_eq!(tried("closed", || super::close(&window, &[])).ok(), Some(Closed::Gone));
}

// Real apps.

fn names(app: &App) -> Vec<&str> {
    [&app.name].into_iter().chain(&app.also).map(String::as_str).collect()
}

/// Ends Notepad. That of Windows 11 would show at its next start what was open in it, and a message in front of everything if the file is
/// gone.
pub fn forget_notepad() {
    let _ = Command::new("taskkill").args(["/F", "/IM", "notepad.exe"]).output();
    let package = r"Packages\Microsoft.WindowsNotepad_8wekyb3d8bbwe\LocalState\TabState";
    let state = env::var_os("LOCALAPPDATA").map(|folder| Path::new(&folder).join(package));
    let is_gone = || state.as_ref().is_none_or(|state| !state.exists() || fs::remove_dir_all(state).is_ok());
    println!("Notepad has forgotten what was open: {}", wait(SOON, is_gone));
}

/// Starts an app and waits for its new window. Writes down how long that took, and whether it has come to the front.
pub fn opens(apps: &Apps, list: &[App], app: &App, target: Option<&str>) -> Option<Window> {
    let before = all(&[], None);
    let begin = Instant::now();
    tried(&format!("{} is started", app.name), || apps.start(app, target)).ok()?;
    let is_new = |window: &Window| before.iter().all(|old| old.handle != window.handle);
    let its = || all(&[], None).into_iter().find(|window| is_new(window) && is_of(window, app, list));
    wait(Duration::from_secs(20), || its().is_some());
    let (took, window) = (begin.elapsed().as_millis(), its());
    let comes = |window: &Window| wait(Duration::from_secs(3), || number(main_window_of(in_front())) == window.handle);
    let is_in_front = window.as_ref().is_some_and(comes);
    println!("  its window after {took} ms, in front: {is_in_front}, {window:?}");
    if !is_in_front {
        println!("  in front is {:?}, and all of them are {:?}", describe(in_front()), all(&[], None));
    }
    window.filter(|_| is_in_front)
}

#[test]
fn real_apps_come_to_the_front_and_go() {
    let Some(_alone) = alone() else { return };
    let folder = env::temp_dir().join(format!("apps-trial-{}", process::id()));
    let apps = Apps::new(&folder);
    assert!(wait(Duration::from_secs(90), || !apps.all().is_empty()));
    let list = apps.all();
    let meant = |said: &str| match pick(&Query::of_an_app(said), &list, names) {
        Meant::One(app) => Some(app.clone()),
        _ => None,
    };
    let other = Other::new(Manner::Goes);
    for said in [
        "command prompt",
        "file explorer",
        "control panel",
        "settings",
        "calculator",
        "paint",
        "task manager",
        "terminal",
        "firefox",
    ] {
        let Some(app) = meant(said) else {
            println!("{said}: not here, or more than one");
            continue;
        };
        println!("the user works elsewhere: {}", other.is_clicked());
        if let Some(window) = opens(&apps, &list, &app, None) {
            thread::sleep(Duration::from_secs(1));
            let _ = tried("  closed", || super::close(&window, &[]));
        }
    }

    // One that every Windows has, alone and with a file.
    let notepad = meant("notepad").expect("every Windows has it");
    fs::create_dir_all(&folder).unwrap();
    let letter = folder.join("A trial letter.txt");
    fs::write(&letter, "Hello").unwrap();
    for target in [None, letter.to_str()] {
        // On a machine without a user, Windows now and then tells of the click so late that it seems to come after the start.
        let window = (0..2).find_map(|_| {
            forget_notepad();
            assert!(other.is_clicked());
            opens(&apps, &list, &notepad, target)
        });
        let window = window.expect("it comes to the front");
        // Whoever goes on elsewhere as soon as it is there is not called back. Nobody is quicker than this.
        thread::sleep(Duration::from_millis(250));
        assert!(other.is_clicked());
        let comes_back = wait(Duration::from_millis(900), || in_front() != other.handle());
        println!("  comes back in front of the user: {comes_back}");
        // The Notepad of Windows 11 sometimes comes once more by itself, when it has read the file.
        assert!(!comes_back || (target.is_some() && !notepad.package.is_empty()), "it stays behind now");
        if target.is_some() {
            assert!(wait(SOON, || all(&[], None).iter().any(|one| one.title.contains("A trial letter"))), "{window:?}");
        }
        assert_eq!(tried("  closed", || super::close(&window, &[])).ok(), Some(Closed::Gone));
    }

    // A browser gets an address, and then another one while it lies behind the others.
    for said in ["edge", "chrome"] {
        let Some(browser) = meant(said) else { continue };
        println!("the user works elsewhere: {}", other.is_clicked());
        let Some(window) = opens(&apps, &list, &browser, Some("https://example.com/")) else {
            // The first start can take too long on this machine. But a window that is open must not lie behind the others.
            assert!(!all(&[], None).iter().any(|window| is_of(window, &browser, &list)), "{said} is not in front");
            continue;
        };
        thread::sleep(Duration::from_secs(5));
        assert_eq!(number(main_window_of(in_front())), window.handle, "{said} has come, and stays: {:?}", in_front());
        println!(
            "  its title: {:?}",
            all(&[], None).iter().find(|one| one.handle == window.handle).map(|one| &one.title)
        );
        println!("the user works elsewhere: {}", other.is_clicked());
        let begin = Instant::now();
        let _ = tried("  another address", || apps.start(&browser, Some("https://example.com/?another")));
        let is_back = wait(SOON, || number(main_window_of(in_front())) == window.handle);
        println!("  its window is in front again: {is_back} after {} ms", begin.elapsed().as_millis());
        let _ = tried("  closed", || super::close(&window, &[]));
        // Every Windows has this one.
        assert!(is_back || said != "edge");
    }
    forget_notepad();
    // Whatever has not come yet would come in the middle of the next test.
    for browser in ["msedge.exe", "chrome.exe", "firefox.exe"] {
        let _ =
            Command::new("taskkill").args(["/F", "/IM", browser]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = fs::remove_dir_all(&folder);
}
