//! Actions 9, 10 and 11: `system.lock`, `system.sleep` and `system.power`.

use std::{
    ffi::c_void,
    sync::{
        atomic::{AtomicU8, Ordering::SeqCst},
        mpsc::sync_channel,
    },
    thread::{self, sleep as pause},
    time::Duration,
};

use beckon_core::act::results::{Or, With, done, not};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{
            ERROR_ACCESS_DENIED, ERROR_NOT_ALL_ASSIGNED, ERROR_SHUTDOWN_IN_PROGRESS, ERROR_SHUTDOWN_IS_SCHEDULED,
            ERROR_SHUTDOWN_USERS_LOGGED_ON, ERROR_SUCCESS, GetLastError, HANDLE, LPARAM, WIN32_ERROR, WPARAM,
        },
        Security::{
            AdjustTokenPrivileges, LookupPrivilegeValueW, SE_PRIVILEGE_ENABLED, SE_SHUTDOWN_NAME,
            TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
        },
        System::{
            Power::{
                DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, GetPwrCapabilities, HPOWERNOTIFY, POWERBROADCAST_SETTING,
                PowerSettingRegisterNotification, PowerSettingUnregisterNotification, SYSTEM_POWER_CAPABILITIES,
                SetSuspendState,
            },
            Registry::HKEY_CURRENT_USER,
            RemoteDesktop::{
                WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTSFreeMemory, WTSINFOEXW, WTSQuerySessionInformationW,
                WTSSessionInfoEx,
            },
            Shutdown::{
                InitiateShutdownW, LockWorkStation, SHTDN_REASON_FLAG_PLANNED, SHTDN_REASON_MAJOR_OTHER,
                SHTDN_REASON_MINOR_OTHER, SHUTDOWN_HYBRID, SHUTDOWN_POWEROFF, SHUTDOWN_RESTART,
            },
            SystemServices::GUID_CONSOLE_DISPLAY_STATE,
            Threading::{GetCurrentProcess, OpenProcessToken, SetProcessShutdownParameters},
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DEVICE_NOTIFY_CALLBACK, DestroyWindow, GetSystemMetrics, SC_MONITORPOWER, SM_SHUTTINGDOWN,
            SendMessageW, WINDOW_EX_STYLE, WM_SYSCOMMAND, WS_POPUP,
        },
    },
    core::{Owned, PCWSTR, PWSTR, Result, w},
};

use crate::{
    apps::last_input,
    registry,
    shell::{size, wait, with_com},
};

// Lock.

fn is_locked() -> bool {
    let (mut data, mut bytes) = (PWSTR::null(), 0);
    // SAFETY: Windows makes the data, says how long it is, and gets it back.
    unsafe {
        let session = WTS_CURRENT_SESSION;
        if WTSQuerySessionInformationW(None, session, WTSSessionInfoEx, &raw mut data, &raw mut bytes).is_err() {
            return false;
        }
        let is_whole = bytes >= size::<WTSINFOEXW>();
        let info = is_whole.then(|| data.0.cast::<WTSINFOEXW>().read_unaligned()).filter(|info| info.Level == 1);
        WTSFreeMemory(data.0.cast());
        info.is_some_and(|info| info.Data.WTSInfoExLevel1.SessionFlags.cast_unsigned() == WTS_SESSIONSTATE_LOCK)
    }
}

pub fn lock() -> ActionResult {
    // SAFETY: the call takes nothing. "Yes" only means that it has begun.
    let asked = unsafe { LockWorkStation() };
    if asked.is_ok() && wait(Duration::from_secs(2), is_locked) {
        return done("The PC is locked.");
    }
    // Some companies want it so, and so does who has no password.
    const POLICIES: &str = r"Software\Microsoft\Windows\CurrentVersion\Policies\System";
    if registry::number(HKEY_CURRENT_USER, POLICIES, "DisableLockWorkstation").is_some_and(|value| value != 0) {
        return not(ResultCode::NotSupported, "Locking is switched off on this PC by a rule of Windows.");
    }
    not(ResultCode::Failed, "Windows has not locked the PC. The user can press the Windows key and L.")
}

// The right to shut down, which sleeping needs too. A normal user has it, but it is switched off until somebody asks for it.

struct MayShutDown {
    token: Owned<HANDLE>,
    before: TOKEN_PRIVILEGES,
}

impl MayShutDown {
    fn take() -> Result<Self> {
        let mut token = HANDLE::default();
        let mut wanted = TOKEN_PRIVILEGES { PrivilegeCount: 1, ..Default::default() };
        wanted.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
        let (mut before, mut bytes) = (TOKEN_PRIVILEGES::default(), 0);
        // SAFETY: Windows writes only into the places given, whose size it is told. The handle is closed by its owner.
        unsafe {
            OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &raw mut token)?;
            let token = Owned::new(token);
            LookupPrivilegeValueW(None, SE_SHUTDOWN_NAME, &raw mut wanted.Privileges[0].Luid)?;
            let (old, room) = (Some(&raw mut before), size::<TOKEN_PRIVILEGES>());
            AdjustTokenPrivileges(*token, false, Some(&raw const wanted), room, old, Some(&raw mut bytes))?;
            // The call also succeeds when the user does not have the right at all.
            match GetLastError() {
                ERROR_NOT_ALL_ASSIGNED => Err(ERROR_ACCESS_DENIED.to_hresult().into()),
                _ => Ok(Self { token, before }),
            }
        }
    }
}

impl Drop for MayShutDown {
    fn drop(&mut self) {
        // Nothing stands in it when the right was switched on already.
        if self.before.PrivilegeCount > 0 {
            // SAFETY: the token is open, and it gets back exactly what it had.
            let _ = unsafe { AdjustTokenPrivileges(*self.token, false, Some(&raw const self.before), 0, None, None) };
        }
    }
}

fn no_right(what: &str) -> ActionResult {
    let why = format!("Windows does not let this account {what}. An administrator of the PC can allow it.");
    not(ResultCode::NeedsAdmin, why)
}

// Sleep.

/// How this PC sleeps.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sleeps {
    /// Everything but the memory goes off (S1 to S3).
    Deeply,
    /// The PC stays on a little, like a phone, and sleeps whenever its screen is off ("Modern Standby").
    WithItsScreen,
}

fn abilities() -> SYSTEM_POWER_CAPABILITIES {
    let mut abilities = SYSTEM_POWER_CAPABILITIES::default();
    // SAFETY: Windows writes only into the structure. If it cannot, that stays empty.
    unsafe { GetPwrCapabilities(&raw mut abilities) };
    abilities
}

fn way_to_sleep() -> Or<Sleeps> {
    let can = abilities();
    if can.SystemS1 || can.SystemS2 || can.SystemS3 {
        // Without the right, Windows says so only after the countdown.
        return MayShutDown::take().map(|_| Sleeps::Deeply).map_err(|_| no_right("put the PC to sleep"));
    }
    if can.AoAc {
        return Ok(Sleeps::WithItsScreen);
    }
    Err(not(ResultCode::NotSupported, "This PC cannot sleep. It can be locked or shut down instead."))
}

pub fn can_sleep() -> Or<()> {
    way_to_sleep().map(|_| ())
}

/// Returns when the PC is awake again, or at once if it did not sleep. The microphone and the loudspeaker have to be closed by now,
/// because they would keep a PC awake behind its dark screen.
pub fn sleep() -> Option<ActionResult> {
    match with_com(Duration::from_secs(4), way_to_sleep)? {
        Ok(Sleeps::Deeply) => while_awake(60, sleep_deeply),
        Ok(Sleeps::WithItsScreen) => Some(sleep_with_the_screen()),
        Err(result) => Some(result),
    }
}

/// Does something on a thread of its own, and waits for it at most for so many seconds in which the PC is awake. The time asleep does
/// not count, because it can be a whole night.
fn while_awake<T: Send + 'static>(seconds: u32, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tell, hear) = sync_channel(1);
    let work = move || {
        let _ = tell.send(work());
    };
    thread::Builder::new().name("windows".to_owned()).spawn(work).ok()?;
    (0..seconds).find_map(|_| hear.recv_timeout(Duration::from_secs(1)).ok())
}

fn sleep_deeply() -> ActionResult {
    let Ok(_right) = MayShutDown::take() else { return no_right("put the PC to sleep") };
    // Not hibernate, and leave everything on that wakes the PC, such as an alarm.
    // SAFETY: the call takes three switches. It returns when the PC is awake again.
    if unsafe { SetSuspendState(false, false, false) } {
        done("The PC has slept, and is awake again.")
    } else {
        not(ResultCode::Failed, "Windows has not put the PC to sleep. A program or a driver may keep it awake.")
    }
}

/// What Windows has said last about the screens: 0 is off, 1 is on, 2 is dimmed.
static SCREENS: AtomicU8 = AtomicU8::new(1);

unsafe extern "system" fn screens_have_changed(_: *const c_void, _: u32, setting: *const c_void) -> u32 {
    // SAFETY: Windows hands over a setting that is there until this returns, or nothing.
    if let Some(setting) = unsafe { setting.cast::<POWERBROADCAST_SETTING>().as_ref() } {
        SCREENS.store(setting.Data[0], SeqCst);
    }
    0
}

/// Hears of the screens for as long as it lives.
struct Listening(HPOWERNOTIFY);

impl Listening {
    fn start() -> Result<Self> {
        // The last time may have ended while the screen was still dark. Windows says at once how it is now, but on a thread of its own.
        SCREENS.store(1, SeqCst);
        let hear = DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(screens_have_changed), ..Default::default() };
        let (what, mut registration) = (GUID_CONSOLE_DISPLAY_STATE, std::ptr::null_mut());
        // SAFETY: the function above has the form that Windows wants and lives as long as the app. Windows copies the structure and
        // writes only the registration.
        unsafe {
            let to = HANDLE((&raw const hear).cast_mut().cast());
            PowerSettingRegisterNotification(&raw const what, DEVICE_NOTIFY_CALLBACK, to, &raw mut registration)
                .ok()?;
        }
        Ok(Self(HPOWERNOTIFY(registration as isize)))
    }
}

impl Drop for Listening {
    fn drop(&mut self) {
        // SAFETY: the registration was made above, and nobody uses it any more.
        let _ = unsafe { PowerSettingUnregisterNotification(self.0) };
    }
}

/// Switches all screens off. The usual call for sleeping would fail on such a PC, or even hibernate. Only one window hears of this, and
/// it is our own: if all did, some would answer late and switch the screens off again right after waking.
fn switch_off_the_screens() -> Result<()> {
    let (off, screens) = (WPARAM(SC_MONITORPOWER as usize), LPARAM(2));
    // SAFETY: the class belongs to Windows. The window lives and ends on this thread, and nobody ever sees it.
    unsafe {
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            PCWSTR::null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            None,
            None,
        )?;
        SendMessageW(window, WM_SYSCOMMAND, Some(off), Some(screens));
        DestroyWindow(window)
    }
}

fn sleep_with_the_screen() -> ActionResult {
    let is_dark = || SCREENS.load(SeqCst) == 0;
    let listening = Listening::start();
    let is_off = || with_com(Duration::from_secs(5), || switch_off_the_screens().is_ok()) == Some(true);
    if listening.is_err() || !is_off() || !wait(Duration::from_secs(5), is_dark) {
        return not(ResultCode::Failed, "The screen has stayed on, so the PC has not gone to sleep.");
    }
    // Whoever touches the PC wakes it. Both signs count, because one alone could get lost.
    let quiet = last_input();
    while is_dark() && last_input() == quiet {
        pause(Duration::from_millis(500));
    }
    done("The screen was off, so that the PC could sleep. It is on again now.")
}

// Shut down and restart.

/// Shuts down or restarts, and never forces a program. If all goes well, this does not come back, because the app ends with Windows.
pub fn shut_down(restart: bool) -> ActionResult {
    let what = if restart { "restart the PC" } else { "shut down the PC" };
    let Ok(right) = MayShutDown::take() else { return no_right(what) };
    // Windows asks one program after the other whether it can go, and ends each that agrees. This app agrees at once. So it wants to be
    // the last one, or it would be gone already when Word asks whether to save and the user then stays.
    // SAFETY: the call takes two numbers. 0x100 is the lowest that apps may use.
    let _ = unsafe { SetProcessShutdownParameters(0x100, 0) };
    let how = match (restart, abilities().Hiberboot) {
        (true, _) => SHUTDOWN_RESTART,
        // As the Start menu does it, if fast startup is switched on.
        (false, true) => SHUTDOWN_POWEROFF | SHUTDOWN_HYBRID,
        (false, false) => SHUTDOWN_POWEROFF,
    };
    // "Other (planned)" in the list of events. With 0, Windows would take it for a failure.
    let why = SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED;
    // Windows only waits by itself if it may force programs, so the seconds are 0. The countdown was before.
    // SAFETY: the call takes no text here, only numbers.
    let result = WIN32_ERROR(unsafe { InitiateShutdownW(PCWSTR::null(), PCWSTR::null(), 0, how, why) });
    drop(right);
    match result {
        ERROR_SUCCESS => watch(what),
        // Which of the two it is, Windows does not say.
        ERROR_SHUTDOWN_IN_PROGRESS => {
            not(ResultCode::Failed, "The PC is shutting down or restarting already, so Windows took nothing more.")
        }
        ERROR_SHUTDOWN_IS_SCHEDULED => {
            not(ResultCode::Failed, format!("Windows does not {what} now, because that is planned for later already."))
        }
        ERROR_SHUTDOWN_USERS_LOGGED_ON => not(
            ResultCode::Failed,
            "Somebody else is signed in on this PC and could lose something, so it stays on. They have to sign out first.",
        ),
        ERROR_ACCESS_DENIED => no_right(what),
        other => not(ResultCode::Failed, format!("Windows did not {what}.")).with("error", other.0),
    }
}

/// Looks what becomes of it, for at most a minute.
fn watch(what: &str) -> ActionResult {
    // SAFETY: the call takes a number and returns one.
    let is_ending = || unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) } != 0;
    if !wait(Duration::from_secs(15), is_ending) {
        let why =
            format!("Windows did not begin to {what}, so it is still on. The user can do it from the Start menu.");
        return not(ResultCode::Failed, why);
    }
    if wait(Duration::from_secs(60), || !is_ending()) {
        let why = "The PC stays on, because the user or a program has stopped it. Some programs may be closed already.";
        return not(ResultCode::Cancelled, why);
    }
    let why = "A program still holds it up, mostly because it asks whether to save. The user has to answer it, or go on with the \
               button that Windows shows.";
    not(ResultCode::WaitingForUser, why)
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use windows::Win32::UI::Input::KeyboardAndMouse::{INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT};

    use super::*;
    use crate::apps::{
        send,
        tests::{alone, desktop},
    };

    #[test]
    fn the_screen_goes_off_and_a_hand_brings_it_back() {
        let Some(_alone) = alone() else { return };
        let can = abilities();
        println!("S1 {}, S2 {}, S3 {}, Modern Standby {}", can.SystemS1, can.SystemS2, can.SystemS3, can.AoAc);
        // More than once, because the screen can take its time to go off.
        let hand = thread::spawn(|| {
            for _ in 0..3 {
                pause(Duration::from_secs(6));
                let moves = MOUSEINPUT { dx: 5, dy: 5, dwFlags: MOUSEEVENTF_MOVE, ..Default::default() };
                send(&[INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: moves } }]);
            }
        });
        let begin = Instant::now();
        let result = sleep_with_the_screen();
        println!("{} after {} ms", serde_json::to_string(&result).unwrap(), begin.elapsed().as_millis());
        assert!(begin.elapsed() < Duration::from_secs(20), "it ends when somebody touches the PC");
        hand.join().unwrap();
    }

    #[test]
    fn hears_of_the_screens_and_gives_the_right_back() {
        // What Windows says of the screens is kept in one place, so only one may listen at a time.
        let _desktop = desktop();
        assert!(Listening::start().is_ok());
        // Whether this account has the right is another question. Asking twice has to give the same.
        assert_eq!(MayShutDown::take().is_ok(), MayShutDown::take().is_ok());
        assert_eq!(while_awake(2, || 7), Some(7));
        assert_eq!(while_awake(1, || pause(Duration::from_secs(5))), None);
    }
}
