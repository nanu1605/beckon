//! Notifications of Windows, for reminders and timers (action 30).
//!
//! A click always comes the same way: Windows calls `Activate` below, in this app if it runs, and otherwise in a new one that it
//! starts with `STARTED_BY_A_CLICK`. So it also comes from the notification centre, and long after the notification was shown.
//! The event `Activated` of a notification must not be used beside it: Windows would then tell only the event, and only to the
//! run of the app that has shown the notification.
//!
//! `app` is the id of this app, `beckon_protocol::identity::APP_ID`. The installer gives the same one to the shortcut in the Start
//! menu.

use std::{
    ffi::{OsStr, OsString, c_void},
    path::Path,
    ptr::null_mut,
    sync::mpsc::{Sender, channel, sync_channel},
    thread,
    time::Duration,
};

use beckon_protocol::identity::SHORT_NAME;
use windows::{
    Data::Xml::Dom::XmlDocument,
    UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager, ToastNotificationMode},
    Win32::{
        Foundation::{
            CLASS_E_NOAGGREGATION, ERROR_FILE_NOT_FOUND, ERROR_TIMEOUT, WPN_E_NOTIFICATION_DISABLED,
            WPN_E_NOTIFICATION_HIDDEN,
        },
        System::{
            Com::{
                CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, CoInitializeEx, CoRegisterClassObject, CoRevokeClassObject,
                CoUninitialize, IClassFactory, IClassFactory_Impl, REGCLS_MULTIPLEUSE,
            },
            Registry::{HKEY_CURRENT_USER, REG_SZ, RegDeleteTreeW, RegSetKeyValueW},
        },
        UI::{
            Notifications::{
                INotificationActivationCallback, INotificationActivationCallback_Impl, NOTIFICATION_USER_INPUT_DATA,
            },
            Shell::{QUNS_ACCEPTS_NOTIFICATIONS, SHQueryUserNotificationState},
        },
    },
    core::{BOOL, GUID, HSTRING, IUnknown, Interface, PCWSTR, Ref, Result, implement},
};

pub use crate::letters::{Click, Toast};
use crate::{
    letters,
    shell::{keep_com, with_com},
};

/// With this, Windows starts the app for a click. Then it must not greet or open a window by itself.
pub const STARTED_BY_A_CLICK: &str = "-ToastActivated";

/// Made once for this app, and never changed: it stands in the registry of every user.
const CLICKS: GUID = GUID::from_u128(0x7d0c_3a56_91be_4f0e_a2c4_5b8e_6f13_d702);
/// Without a group, a notification of an app like this one cannot be removed again.
const REMINDERS: &str = "reminders";
const REMARKS: &str = "remarks";
/// Windows takes no longer name for a notification.
const LONGEST_NAME: usize = 64;
/// The service of Windows behind all this has been seen to hang.
const PATIENCE: Duration = Duration::from_secs(5);

/// Tells Windows who sends the notifications, and which program to start for a click. `picture` is a PNG file. To be called at
/// every start, so that it is right again when the app has moved.
pub fn introduce(app: &str, program: &Path, picture: &Path) -> Result<()> {
    let (about, clicks) = keys(app);
    let mut start = OsString::from("\"");
    start.push(program);
    start.push(format!("\" {STARTED_BY_A_CLICK}"));
    set(&about, "DisplayName", OsStr::new(SHORT_NAME))?;
    set(&about, "IconUri", picture.as_os_str())?;
    set(&format!("{clicks}\\LocalServer32"), "", &start)?;
    // Only now, because from here on Windows looks for the program.
    set(&about, "CustomActivator", OsStr::new(&format!("{{{CLICKS:?}}}")))
}

/// Where Windows looks for the app, and for the program that hears its clicks. Both are in the user's own part of the registry.
fn keys(app: &str) -> (String, String) {
    (format!("Software\\Classes\\AppUserModelId\\{app}"), format!("Software\\Classes\\CLSID\\{{{CLICKS:?}}}"))
}

fn set(key: &str, name: &str, value: &OsStr) -> Result<()> {
    let (key, name, value) = (HSTRING::from(key), HSTRING::from(name), HSTRING::from(value));
    let size = u32::try_from((value.len() + 1) * 2).unwrap_or_default();
    // SAFETY: Windows reads `size` bytes: the text and the zero after it.
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, &name, REG_SZ.0, Some(value.as_ptr().cast()), size) }.ok()
}

/// Takes everything back: what is still shown, and what `introduce` has written. For the uninstaller.
pub fn forget(app: &str) -> Result<()> {
    let name = HSTRING::from(app);
    // If Windows knows of none, there is nothing to take away.
    let _ = ask(move || ToastNotificationManager::History()?.ClearWithId(&name));
    let (about, clicks) = keys(app);
    [about, clicks].iter().try_for_each(|key| {
        // SAFETY: Windows only reads the name. The key belongs to this app alone.
        let gone = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(key)) };
        if gone == ERROR_FILE_NOT_FOUND { Ok(()) } else { gone.ok() }
    })
}

/// Asks the service of Windows on a thread of its own. After the limit, nobody knows whether it was done.
fn ask(work: impl FnOnce() -> Result<()> + Send + 'static) -> Result<()> {
    keep_com();
    // The error itself belongs to the thread that made it, so only its number comes back.
    Ok(with_com(PATIENCE, move || work().map_err(|error| error.code())).ok_or(ERROR_TIMEOUT)??)
}

/// Only letters and digits, because Windows knows an error for names with anything else.
fn name_of(id: &str) -> HSTRING {
    let plain: String = id.chars().filter(char::is_ascii_alphanumeric).take(LONGEST_NAME).collect();
    HSTRING::from(plain)
}

/// Shows a reminder, which stays on the screen until the user answers it or sends it away. An error means that they do not see
/// it, for example because they have switched off the notifications of this app. It can take a moment.
pub fn show(app: &str, toast: &Toast) -> Result<()> {
    send(app, letters::reminder(toast), name_of(&toast.id), REMINDERS)
}

/// Shows one line without a sound, which goes by itself. For what the user would otherwise see only by a movement on the screen.
/// An error means that they do not see it now.
pub(crate) fn remark(app: &str, text: &str) -> Result<()> {
    send(app, letters::remark(text), HSTRING::from("remark"), REMARKS)
}

/// Whether Windows lets nothing pop up at the moment, because a film or a presentation fills the screen, or the user does not
/// want to be disturbed. What comes now goes to the notification centre unseen. Only Windows 11 tells the second one.
fn is_quiet() -> bool {
    // SAFETY: the call takes nothing and returns a number.
    let state = unsafe { SHQueryUserNotificationState() };
    let mode = ToastNotificationManager::GetDefault().and_then(|notifications| notifications.NotificationMode());
    state.is_ok_and(|state| state != QUNS_ACCEPTS_NOTIFICATIONS)
        || mode.is_ok_and(|mode| mode != ToastNotificationMode::Unrestricted)
}

fn send(app: &str, content: String, name: HSTRING, group: &'static str) -> Result<()> {
    let app = HSTRING::from(app);
    ask(move || {
        // A reminder can wait in the notification centre, but a remark is only of use at this moment.
        if group == REMARKS && is_quiet() {
            return Err(WPN_E_NOTIFICATION_HIDDEN.into());
        }
        let document = XmlDocument::new()?;
        document.LoadXml(&HSTRING::from(content))?;
        let toast = ToastNotification::CreateToastNotification(&document)?;
        toast.SetTag(&name)?;
        toast.SetGroup(&HSTRING::from(group))?;
        let windows = ToastNotificationManager::CreateToastNotifierWithId(&app)?;
        // Windows takes a notification also when it will not show it. For an app that is new to it, it may know nothing yet.
        if windows.Setting().is_ok_and(|setting| setting != NotificationSetting::Enabled) {
            return Err(WPN_E_NOTIFICATION_DISABLED.into());
        }
        windows.Show(&toast)
    })
}

/// Takes a reminder off the screen and out of the notification centre, because it has been answered elsewhere.
pub fn remove(app: &str, id: &str) -> Result<()> {
    let (app, name) = (HSTRING::from(app), name_of(id));
    ask(move || ToastNotificationManager::History()?.RemoveGroupedTagWithId(&name, &HSTRING::from(REMINDERS), &app))
}

/// Hears the clicks until this is dropped.
pub struct Listening {
    _stays: Sender<()>,
}

/// Calls `hear` with the id of the reminder for every click, on a thread of its own. To be called as early as possible: if Windows
/// has started the app for a click, it is waiting for this.
pub fn listen(hear: impl Fn(String, Click) + Send + 'static) -> Result<Listening> {
    let (stays, end) = channel::<()>();
    let (tell, ready) = sync_channel(1);
    let (clicks, clicked) = channel();
    thread::Builder::new().name("toasts".to_owned()).spawn(move || {
        // SAFETY: this thread has just begun, and it ends what it has begun.
        if let Err(error) = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
            let _ = tell.send(Err(error.code()));
            return;
        }
        let factory: IClassFactory = Clicks(clicks).into();
        // SAFETY: the object lives until Windows has given it back. It is gone before COM ends on this thread.
        unsafe {
            match CoRegisterClassObject(&CLICKS, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE) {
                Ok(registered) => {
                    let _ = tell.send(Ok(()));
                    // Nobody ever sends anything. It is over when the other side is gone.
                    let _ = end.recv();
                    let _ = CoRevokeClassObject(registered);
                }
                Err(error) => {
                    let _ = tell.send(Err(error.code()));
                }
            }
            drop(factory);
            CoUninitialize();
        }
    })?;
    // Windows waits for the answer to a click, so what follows from it happens elsewhere.
    thread::Builder::new()
        .name("clicks".to_owned())
        .spawn(move || clicked.into_iter().for_each(|(id, click)| hear(id, click)))?;
    ready.recv_timeout(PATIENCE).map_err(|_| ERROR_TIMEOUT)??;
    Ok(Listening { _stays: stays })
}

/// What Windows makes for a click.
#[implement(INotificationActivationCallback)]
struct Clicked(Sender<(String, Click)>);

impl INotificationActivationCallback_Impl for Clicked_Impl {
    fn Activate(
        &self,
        _app: &PCWSTR,
        arguments: &PCWSTR,
        _inputs: *const NOTIFICATION_USER_INPUT_DATA,
        _count: u32,
    ) -> Result<()> {
        // SAFETY: Windows gives a text that ends with a zero and lives until this returns, or nothing.
        let arguments = if arguments.is_null() { String::new() } else { unsafe { arguments.to_string() }? };
        if let Some(click) = letters::clicked(&arguments) {
            let _ = self.0.send(click);
        }
        Ok(())
    }
}

#[implement(IClassFactory)]
struct Clicks(Sender<(String, Click)>);

impl IClassFactory_Impl for Clicks_Impl {
    fn CreateInstance(&self, outer: Ref<IUnknown>, wanted: *const GUID, made: *mut *mut c_void) -> Result<()> {
        // SAFETY: COM gives the name of what it wants, and a place for the answer, which has to be empty after a failure.
        unsafe {
            made.write(null_mut());
            if outer.is_some() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let clicked: INotificationActivationCallback = Clicked(self.0.clone()).into();
            clicked.query(wanted, made).ok()
        }
    }

    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}
