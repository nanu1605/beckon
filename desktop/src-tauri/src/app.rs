//! What the app knows and does. The pages, the shortcut and the connection to the server come together here.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use beckon_core::{
    api::Api,
    link::{Link, LinkCommand, LinkEvent, envelope},
    log::Log,
    session::{Account, Session},
    settings::Settings,
    shortcut::{Pressed, Shortcut, Verdict, judge},
    sign_in::{Failure, SignIn, Step, Ways},
};
use beckon_protocol::{
    identity::{SHORT_NAME, STAGING_API_HOST},
    protocol::{
        AppToServer, Character, DeviceInfo, DeviceKind, PROTOCOL_VERSION, Platform, ServerToApp, TextInputMessage,
    },
    short_name,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, async_runtime::spawn, ipc::Channel};
use tokio::sync::mpsc;

use crate::{
    hotkeys,
    surfaces::{MAIN, ORB_WINDOW, QUICK_BAR, Surfaces},
    tray,
    vault::CredentialManager,
    win,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Which build this is. Missing if somebody has built it by hand.
const BUILD: Option<&str> = option_env!("APP_BUILD");
/// The version of the specification (docs/) that this app follows.
const SPECIFICATION: &str = "1.1";
const OFFLINE: &str = "I'm offline. I'll be back when the connection returns.";
const SIGNED_OUT: &str =
    concat!("You were signed out on this PC. ", short_name!(), " may be in use on another one now.");
const LONGEST_TEXT: usize = 4_000;
const NUDGE: Duration = Duration::from_secs(20);

/// Who is signed in, for the pages.
#[derive(Clone, PartialEq, Serialize)]
pub struct Person {
    email: String,
    character: &'static str,
}

impl From<Account> for Person {
    fn from(account: Account) -> Self {
        Self {
            email: account.email,
            character: if account.character == Character::Vesper { "vesper" } else { "sterling" },
        }
    }
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Talk {
    keys: Vec<String>,
    /// Why the shortcut does not work.
    problem: Option<String>,
}

/// Everything that the pages show. They get it anew whenever something changes.
#[derive(Clone, PartialEq, Serialize)]
pub struct View {
    account: Option<Person>,
    online: bool,
    talk: Talk,
    /// Whether the main window may let the desktop shine through (13.3).
    glass: bool,
    /// Why the user has to sign in again.
    signed_out: Option<&'static str>,
    /// A few words beside the orb.
    nudge: Option<String>,
    version: String,
}

/// What the app tells its pages by itself.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AppEvent {
    State {
        state: View,
    },
    /// The quick bar has just opened, and its answer can be this high.
    Opened {
        longest_answer: f64,
    },
    Closed,
    Answer {
        text: String,
    },
}

/// What the recorder has to know about the keys that were pressed.
#[derive(Serialize)]
pub struct Checked {
    saved: Option<String>,
    keys: Vec<String>,
    verdict: Verdict,
}

pub struct App {
    pub surfaces: Surfaces,
    pub settings: Settings,
    pub log: Log,
    handle: AppHandle,
    session: Session,
    sign_in: SignIn,
    view: Mutex<View>,
    watchers: Mutex<HashMap<String, Channel<AppEvent>>>,
    link: Mutex<Option<mpsc::Sender<LinkCommand>>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("no other thread has failed with the state of the app")
}

impl App {
    /// Has to be called on the main thread, because the shortcuts live there.
    pub fn new(handle: &AppHandle) -> tauri::Result<Self> {
        let folder = handle.path().app_local_data_dir()?;
        let (settings, log) = (Settings::open(&folder), Log::open(&folder));
        // Test versions use the test server until the product is live (Phase 6).
        let api = Api::new(&format!("https://{STAGING_API_HOST}"));
        let session = Session::open(api.clone(), Arc::new(CredentialManager));
        let device = DeviceInfo {
            installation: settings.installation(),
            kind: DeviceKind::Pc,
            platform: Platform::Windows,
            name: win::computer_name(),
            app_version: VERSION.to_owned(),
        };
        let talk = settings.get("talk").and_then(|saved| Shortcut::parse(&saved)).unwrap_or_else(hotkeys::standard);
        let view = View {
            account: None,
            online: true,
            talk: Talk { keys: talk.labels(), problem: None },
            glass: !win::no_glass(),
            signed_out: None,
            nudge: None,
            version: format!(
                "{SHORT_NAME} {VERSION}{}, protocol {PROTOCOL_VERSION}, specification {SPECIFICATION}",
                BUILD.map(|build| format!(", build {build}")).unwrap_or_default()
            ),
        };
        hotkeys::prepare(handle, talk);
        Ok(Self {
            surfaces: Surfaces::new(handle),
            settings,
            log,
            handle: handle.clone(),
            sign_in: SignIn::new(api, session.clone(), device),
            session,
            view: Mutex::new(view),
            watchers: Mutex::default(),
            link: Mutex::default(),
        })
    }

    /// Shows what there is to show at the start.
    pub async fn start(&self) {
        if let Some(account) = self.session.account().await {
            self.enter(account).await;
        }
        self.surfaces.open_main();
    }

    // The pages.

    /// A page has loaded and wants to know what happens from now on.
    pub fn watch(&self, page: &str, channel: Channel<AppEvent>) {
        let _ = channel.send(AppEvent::State { state: locked(&self.view).clone() });
        locked(&self.watchers).insert(page.to_owned(), channel);
        match page {
            ORB_WINDOW => self.surfaces.place_orb(),
            QUICK_BAR => self.surfaces.tell_whether_bar_is_open(),
            _ => {}
        }
    }

    /// Has to be called on the main thread.
    pub fn page_is_gone(&self, page: &str) {
        locked(&self.watchers).remove(page);
        // A page that is closed while it records a shortcut says nothing more.
        if page == MAIN {
            self.record_shortcut(false);
        }
    }

    pub fn tell(&self, page: &str, event: AppEvent) {
        if let Some(channel) = locked(&self.watchers).get(page) {
            let _ = channel.send(event);
        }
    }

    /// Changes what the pages show, and tells all of them.
    fn change(&self, change: impl FnOnce(&mut View)) {
        let state = {
            let mut view = locked(&self.view);
            let before = view.clone();
            change(&mut view);
            if *view == before {
                return;
            }
            view.clone()
        };
        for channel in locked(&self.watchers).values() {
            let _ = channel.send(AppEvent::State { state: state.clone() });
        }
    }

    // Signing in and out.

    pub async fn ways(&self) -> Result<Ways, String> {
        self.sign_in.ways().await.map_err(|failure| self.failed(failure))
    }

    pub async fn google(&self) -> Result<Step, String> {
        let step = self.sign_in.google(win::open_in_browser).await;
        // The user is in the browser now, and wants to come back. After five minutes without an answer, nobody does.
        if !matches!(&step, Err(failure) if failure.code == "too_long") {
            self.surfaces.open_main();
        }
        self.follow(step).await
    }

    pub fn reopen_browser(&self) {
        if let Some(page) = self.sign_in.page() {
            win::open_in_browser(&page);
        }
    }

    pub fn cancel_sign_in(&self) {
        self.sign_in.cancel();
    }

    pub async fn send_code(&self, email: &str) -> Result<i64, String> {
        self.sign_in.send_code(email).await.map_err(|failure| self.failed(failure))
    }

    pub async fn code(&self, code: &str) -> Result<Step, String> {
        let step = self.sign_in.code(code).await;
        self.follow(step).await
    }

    pub async fn move_here(&self) -> Result<Step, String> {
        let step = self.sign_in.move_here().await;
        self.follow(step).await
    }

    async fn follow(&self, step: Result<Step, Failure>) -> Result<Step, String> {
        let step = step.map_err(|failure| self.failed(failure))?;
        if step == Step::Done
            && let Some(account) = self.session.account().await
        {
            self.log.event("sign_in.done");
            self.enter(account).await;
        }
        Ok(step)
    }

    fn failed(&self, Failure { message, code }: Failure) -> String {
        self.log.event_with("sign_in.failed", &code);
        message
    }

    /// Somebody is signed in: the orb and the quick bar come, the shortcut works, and the connection is made.
    async fn enter(&self, account: Account) {
        self.change(|view| {
            view.account = Some(account.into());
            view.signed_out = None;
            view.online = true;
        });
        if self.surfaces.create_small().is_err() {
            self.log.event("window.small_failed");
        }
        self.listen_for_the_shortcut();

        let (link, tell, mut events) = Link::new(self.session.clone(), VERSION);
        let in_use = tell.downgrade();
        *locked(&self.link) = Some(tell);
        spawn(link.run());
        let handle = self.handle.clone();
        spawn(async move {
            while let Some(event) = events.recv().await {
                // A connection can take a while to notice that its user has signed out. By then, somebody may be signed in
                // again, and it must not say that the app is offline.
                if in_use.upgrade().is_none() {
                    break;
                }
                handle.state::<Self>().hear(event).await;
            }
        });
    }

    /// Nobody is signed in any more.
    fn leave(&self, because: Option<&'static str>) {
        // Without anybody who could tell it something, the connection ends.
        locked(&self.link).take();
        let _ = self.handle.run_on_main_thread(hotkeys::rest);
        self.surfaces.remove_small();
        self.change(|view| {
            view.account = None;
            view.nudge = None;
            view.signed_out = because;
        });
    }

    pub async fn sign_out(&self) {
        self.leave(None);
        self.session.end().await;
        self.log.event("sign_in.ended");
    }

    // The connection.

    async fn hear(&self, event: LinkEvent) {
        match event {
            LinkEvent::Online(welcome) => {
                let account = self.session.update(&welcome.user).await;
                self.change(|view| {
                    view.online = true;
                    if let Some(account) = account {
                        view.account = Some(account.into());
                    }
                });
                tray::set_online(&self.handle, true);
                self.log.event("link.online");
            }
            LinkEvent::Offline => {
                self.change(|view| view.online = false);
                tray::set_online(&self.handle, false);
                self.log.event("link.offline");
            }
            LinkEvent::SignedOut => {
                self.leave(Some(SIGNED_OUT));
                self.log.event("link.signed_out");
                self.surfaces.open_main();
            }
            LinkEvent::Message(message) => match *message {
                ServerToApp::AnswerPanel(answer) => self.tell(QUICK_BAR, AppEvent::Answer { text: answer.text }),
                ServerToApp::Notice(notice) => self.tell(QUICK_BAR, AppEvent::Answer { text: notice.text }),
                _ => {}
            },
        }
    }

    fn send(&self, command: LinkCommand) -> bool {
        locked(&self.link).as_ref().is_some_and(|link| link.try_send(command).is_ok())
    }

    /// Sends what the user has typed.
    pub fn ask(&self, text: &str) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > LONGEST_TEXT {
            return Err("This is too long. Say it in fewer words.".to_owned());
        }
        let (id, v, ts) = envelope();
        let typed = AppToServer::TextInput(TextInputMessage { id, v, ts, session_id: None, text: text.to_owned() });
        let online = locked(&self.view).online;
        if online && self.send(LinkCommand::Send(Box::new(typed))) { Ok(()) } else { Err(OFFLINE.to_owned()) }
    }

    /// The PC has woken up, so the old connection is worth nothing.
    pub fn awake(&self) {
        self.send(LinkCommand::TryNow);
    }

    // The shortcut.

    fn listen_for_the_shortcut(&self) {
        let handle = self.handle.clone();
        let _ = self.handle.run_on_main_thread(move || {
            let problem = hotkeys::listen().err();
            let app = handle.state::<Self>();
            app.change(|view| view.talk.problem.clone_from(&problem));
            if let Some(problem) = problem {
                app.log.event("shortcut.taken");
                app.nudge(problem);
            }
        });
    }

    /// Says a few words beside the orb for a short while (13.1).
    fn nudge(&self, text: String) {
        self.change(|view| view.nudge = Some(text));
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            if app.surfaces.create_nudge().is_err() {
                app.log.event("window.nudge_failed");
            }
            tokio::time::sleep(NUDGE).await;
            app.end_nudge();
        });
    }

    pub fn end_nudge(&self) {
        self.change(|view| view.nudge = None);
        self.surfaces.remove_nudge();
    }

    /// While a new shortcut is recorded, the present one sleeps. Has to be called on the main thread.
    pub fn record_shortcut(&self, on: bool) {
        let problem = hotkeys::record(on).err();
        if !on {
            self.change(|view| view.talk.problem = problem);
        }
    }

    /// Judges the keys that were pressed in the recorder. Has to be called on the main thread.
    pub fn check_shortcut(&self, pressed: &Pressed) -> Checked {
        let Some(shortcut) = pressed.shortcut() else {
            let unknown = || Verdict::Refused("This key can't be used. Choose another one.".to_owned());
            let verdict = if pressed.is_unknown() { unknown() } else { Verdict::Good };
            return Checked { saved: None, keys: pressed.modifiers(), verdict };
        };
        let verdict = match judge(&shortcut) {
            refused @ Verdict::Refused(_) => refused,
            other => hotkeys::try_out(&shortcut).map_or_else(Verdict::Refused, |()| other),
        };
        Checked { saved: Some(shortcut.saved()), keys: shortcut.labels(), verdict }
    }

    /// Uses a new shortcut for Talk from now on. Has to be called on the main thread.
    pub fn save_talk_shortcut(&self, saved: &str) -> Result<(), String> {
        let shortcut = Shortcut::parse(saved).ok_or("Choose another shortcut.")?;
        if let Verdict::Refused(why) = judge(&shortcut) {
            return Err(why);
        }
        hotkeys::change(shortcut.clone())?;
        self.settings.set("talk", &shortcut.saved());
        self.change(|view| view.talk = Talk { keys: shortcut.labels(), problem: None });
        self.end_nudge();
        self.log.event("shortcut.changed");
        Ok(())
    }

    /// The screens, the taskbar or the colours of Windows have changed. Has to be called on the main thread.
    pub fn desktop_has_changed(&self) {
        self.surfaces.place_orb();
        tray::refresh(&self.handle);
        self.change(|view| view.glass = !win::no_glass());
    }

    pub fn open_main(&self) {
        self.end_nudge();
        self.surfaces.open_main();
    }

    pub fn close_main(&self) {
        self.surfaces.close_main();
        self.page_is_gone(MAIN);
    }
}
