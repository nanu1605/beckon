//! What the app asks of Windows directly. No other program is ever started for it (spec 10.1).

use std::{
    ffi::c_void,
    mem::size_of,
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering::SeqCst},
    },
};

use beckon_core::place::{BAR, BAR_GAP, EDGE, Rect, SOFT, Screen};
use beckon_protocol::protocol::{Battery, PcStatus};
use windows::{
    UI::{
        Notifications::{ToastNotificationManager, ToastNotificationMode},
        ViewManagement::UISettings,
    },
    Win32::{
        Foundation::{HWND, LPARAM, POINT, RECT, TRUE},
        Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
        Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1},
        Graphics::Gdi::{
            CombineRgn, CreateEllipticRgn, CreateRoundRectRgn, DeleteObject, EnumDisplayMonitors, GetMonitorInfoW, HDC,
            HMONITOR, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromWindow, RGN_OR, SetWindowRgn,
        },
        Storage::FileSystem::GetDiskFreeSpaceExW,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
                CoInitializeEx, CoTaskMemFree, CoUninitialize,
            },
            Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
            Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RegGetValueW},
            SystemInformation::{ComputerNamePhysicalDnsHostname, GetComputerNameExW, GetSystemWindowsDirectoryW},
            Threading::{
                BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, GetCurrentProcessId, NORMAL_PRIORITY_CLASS,
                PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                PROCESS_POWER_THROTTLING_STATE, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
                SetProcessShutdownParameters,
            },
        },
        UI::{
            Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            Input::KeyboardAndMouse::{GetAsyncKeyState, INPUT, INPUT_MOUSE, SendInput, VK_LBUTTON, VK_RBUTTON},
            Shell::{
                FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
                QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME,
                QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState, SIGDN_FILESYSPATH, ShellExecuteW,
            },
            WindowsAndMessaging::{
                EnumWindows, GA_ROOT, GWL_EXSTYLE, GWL_STYLE, GetAncestor, GetClassNameW, GetCursorPos,
                GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
                HWND_TOPMOST, IsWindow, IsWindowVisible, MONITORINFOF_PRIMARY, SM_REMOTESESSION, SM_SWAPBUTTON,
                SPI_GETCLIENTAREAANIMATION, SPI_GETHIGHCONTRAST, SW_HIDE, SW_SHOWNOACTIVATE, SW_SHOWNORMAL,
                SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
                SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow, SystemParametersInfoW, WS_CAPTION,
                WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
                WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WindowFromPoint,
            },
        },
    },
    core::{BOOL, HSTRING, PCWSTR, PWSTR, w},
};

/// How large the user wants all text to be: "Text size" in the settings of Windows, from 1 to 2.25. The browser part draws its pages larger by
/// it, on top of the scale of the screen. A window that did not grow as well would show only a part of its page.
fn text_size() -> f64 {
    static SETTINGS: LazyLock<Option<UISettings>> = LazyLock::new(|| UISettings::new().ok());
    let size = SETTINGS.as_ref().and_then(|settings| settings.TextScaleFactor().ok()).unwrap_or(1.0);
    size.clamp(1.0, 2.25)
}

/// All screens of the desktop.
pub fn screens() -> Vec<Screen> {
    unsafe extern "system" fn add(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else
        // uses it meanwhile.
        let screens = unsafe { &mut *(list.0 as *mut Vec<Screen>) };
        let mut info =
            MONITORINFO { cbSize: u32::try_from(size_of::<MONITORINFO>()).unwrap_or_default(), ..Default::default() };
        let (mut dpi, mut same) = (96, 96);
        // SAFETY: the monitor comes from Windows, and both calls write only into the places given to them.
        unsafe {
            if !GetMonitorInfoW(monitor, &raw mut info).as_bool() {
                return TRUE;
            }
            let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &raw mut dpi, &raw mut same);
        }
        screens.push(Screen {
            all: rect(info.rcMonitor),
            work: rect(info.rcWork),
            scale: f64::from(dpi) / 96.0,
            primary: info.dwFlags & MONITORINFOF_PRIMARY != 0,
        });
        TRUE
    }
    let mut screens = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(add), LPARAM(&raw mut screens as isize)) };
    let text = text_size();
    screens.into_iter().map(|screen: Screen| Screen { scale: screen.scale * text, ..screen }).collect()
}

fn rect(RECT { left, top, right, bottom }: RECT) -> Rect {
    Rect { left, top, right, bottom }
}

/// The screen with the mouse on it, and how far down the mouse is.
pub fn screen_with_the_mouse() -> Option<(Screen, i32)> {
    let ((x, y), screens) = (pointer(), screens());
    screens.iter().find(|s| s.all.contains(x, y)).or(screens.first()).map(|screen| (*screen, y))
}

/// The shape of a small window. What lies outside does not belong to it, so clicks there go to the window below. Windows cuts along whole
/// pixels, so each shape is larger than what the page draws in it, by the room that `place` gives it for its soft edge.
#[derive(Clone, Copy)]
pub enum Shape {
    Circle,
    /// The bar, and the answer under it if there is one.
    Bar,
    Bubble,
    Card,
    /// As round as it can be.
    Chip,
}

/// Puts a small window in its place above all others, without giving it the focus.
pub fn put(window: HWND, place: Rect, scale: f64, shape: Shape) {
    let Rect { left, top, .. } = place;
    let (width, height) = (place.width(), place.height());
    #[expect(clippy::cast_possible_truncation, reason = "a window has a few hundred pixels")]
    let pixels = |size: f64| (size * scale).round() as i32;
    // Windows wants to know how wide and how high the whole ellipse is that rounds a corner.
    let round = |radius: f64| pixels(2.0 * radius);
    // SAFETY: all handles are made here. Windows takes over the one that it is given, and the others are freed.
    unsafe {
        // A window that comes to a screen with another scale is resized once by the system, so it is put there twice.
        for _ in 0..2 {
            let _ = SetWindowPos(window, Some(HWND_TOPMOST), left, top, width, height, SWP_NOACTIVATE);
        }
        let region = match shape {
            Shape::Circle => CreateEllipticRgn(0, 0, width + 1, height + 1),
            Shape::Bubble => CreateRoundRectRgn(0, 0, width + 1, height + 1, round(12.0 + SOFT), round(12.0 + SOFT)),
            Shape::Card => CreateRoundRectRgn(0, 0, width + 1, height + 1, round(20.0 + EDGE), round(20.0 + EDGE)),
            Shape::Chip => CreateRoundRectRgn(0, 0, width + 1, height + 1, height, height),
            Shape::Bar => {
                let high = pixels(BAR + 2.0 * EDGE);
                let bar = CreateRoundRectRgn(0, 0, width + 1, high + 1, high, high);
                // The light of the bar and that of the answer reach over the gap between them.
                let answer_top = pixels(BAR + BAR_GAP);
                if height > high {
                    let corner = round(20.0 + EDGE);
                    let answer = CreateRoundRectRgn(0, answer_top, width + 1, height + 1, corner, corner);
                    CombineRgn(Some(bar), Some(bar), Some(answer), RGN_OR);
                    let _ = DeleteObject(answer.into());
                }
                bar
            }
        };
        SetWindowRgn(window, Some(region), true);
    }
}

/// Makes a new window one of the small ones: without a title bar, which Windows would otherwise draw behind it now and then,
/// and neither in the taskbar nor in the list that Alt + Tab shows. It stays out of sight until it is put in its place. While
/// a window is being made, Windows does not accept a place that is on no screen.
pub fn prepare_small(window: HWND) {
    let frame = WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
    // SAFETY: the handle belongs to a window of this app, and only its style and its place change.
    unsafe {
        let style = GetWindowLongPtrW(window, GWL_STYLE);
        SetWindowLongPtrW(window, GWL_STYLE, (style & !(frame.0 as isize)) | WS_POPUP.0 as isize);
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        let style = (style & !(WS_EX_APPWINDOW.0 as isize)) | WS_EX_TOOLWINDOW.0 as isize;
        SetWindowLongPtrW(window, GWL_EXSTYLE, style);
        let how = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED;
        let _ = SetWindowPos(window, None, -32_000, -32_000, 0, 0, how);
    }
}

/// Where a window stands, with everything that belongs to it.
pub fn place_of(window: HWND) -> Option<Rect> {
    let mut place = RECT::default();
    // SAFETY: Windows writes only into `place`, and checks the handle itself.
    unsafe { GetWindowRect(window, &raw mut place) }.ok()?;
    Some(rect(place))
}

/// Whether other windows lie over this one at every point of a grid. A gap between them can be missed, and then only a picture stands still.
pub fn is_covered(window: HWND) -> bool {
    const POINTS: i32 = 8;
    let Some(place) = place_of(window) else { return true };
    let at = |from: i32, to: i32, part: i32| from + 4 + (to - from - 9) * part / (POINTS - 1);
    (0..POINTS * POINTS).all(|n| {
        let point = POINT { x: at(place.left, place.right, n % POINTS), y: at(place.top, place.bottom, n / POINTS) };
        // SAFETY: both calls take a point or a handle and return a handle.
        unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) != window }
    })
}

fn pointer() -> (i32, i32) {
    let mut at = POINT::default();
    // SAFETY: Windows writes only into `at`.
    let _ = unsafe { GetCursorPos(&raw mut at) };
    (at.x, at.y)
}

/// Whether the button is down that the user calls the left one.
pub fn main_button_is_down() -> bool {
    // SAFETY: both calls take a number and return one.
    unsafe {
        let button = if GetSystemMetrics(SM_SWAPBUTTON) == 0 { VK_LBUTTON } else { VK_RBUTTON };
        GetAsyncKeyState(i32::from(button.0)) < 0
    }
}

/// Where the user has taken hold of a window: how far the pointer is from its corner.
pub fn grip(window: HWND) -> Option<(i32, i32)> {
    let (place, (x, y)) = (place_of(window)?, pointer());
    Some((x - place.left, y - place.top))
}

/// Moves a window so that the pointer is at the same spot of it as before.
pub fn follow_the_pointer(window: HWND, grip: (i32, i32)) {
    let (x, y) = pointer();
    // SAFETY: the handle belongs to a window of this app, and only its place changes.
    let _ =
        unsafe { SetWindowPos(window, None, x - grip.0, y - grip.1, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) };
}

/// Asks Windows to let the next window of this app come to the front. A click on the orb goes to the browser part, which is
/// a program of its own, so without this Windows would not know that the user has just used this app.
pub fn may_come_to_the_front() {
    let nothing = INPUT { r#type: INPUT_MOUSE, ..Default::default() };
    // SAFETY: the input is complete, and it is a mouse that neither moves nor clicks.
    unsafe { SendInput(&[nothing], i32::try_from(size_of::<INPUT>()).unwrap_or_default()) };
}

/// Shows a small window without giving it the focus. Tauri's own way would take the focus from the user's program.
pub fn show(window: HWND) {
    // SAFETY: the handle belongs to a window of this app.
    let _ = unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
}

pub fn hide(window: HWND) {
    // SAFETY: the handle belongs to a window of this app.
    let _ = unsafe { ShowWindow(window, SW_HIDE) };
}

/// The screen on which most of a window is.
pub fn screen_of(window: HWND) -> Option<Screen> {
    let mut info =
        MONITORINFO { cbSize: u32::try_from(size_of::<MONITORINFO>()).unwrap_or_default(), ..Default::default() };
    // SAFETY: Windows checks the handle itself, always names a screen, and writes only into `info`.
    let known =
        unsafe { GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTOPRIMARY), &raw mut info) }.as_bool();
    screens().into_iter().find(|screen| known && screen.all == rect(info.rcMonitor))
}

/// All windows of this app that stand by themselves, also those that Tauri knows nothing of, such as the glow.
pub fn windows_of_this_app() -> Vec<isize> {
    all_windows().into_iter().filter(|window| is_ours(*window)).map(|window| window.0 as isize).collect()
}

fn is_ours(window: HWND) -> bool {
    // SAFETY: the calls take nothing or a handle, and write only into `owner`.
    unsafe {
        let mut owner = 0;
        GetWindowThreadProcessId(window, Some(&raw mut owner));
        owner == GetCurrentProcessId()
    }
}

/// Lets the app step back while a game is on (13.7): Windows gives it less power and a place behind the game. Never while it talks or
/// does something, or the sound would break, and what it starts would be slow too.
pub fn hold_back(on: bool) {
    static HOLDS: AtomicBool = AtomicBool::new(false);
    if HOLDS.swap(on, SeqCst) == on {
        return;
    }
    let throttled = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: if on { throttled } else { 0 },
        StateMask: if on { throttled } else { 0 },
    };
    let size = u32::try_from(size_of_val(&state)).unwrap_or_default();
    // SAFETY: the handle stands for this process and need not be closed, and Windows reads exactly the bytes of `state`.
    unsafe {
        let this = GetCurrentProcess();
        let _ = SetPriorityClass(this, if on { BELOW_NORMAL_PRIORITY_CLASS } else { NORMAL_PRIORITY_CLASS });
        let _ = SetProcessInformation(this, ProcessPowerThrottling, (&raw const state).cast(), size);
    }
}

/// Whether the user wants nothing to move: the switch "Animation effects" of Windows (15.7).
pub fn wants_calm() -> bool {
    let mut moves = TRUE;
    // SAFETY: Windows writes one truth value into `moves`.
    let asked = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&raw mut moves).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS::default(),
        )
    };
    asked.is_ok() && !moves.as_bool()
}

/// Lets Windows end the other apps first when it shuts down. If one of them asks whether to save and the user stays, this app is still
/// there and can say so (action 11).
pub fn ends_late() {
    // SAFETY: the call takes two numbers and changes only the order in which Windows asks.
    let _ = unsafe { SetProcessShutdownParameters(0x100, 0) };
}

/// Lets the user choose a folder in the window that Windows has for it. Never on the main thread: it returns when that window is
/// closed. `owner` is the window of this app that waits for it.
pub fn choose_folder(owner: Option<isize>) -> Option<String> {
    let choose = move || {
        // SAFETY: this thread belongs to this call alone, and everything that COM gives is dropped before COM ends.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok().ok()?;
            let chosen = (|| {
                let window: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
                window.SetOptions(window.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)?;
                window.SetTitle(w!("Choose a folder"))?;
                window.Show(owner.map(|owner| HWND(owner as *mut _)))?;
                let path = window.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let text = path.to_string();
                CoTaskMemFree(Some(path.0 as *const c_void));
                windows::core::Result::Ok(text.unwrap_or_default())
            })();
            CoUninitialize();
            chosen.ok().filter(|path| !path.is_empty())
        }
    };
    std::thread::spawn(choose).join().ok().flatten()
}

/// The window that the user is working in.
pub fn foreground() -> HWND {
    // SAFETY: the call takes nothing and returns a handle or nothing.
    unsafe { GetForegroundWindow() }
}

/// Gives the focus back to the window that had it.
pub fn give_back(window: HWND) {
    // SAFETY: Windows itself checks whether the handle still belongs to a window.
    unsafe {
        if IsWindow(Some(window)).as_bool() {
            let _ = SetForegroundWindow(window);
        }
    }
}

/// Asks Windows to open an address with whatever belongs to it.
fn open(address: &str) -> bool {
    // SAFETY: both texts live until the call returns.
    let result = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(address), None, None, SW_SHOWNORMAL) };
    result.0 as usize > 32
}

/// Opens a page in the user's browser. Only pages of Google's sign-in come here.
pub fn open_in_browser(address: &str) -> bool {
    address.starts_with("https://accounts.google.com/") && open(address)
}

/// Opens a web page in the user's browser. It has been checked before. Some offices still have no https.
pub fn open_page(address: &str) -> bool {
    (address.starts_with("https://") || address.starts_with("http://")) && open(address)
}

/// Opens the page in the settings of Windows that says which apps may use the microphone (13.5, 13.13).
pub fn open_microphone_settings() -> bool {
    open("ms-settings:privacy-microphone")
}

/// Opens the page in the settings of Windows that says what starts with it.
pub fn open_startup_settings() -> bool {
    open("ms-settings:startupapps")
}

/// Opens the texts of the licences, which the installer has put beside the app.
pub fn open_licences(file: &std::path::Path) -> bool {
    file.is_file() && open(&file.to_string_lossy())
}

/// Why nothing should speak by itself now, if so: a game or another full-screen app is in front, somebody gives a presentation,
/// or the user does not want to be disturbed (7.4). It is a word and the number that Windows has for it.
pub fn wants_quiet() -> Option<String> {
    // SAFETY: the call takes nothing and returns a number.
    let state = unsafe { SHQueryUserNotificationState() }.unwrap_or(QUNS_ACCEPTS_NOTIFICATIONS);
    let busy = match state {
        // The first hour of a new user is quiet too, but whoever starts this app then wants to see what it does. Windows also says "free"
        // while some games run that have a window without a frame.
        QUNS_ACCEPTS_NOTIFICATIONS | QUNS_QUIET_TIME => fills_the_screen(foreground()) == Some(true),
        // On some machines, Windows says so although nothing fills the screen. The second one only means that an app of the Store runs.
        QUNS_BUSY | QUNS_APP => something_fills_a_screen(),
        _ => true,
    };
    if busy {
        return Some(format!("busy {}", state.0));
    }
    // Older versions of Windows do not tell. Then nothing speaks against it.
    let mode = ToastNotificationManager::GetDefault().and_then(|notifications| notifications.NotificationMode());
    let mode = mode.ok().filter(|mode| *mode != ToastNotificationMode::Unrestricted);
    mode.map(|mode| format!("do-not-disturb {}", mode.0))
}

/// Whether a game, a film or a presentation is in front (13.7). Nothing if a window of this app is, for example the bar over a game: then
/// it is still as it was.
pub fn a_game_is_on() -> Option<bool> {
    // SAFETY: the call takes nothing and returns a number.
    let state = unsafe { SHQueryUserNotificationState() }.unwrap_or(QUNS_ACCEPTS_NOTIFICATIONS);
    if matches!(state, QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE) {
        return Some(true);
    }
    fills_the_screen(foreground())
}

/// Whether a window covers its whole screen and has no frame. One that is only maximised has one, also if the taskbar hides itself. Nothing
/// if it belongs to this app, or if there is none.
fn fills_the_screen(window: HWND) -> Option<bool> {
    if window.is_invalid() || is_ours(window) {
        return None;
    }
    // SAFETY: Windows checks the handle itself, and returns a number.
    let style = unsafe { GetWindowLongPtrW(window, GWL_STYLE) };
    let framed = style & WS_CAPTION.0 as isize == WS_CAPTION.0 as isize || style & WS_THICKFRAME.0 as isize != 0;
    let covers = || {
        let (place, screen) = (place_of(window)?, screen_of(window)?);
        Some(place.covers(&screen.all))
    };
    Some(!framed && is_looked_at(window) && covers().unwrap_or(false))
}

/// Whether a window covers a whole screen, as a film, a game or a presentation does. It need not be in front: the app has
/// perhaps just opened its own window on another screen.
fn something_fills_a_screen() -> bool {
    let screens = screens();
    let fills = |window: HWND| place_of(window).is_some_and(|place| screens.iter().any(|s| place.covers(&s.all)));
    all_windows().into_iter().any(|window| fills(window) && is_looked_at(window))
}

/// Every window that stands by itself, also those that nobody sees.
fn all_windows() -> Vec<HWND> {
    unsafe extern "system" fn add(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else uses it
        // meanwhile.
        unsafe { &mut *(list.0 as *mut Vec<HWND>) }.push(window);
        TRUE
    }
    let mut windows = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut windows as isize)) };
    windows
}

/// Whether a window is there for somebody to look at. The desktop is none of these, nor what some drivers lay over everything
/// without anybody seeing it.
fn is_looked_at(window: HWND) -> bool {
    let mut class = [0; 32];
    let mut hidden = 0_u32;
    let size = u32::try_from(size_of_val(&hidden)).unwrap_or_default();
    // SAFETY: Windows checks the handle itself, and writes no more than there is room for.
    let (is_there, style, length) = unsafe {
        let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut hidden).cast(), size);
        (IsWindowVisible(window).as_bool(), GetWindowLongPtrW(window, GWL_EXSTYLE), GetClassNameW(window, &mut class))
    };
    let aside = (WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW).0 as isize;
    let class = String::from_utf16_lossy(&class[..usize::try_from(length).unwrap_or(0)]);
    is_there && hidden == 0 && style & aside == 0 && !["Progman", "WorkerW"].contains(&class.as_str())
}

/// How the PC is doing, as far as a greeting speaks of it (7.4). The rest comes with the actions of Phase 3.
pub fn status(locked: bool) -> PcStatus {
    let mut folder = [0; 260];
    let (mut size, mut free) = (0_u64, 0_u64);
    let mut power = SYSTEM_POWER_STATUS::default();
    // SAFETY: each call writes only into the place given to it, and the first one no more than it can hold.
    let (disk_is_known, power_is_known) = unsafe {
        let length = GetSystemWindowsDirectoryW(Some(&mut folder)) as usize;
        let on_its_disk = PCWSTR(folder.as_ptr());
        let asked = (1..folder.len()).contains(&length)
            && GetDiskFreeSpaceExW(on_its_disk, None, Some(&raw mut size), Some(&raw mut free)).is_ok();
        (asked && size > 0, GetSystemPowerStatus(&raw mut power).is_ok())
    };
    let free_percent = u128::from(free.min(size)) * 100 / u128::from(size.max(1));
    // 128 means that there is no battery, and 255 that nothing is known about it.
    let has_battery = power_is_known && power.BatteryFlag & 128 == 0 && power.BatteryLifePercent <= 100;
    PcStatus {
        online: true,
        locked,
        processor_percent: None,
        memory_percent: None,
        disk_percent: disk_is_known.then(|| 100 - i64::try_from(free_percent).unwrap_or_default()),
        battery: has_battery
            .then(|| Battery { percent: power.BatteryLifePercent.into(), charging: power.ACLineStatus == 1 }),
        foreground_app: None,
        untrusted_content: false,
    }
}

/// The name of this PC, as the user sees it in the settings of Windows.
pub fn computer_name() -> String {
    let mut size = 0;
    // SAFETY: the first call only asks for the size, and the second one writes no more than that.
    let name = unsafe {
        let _ = GetComputerNameExW(ComputerNamePhysicalDnsHostname, None, &raw mut size);
        let mut buffer = vec![0; size as usize];
        GetComputerNameExW(ComputerNamePhysicalDnsHostname, Some(PWSTR(buffer.as_mut_ptr())), &raw mut size).ok().map(
            |()| {
                buffer.truncate(size as usize);
                String::from_utf16_lossy(&buffer)
            },
        )
    };
    let name: String = name.unwrap_or_default().trim().chars().take(64).collect();
    if name.is_empty() { "Windows PC".to_owned() } else { name }
}

/// A short text from the registry.
fn setting(root: HKEY, key: PCWSTR, name: PCWSTR) -> Option<String> {
    let mut text = [0_u16; 16];
    let mut size = u32::try_from(size_of_val(&text)).unwrap_or_default();
    // SAFETY: Windows writes at most `size` bytes into `text`, and ends the text with a zero.
    let result = unsafe {
        RegGetValueW(root, key, name, RRF_RT_REG_SZ, None, Some(text.as_mut_ptr().cast()), Some(&raw mut size))
    };
    let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
    result.is_ok().then(|| String::from_utf16_lossy(&text[..end]))
}

/// The build of Windows, such as 26100. 0 if Windows does not say.
fn build() -> u32 {
    let key = w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
    setting(HKEY_LOCAL_MACHINE, key, w!("CurrentBuildNumber")).and_then(|build| build.parse().ok()).unwrap_or(0)
}

/// Whether the switches for the microphone in the settings of Windows are on: the one for the whole PC, that of this user, and
/// that for desktop apps.
pub fn microphone_is_allowed() -> bool {
    let all = w!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone");
    let desktop = w!(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged"
    );
    let switches = [(HKEY_LOCAL_MACHINE, all), (HKEY_CURRENT_USER, all), (HKEY_CURRENT_USER, desktop)];
    switches.into_iter().all(|(root, key)| setting(root, key, w!("Value")).as_deref() != Some("Deny"))
}

/// Whether a see-through window can do without a picture of its own in Windows. From Windows 11 22H2 on it can, and then no
/// old pixels shine through when it grows. Before, the browser part may still need it to draw at all.
pub fn needs_no_picture_of_its_own() -> bool {
    build() >= WITH_GLASS
}

/// Windows 11 22H2. From here on, Windows draws glass behind a whole window.
const WITH_GLASS: u32 = 22_621;

fn personal_setting(name: windows::core::PCWSTR) -> Option<u32> {
    let (mut value, mut size) = (0_u32, u32::try_from(size_of::<u32>()).ok()?);
    // SAFETY: Windows writes at most `size` bytes into `value`, and only if the setting is a number.
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            name,
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut value).cast::<c_void>()),
            Some(&raw mut size),
        )
    };
    result.is_ok().then_some(value)
}

/// Whether the taskbar is light. The theme of the apps can be another one.
pub fn taskbar_is_light() -> bool {
    personal_setting(w!("SystemUsesLightTheme")) == Some(1)
}

/// Windows 11 saves energy with another switch than the battery saver of before, and only says so to whoever has asked (`listen`).
static SAVES_ENERGY: AtomicBool = AtomicBool::new(false);

/// Whether Windows draws without a graphics card. It shows white then, where there should be glass.
static DRAWN_BY_THE_PROCESSOR: LazyLock<bool> = LazyLock::new(|| {
    // SAFETY: the calls make objects of Windows that free themselves, and return a description by value.
    let card = unsafe {
        CreateDXGIFactory1::<IDXGIFactory1>().and_then(|all| all.EnumAdapters1(0)).and_then(|card| card.GetDesc1())
    };
    // 0x1414 is Microsoft itself, which makes no graphics cards.
    card.map_or(true, |card| card.VendorId == 0x1414)
});

/// Whether a graphics card of this PC draws. Seen from another PC, every picture has to go through the network.
pub fn has_graphics() -> bool {
    // SAFETY: only reads a number.
    !*DRAWN_BY_THE_PROCESSOR && unsafe { GetSystemMetrics(SM_REMOTESESSION) } == 0
}

/// Whether the main window has to be solid, because Windows shows no glass at the moment (13.3). `anyway`: a machine for tests has no
/// graphics card, and is to try it all the same.
pub fn no_glass(anyway: bool) -> bool {
    let mut contrast =
        HIGHCONTRASTW { cbSize: u32::try_from(size_of::<HIGHCONTRASTW>()).unwrap_or_default(), ..Default::default() };
    let mut power = SYSTEM_POWER_STATUS::default();
    // SAFETY: each call writes only into the place given to it, which has the size that it says.
    let (high_contrast, saver, remote) = unsafe {
        let asked = SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            Some((&raw mut contrast).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
        (
            asked.is_ok() && contrast.dwFlags.contains(HCF_HIGHCONTRASTON),
            GetSystemPowerStatus(&raw mut power).is_ok() && power.SystemStatusFlag == 1,
            GetSystemMetrics(SM_REMOTESESSION) != 0,
        )
    };
    build() < WITH_GLASS
        || high_contrast
        || saver
        || SAVES_ENERGY.load(SeqCst)
        || personal_setting(w!("EnableTransparency")) == Some(0)
        || !anyway && (remote || *DRAWN_BY_THE_PROCESSOR)
}

/// Looks after the browser processes behind a window. If the one that draws its page fails, the page is loaded anew. If the one behind
/// all windows is gone, `gone` is called.
pub fn watch_the_browser(window: &tauri::WebviewWindow, gone: impl Fn() + Send + 'static) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        },
        ProcessFailedEventHandler,
    };
    let _ = window.with_webview(move |webview| {
        let failed = ProcessFailedEventHandler::create(Box::new(move |page, what| {
            let (Some(page), Some(what)) = (page, what) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: Windows calls this on the thread of the window, and both objects are its own.
            unsafe {
                what.ProcessFailedKind(&raw mut kind)?;
                match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => gone(),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => page.Reload()?,
                    // Windows starts the others anew by itself.
                    _ => {}
                }
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: this runs on the thread of the window. The page keeps `failed` for as long as it lives.
        let _ = unsafe {
            webview.controller().CoreWebView2().and_then(|page| page.add_ProcessFailed(&failed, &raw mut token))
        };
    });
}

/// Whether Windows may shut down.
pub mod end {
    use std::cell::OnceCell;

    use windows::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::Shutdown::{ShutdownBlockReasonCreate, ShutdownBlockReasonDestroy},
            UI::{
                Shell::{DefSubclassProc, SetWindowSubclass},
                WindowsAndMessaging::{WM_ENDSESSION, WM_QUERYENDSESSION},
            },
        },
        core::HSTRING,
    };

    type Asks = Box<dyn Fn(bool) -> Option<&'static str>>;

    thread_local! {
        static ASKS: OnceCell<Asks> = const { OnceCell::new() };
    }

    /// Whenever Windows wants to shut down, `asks` is called with true. It says why that has to wait, or nothing. If Windows stays after all,
    /// it is called with false. This has to happen on the thread of the window, and for one that the user can see.
    pub fn watch(window: HWND, asks: impl Fn(bool) -> Option<&'static str> + 'static) {
        ASKS.with(|cell| {
            let _ = cell.set(Box::new(asks));
        });
        // SAFETY: the function below has the form that Windows wants. It ends with the window.
        let _ = unsafe { SetWindowSubclass(window, Some(hears), 1, 0) };
    }

    /// Takes the reason back.
    pub fn allow(window: HWND) {
        // SAFETY: Windows checks the handle itself.
        let _ = unsafe { ShutdownBlockReasonDestroy(window) };
    }

    unsafe extern "system" fn hears(window: HWND, message: u32, w: WPARAM, l: LPARAM, _: usize, _: usize) -> LRESULT {
        if message == WM_QUERYENDSESSION || message == WM_ENDSESSION && w.0 == 0 {
            let wants = message == WM_QUERYENDSESSION;
            let why = ASKS.with(|cell| cell.get().and_then(|asks| asks(wants)));
            // SAFETY: the window belongs to this thread, and the text lives until the call returns. Windows shows it to the user, who decides.
            let is_held = why.map(|why| unsafe { ShutdownBlockReasonCreate(window, &HSTRING::from(why)) });
            if is_held.is_some_and(|held| held.is_ok()) {
                return LRESULT(0);
            }
            allow(window);
        }
        // SAFETY: Windows gets back exactly what it has sent.
        unsafe { DefSubclassProc(window, message, w, l) }
    }
}

/// What changes in Windows while the app runs.
pub mod listen {
    use std::cell::OnceCell;

    use windows::{
        Foundation::TypedEventHandler,
        UI::ViewManagement::UISettings,
        Win32::{
            Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM},
            System::{
                LibraryLoader::GetModuleHandleW,
                Power::{POWERBROADCAST_SETTING, RegisterPowerSettingNotification, RegisterSuspendResumeNotification},
                RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification},
            },
            UI::WindowsAndMessaging::{
                CreateWindowExW, DEVICE_NOTIFY_WINDOW_HANDLE, DefWindowProcW, PBT_APMPOWERSTATUSCHANGE,
                PBT_APMRESUMEAUTOMATIC, PBT_POWERSETTINGCHANGE, PostMessageW, RegisterClassW, WM_DISPLAYCHANGE,
                WM_POWERBROADCAST, WM_SETTINGCHANGE, WM_WTSSESSION_CHANGE, WNDCLASSW, WS_EX_TOOLWINDOW, WS_POPUP,
                WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
            },
        },
        core::{GUID, w},
    };

    use super::{SAVES_ENERGY, SeqCst};

    /// "Energy saver" of Windows 11 24H2: 0 is off. The older battery saver says nothing of it, and a PC without a battery has it too.
    static ENERGY_SAVER: GUID = GUID::from_u128(0x550e_8400_e29b_41d4_a716_4466_5544_0000);

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Change {
        /// The screens, the taskbar, the colours or the power saving.
        Desktop,
        /// The PC has woken up.
        Awake,
        /// The user has locked Windows, or opened it again.
        Locked(bool),
    }

    type Hear = Box<dyn Fn(Change)>;

    thread_local! {
        static HEAR: OnceCell<Hear> = const { OnceCell::new() };
    }

    /// Calls `hear` on this thread for as long as the app runs. Windows tells such things only to windows, so there is one
    /// that nobody ever sees.
    pub fn start(hear: impl Fn(Change) + 'static) -> windows::core::Result<()> {
        HEAR.with(|cell| {
            let _ = cell.set(Box::new(hear));
        });
        let name = w!("ChangeListener");
        // SAFETY: the function below has the form that Windows wants, and all texts live as long as the app.
        unsafe {
            let app = GetModuleHandleW(None)?;
            let class = WNDCLASSW {
                lpfnWndProc: Some(heard),
                hInstance: app.into(),
                lpszClassName: name,
                ..Default::default()
            };
            RegisterClassW(&raw const class);
            let window = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                name,
                w!(""),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(app.into()),
                None,
            )?;
            // Another size of the text changes every small window, like another scale of the screen.
            let number = window.0 as isize;
            let larger = TypedEventHandler::new(move |_, _| {
                let window = Some(HWND(number as *mut _));
                PostMessageW(window, WM_SETTINGCHANGE, WPARAM(0), LPARAM(0))
            });
            if let Ok(settings) = UISettings::new() {
                let _ = settings.TextScaleFactorChanged(&larger);
                // It tells only for as long as somebody has it.
                std::mem::forget(settings);
            }
            // Without it, only the microphone would stay open when the user locks Windows in the middle of a conversation.
            let _ = WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION);
            // Laptops that never sleep completely may not tell all windows that they have woken up, but those that have asked for it.
            let _ = RegisterSuspendResumeNotification(HANDLE(window.0), DEVICE_NOTIFY_WINDOW_HANDLE);
            // Windows answers at once with how it is now. An older one does not know it.
            let _ = RegisterPowerSettingNotification(
                HANDLE(window.0),
                &raw const ENERGY_SAVER,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            );
        }
        Ok(())
    }

    unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        let change = match (message, u32::try_from(w.0)) {
            (WM_DISPLAYCHANGE | WM_SETTINGCHANGE, _) | (WM_POWERBROADCAST, Ok(PBT_APMPOWERSTATUSCHANGE)) => {
                Some(Change::Desktop)
            }
            (WM_POWERBROADCAST, Ok(PBT_APMRESUMEAUTOMATIC)) => Some(Change::Awake),
            (WM_POWERBROADCAST, Ok(PBT_POWERSETTINGCHANGE)) => {
                // SAFETY: with this message, Windows sends the address of this structure, which lives until the message is answered.
                let setting = unsafe { (l.0 as *const POWERBROADCAST_SETTING).as_ref() };
                let saves = setting.filter(|one| one.PowerSetting == ENERGY_SAVER).map(|one| one.Data[0] != 0);
                saves.filter(|saves| SAVES_ENERGY.swap(*saves, SeqCst) != *saves).map(|_| Change::Desktop)
            }
            (WM_WTSSESSION_CHANGE, Ok(WTS_SESSION_LOCK)) => Some(Change::Locked(true)),
            (WM_WTSSESSION_CHANGE, Ok(WTS_SESSION_UNLOCK)) => Some(Change::Locked(false)),
            _ => None,
        };
        if let Some(change) = change {
            HEAR.with(|cell| {
                if let Some(hear) = cell.get() {
                    hear(change);
                }
            });
        }
        // SAFETY: Windows gets back exactly what it has sent.
        unsafe { DefWindowProcW(window, message, w, l) }
    }
}
