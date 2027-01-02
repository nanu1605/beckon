//! What the app knows and does. The pages, the shortcut and the connection to the server come together here.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard, OnceLock,
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
    },
    time::Duration,
};

use beckon_core::{
    act::{
        hands::{Card, Order, Shown},
        history::Line,
        remind::Reminders,
        rules::{self, Rules},
        when::FileTime,
    },
    api::Api,
    link::{Link, LinkCommand, LinkEvent, clock_is_right, envelope},
    log::Log,
    nudges::{Hint, Nudges},
    preferences::{Change, Preferences},
    session::{Account, Session},
    settings::Settings,
    shortcut::{Pressed, Shortcut, Verdict, judge},
    sign_in::{Failure, SignIn, Step, Ways},
    talk::{self, Event, Mode, Talk},
    tasks::{Outcome, Task, Tasks},
    version::is_older,
};
use beckon_pc::{
    system::{self, with_windows},
    toast::Listening as Clicks,
};
use beckon_protocol::{
    identity::{SHORT_NAME, STAGING_API_HOST},
    protocol::{
        AppToServer, Character, DeviceInfo, DeviceKind, GreetingMode, NoticeKind, PROTOCOL_VERSION, PcStatusMessage,
        PersonalChangedWhat, Plan, PlanId, Platform, ReminderAnswerMessage, ServerToApp, Suggestion, TextInputMessage,
        Usage, WebSource, WelcomeMessage,
    },
    short_name,
};
use beckon_sound::{Chosen, Sound};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, async_runtime::spawn, ipc::Channel};
use tokio::{
    sync::{Notify, mpsc},
    time::Instant,
};

use crate::{
    act::Doing,
    hotkeys::{self, Each, Name},
    surfaces::{CARD, MAIN, ORB_WINDOW, QUICK_BAR, Surfaces},
    talker::Talker,
    tray,
    vault::CredentialManager,
    win,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Which build this is. Missing if somebody has built it by hand.
const BUILD: Option<&str> = option_env!("APP_BUILD");
/// The version of the specification (docs/) that this app follows.
const SPECIFICATION: &str = "1.1";
pub const OFFLINE: &str = "I'm offline. I'll be back when the connection returns.";
const SIGNED_OUT: &str =
    concat!("You were signed out on this PC. ", short_name!(), " may be in use on another one now.");
const LONGEST_TEXT: usize = 4_000;
const NUDGE: Duration = Duration::from_secs(20);
/// Where the app remembers that the user has switched the microphone off.
const MUTED: &str = "muted";
/// The app starts again by itself. It is `WITH_ITS_WINDOW` if the main window was open.
const AGAIN: &str = "starts_again";
const WITH_ITS_WINDOW: &str = "with_its_window";

/// Who is signed in, for the pages.
#[derive(Clone, PartialEq, Serialize)]
pub struct Person {
    email: String,
    character: &'static str,
}

impl Person {
    pub fn email(&self) -> &str {
        &self.email
    }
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
pub struct Keys {
    keys: Vec<String>,
    /// Why the shortcut does not work.
    problem: Option<String>,
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Shortcuts {
    talk: Keys,
    mute: Keys,
    stop: Keys,
}

impl Shortcuts {
    fn new(chosen: &Each<Shortcut>) -> Self {
        let [talk, mute, stop] = chosen.each_ref().map(|shortcut| Keys { keys: shortcut.labels(), problem: None });
        Self { talk, mute, stop }
    }

    fn each(&mut self) -> Each<&mut Keys> {
        [&mut self.talk, &mut self.mute, &mut self.stop]
    }

    fn note(&mut self, problems: Each<Option<String>>) {
        for (keys, problem) in self.each().into_iter().zip(problems) {
            keys.problem = problem;
        }
    }
}

/// Voice minutes: what is left today, and what the plan gives for a day (8.9).
#[derive(Clone, PartialEq, Serialize)]
pub struct Minutes {
    left: i64,
    of: i64,
}

impl Minutes {
    fn left(usage: &Usage) -> i64 {
        // As long as anything is left, it is not nothing.
        usage.voice_seconds_left_today.max(0).unsigned_abs().div_ceil(60).cast_signed()
    }
}

/// The pages of the main window (13.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Page {
    Talk,
    Activity,
    Memory,
    Routines,
    Reminders,
    Research,
    Settings,
}

/// The groups of the settings (13.6). What can't do anything yet comes with its phase.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    Assistant,
    Voice,
    Shortcuts,
    Greeting,
    Appearance,
    Nudges,
    Game,
    Permissions,
    Folders,
    Email,
    Plan,
    Privacy,
    General,
}

/// What is wrong, for as long as it is (13.13). Being offline is not one of these.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Wrong {
    Microphone,
    PlanEnded,
    MinutesUsedUp,
    VoiceDown,
    UpdateRequired,
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Trouble {
    pub kind: Wrong,
    pub text: String,
    pub help: Option<Help>,
}

/// Everything that the pages show. They get it anew whenever something changes.
#[derive(Clone, PartialEq, Serialize)]
#[expect(clippy::struct_excessive_bools, reason = "each of them is something else that the pages show")]
pub struct View {
    pub account: Option<Person>,
    pub online: bool,
    /// Whether the assistant can talk. Without that, one can only type.
    pub can_talk: bool,
    pub talking: talk::View,
    shortcuts: Shortcuts,
    pub preferences: Preferences,
    /// What the user has always allowed, and the folders.
    pub rules: Rules,
    pub page: Page,
    /// The part of the settings that is open.
    pub group: Group,
    /// False until the user has gone through the first run on this PC (13.5).
    pub set_up: bool,
    pub plan: Option<Plan>,
    /// What waits for the user, beside the orb.
    pub card: Option<Card>,
    /// The longer task that one sees, on the same card and in the main window.
    pub task: Option<Task>,
    /// The assistant looks at the screen now.
    pub looking: bool,
    /// What the last answer is about: files that were found, and the pages from which it comes.
    pub found: Vec<Shown>,
    pub sources: Vec<WebSource>,
    /// What the user may want next, at most two.
    suggestions: Vec<Suggestion>,
    minutes: Option<Minutes>,
    /// Whether the main window may let the desktop shine through (13.3).
    pub glass: bool,
    /// Nothing may move (13.12).
    pub calm: bool,
    /// A game or something like it fills the screen (13.7).
    pub game: bool,
    /// Another window lies over the whole main window, or Windows is locked. Then nobody sees what is drawn (13.10).
    pub covered: bool,
    locked: bool,
    /// Whether a graphics card draws. Without one, half of the pictures have to be enough (13.10).
    graphics: bool,
    /// Why the user has to sign in again.
    signed_out: Option<&'static str>,
    /// A few words beside the orb.
    pub nudge: Option<String>,
    /// If they say what has come of a task: what one can do with it there.
    pub outcome: Option<Outcome>,
    /// If they offer something (13.8).
    pub hint: Option<Hint>,
    /// How many kinds of these the user never wants to see again.
    pub hints_off: usize,
    pub trouble: Option<Trouble>,
    /// Whose sample is being heard, and whether the microphone is being tried, both in the first run.
    pub sample: Option<Character>,
    pub tries_microphone: bool,
    version: String,
}

impl Trouble {
    /// What the server says about the plan and about this version.
    fn at_the_server(plan: &Plan, at_least: &str) -> Option<Self> {
        let trouble = |kind, text: &str| Some(Self { kind, text: text.to_owned(), help: None });
        if is_older(VERSION, at_least) {
            return trouble(Wrong::UpdateRequired, "This version is out of date. Install the new one to carry on.");
        }
        if plan.id == PlanId::None {
            return trouble(Wrong::PlanEnded, "Your plan has ended. Choose a plan to carry on.");
        }
        None
    }
}

impl View {
    /// Whether there is something for the card beside the orb (13.2).
    pub fn has_a_card(&self) -> bool {
        // Over a game, a task is only to be seen if it can't go on without the user (13.7).
        let is_seen = |task: &Task| !task.closed && (!self.game || task.needs_the_user());
        self.card.is_some() || self.task.as_ref().is_some_and(is_seen)
    }
}

/// What the app tells its pages by itself.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AppEvent {
    State {
        state: Box<View>,
    },
    /// The quick bar has just opened, and its answer can be this high.
    Opened {
        longest_answer: f64,
    },
    Closed,
    /// The orb shows once that it is there, because a greeting would disturb now (7.4).
    Pulse,
    /// The answer to something typed, or something that the user should know.
    Answer {
        text: String,
        help: Option<Help>,
    },
    /// How loud it is now, from 0 to 1.
    Level {
        level: f32,
    },
    /// Something was done just now, for the page "Activity".
    Activity {
        line: Box<Line>,
    },
    /// One of the user's own lists has changed.
    Personal {
        what: PersonalChangedWhat,
    },
}

/// What a button under a message can do.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Help {
    /// Opens the privacy settings of Windows.
    Privacy,
    /// These open the part of our own settings where one can do something about it.
    Microphone,
    Folders,
    Shortcuts,
}

/// What the recorder has to know about the keys that were pressed.
#[derive(Serialize)]
pub struct Checked {
    saved: Option<String>,
    keys: Vec<String>,
    verdict: Verdict,
}

/// What the assistant says by itself, beside the orb.
#[derive(Default)]
struct Greeting {
    /// The number of the bubble that shows it.
    bubble: u32,
    /// Its words, as long as another message stands there.
    waits: Option<String>,
}

pub struct App {
    pub surfaces: Surfaces,
    pub settings: Settings,
    pub log: Log,
    /// Where this app keeps its files.
    pub folder: PathBuf,
    pub handle: AppHandle,
    pub session: Session,
    sign_in: SignIn,
    pub view: Mutex<View>,
    watchers: Mutex<HashMap<String, Channel<AppEvent>>>,
    link: Mutex<Option<mpsc::Sender<LinkCommand>>>,
    /// What happens in the conversation goes in here.
    talk: mpsc::UnboundedSender<Event>,
    pub sound: Sound,
    /// Counts the bubbles, so that the end of one does not end the next.
    bubbles: AtomicU32,
    greeting: Mutex<Greeting>,
    /// The orb is to pulse as soon as its page is there.
    pulses: AtomicBool,
    /// Whether Windows is locked.
    pub locked: AtomicBool,
    /// The user has not allowed the microphone, and the app waits for that.
    waits: AtomicBool,
    /// What was typed last was typed in the main window.
    asked_in_main: AtomicBool,
    /// When the app has started. All times in a conversation count from here.
    pub start: Instant,
    /// What does something on this PC (`act.rs`).
    pub doing: OnceLock<Doing>,
    pub reminders: Mutex<Reminders>,
    /// The time by the clock of the PC when it was looked at last, and by a clock that nobody can set.
    pub looked_at_the_clock: Mutex<Option<(FileTime, Instant)>>,
    /// The next reminder may be another one now.
    pub rings: Notify,
    pub tasks: Mutex<Tasks>,
    /// Another one may be seen now, or for another time.
    pub task_changes: Notify,
    /// The name of the app in front, as the server knows it.
    front: Mutex<Option<String>>,
    /// How large a picture of the screen may be, on an ordinary screen and on a very wide one.
    pub picture_sides: Mutex<(u32, u32)>,
    /// Hears the clicks on notifications as long as it is there.
    pub clicks: Mutex<Option<Clicks>>,
    /// Clicks on notifications that the server has not heard of yet, because there was no connection.
    pub unsent: Mutex<Vec<ReminderAnswerMessage>>,
    /// How many actions are being done right now, and whether the app is to end after them.
    pub busy: AtomicU32,
    pub ends: AtomicBool,
    /// Windows wanted to shut down in the middle of an action, and waits for its end.
    pub windows_waits: AtomicBool,
    /// The app is about to start again by itself.
    starts_again: AtomicBool,
    pub nudges: Mutex<Nudges>,
    /// Something happens, or has happened at this time. The orb stays for a while after it (13.2).
    pub happened_at: Mutex<Instant>,
    /// The orb may have to come or to go, or a game has to be looked for.
    pub look_changes: Notify,
    /// The glass of the main window does not work on this PC, as the app has seen (`glass.rs`).
    pub glass_fails: AtomicBool,
    /// Here it has come only by the second way, so from now on that one is taken at once.
    pub glass_reaches: AtomicBool,
    /// Counts the looks at the glass, so that a new one ends the one before.
    pub glass_looks: AtomicU32,
    /// Counts the samples and the tries of the microphone, so that the end of one does not end the next.
    pub tries: AtomicU32,
}

pub fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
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
        let chosen = Name::ALL.map(|name| {
            settings.get(name.key()).and_then(|saved| Shortcut::parse(&saved)).unwrap_or_else(|| name.standard())
        });
        let mut preferences = Preferences::open(&settings);
        preferences.start_with_windows = with_windows::starts(SHORT_NAME);
        let muted = settings.get(MUTED).is_some();

        let start = Instant::now();
        let (talk, events) = mpsc::unbounded_channel();
        let levels = handle.clone();
        let show_level = move |mode, level| {
            if let Some(app) = levels.try_state::<Self>() {
                app.show_level(mode, level);
            }
        };
        let notes = handle.clone();
        let note = move |event: &'static str, what: &str| {
            if let Some(app) = notes.try_state::<Self>() {
                app.log.event_with(event, what);
            }
        };
        let sound = Sound::new(Chosen::from(&preferences), start, talk.clone(), show_level, note);
        sound.set_volume(preferences.volume);
        let conversation = Talk::new(Talker::new(handle, sound.clone()), preferences.follow_up, muted);
        spawn(talk::run(conversation, events, start));

        let view = View {
            account: None,
            online: true,
            can_talk: false,
            talking: talk::View { muted, ..talk::View::default() },
            shortcuts: Shortcuts::new(&chosen),
            preferences,
            rules: Rules::open(&settings),
            page: Page::Talk,
            group: Group::Assistant,
            set_up: false,
            plan: None,
            card: None,
            task: None,
            looking: false,
            found: Vec::new(),
            sources: Vec::new(),
            suggestions: Vec::new(),
            minutes: None,
            glass: false,
            calm: false,
            game: false,
            covered: false,
            locked: false,
            graphics: win::has_graphics(),
            signed_out: None,
            nudge: None,
            outcome: None,
            hint: None,
            hints_off: 0,
            trouble: None,
            sample: None,
            tries_microphone: false,
            version: format!(
                "{SHORT_NAME} {VERSION}{}, protocol {PROTOCOL_VERSION}, specification {SPECIFICATION}",
                BUILD.map(|build| format!(", build {build}")).unwrap_or_default()
            ),
        };
        let hears = handle.clone();
        hotkeys::prepare(chosen, move |event| {
            if let Some(app) = hears.try_state::<Self>() {
                app.talk(event);
            }
        });
        let reminders = Mutex::new(Reminders::new(settings.clone()));
        let nudges = Mutex::new(Nudges::new(settings.clone()));
        Ok(Self {
            surfaces: Surfaces::new(handle),
            settings,
            log,
            folder,
            handle: handle.clone(),
            sign_in: SignIn::new(api, session.clone(), device),
            session,
            view: Mutex::new(view),
            watchers: Mutex::default(),
            link: Mutex::default(),
            talk,
            sound,
            bubbles: AtomicU32::new(0),
            greeting: Mutex::default(),
            pulses: AtomicBool::new(false),
            locked: AtomicBool::new(false),
            waits: AtomicBool::new(false),
            asked_in_main: AtomicBool::new(false),
            start,
            doing: OnceLock::new(),
            reminders,
            looked_at_the_clock: Mutex::default(),
            rings: Notify::new(),
            tasks: Mutex::default(),
            task_changes: Notify::new(),
            front: Mutex::default(),
            picture_sides: Mutex::new((1_568, 2_560)),
            clicks: Mutex::default(),
            unsent: Mutex::default(),
            busy: AtomicU32::new(0),
            ends: AtomicBool::new(false),
            windows_waits: AtomicBool::new(false),
            starts_again: AtomicBool::new(false),
            nudges,
            happened_at: Mutex::new(start),
            look_changes: Notify::new(),
            glass_fails: AtomicBool::new(false),
            glass_reaches: AtomicBool::new(false),
            glass_looks: AtomicU32::new(0),
            tries: AtomicU32::new(0),
        })
    }

    /// Shows what there is to show at the start, and lets the assistant say hello (7.4). `by_windows`: Windows has started the app, and then
    /// no window opens (13.2).
    pub async fn start(&self, quietly: bool, by_windows: bool) {
        self.look_at_the_windows();
        self.look_at_the_start_with_windows();
        // When the app has started again by itself, nobody expects to be greeted, nor a window that was not there. When Windows has
        // started it for a click on a notification, neither.
        let again = self.settings.get(AGAIN).or(quietly.then(String::new));
        self.settings.remove(AGAIN);
        if let Some(account) = self.session.account().await {
            // Whoever has not finished the first run is greeted when they have.
            if again.is_none() && self.is_set_up_for(&account.email) {
                self.talk(Event::Started);
            }
            self.enter(account).await;
        }
        if again.map_or(!by_windows, |how| how == WITH_ITS_WINDOW) {
            self.surfaces.open_main();
        }
    }

    /// Windows lets a program use the microphone or not from the moment on when it first wants to. What the user changes in the
    /// settings afterwards counts for its next start. So the app starts again by itself when they have allowed it.
    pub fn wait_for_the_microphone(&self) {
        if win::microphone_is_allowed() || self.waits.swap(true, SeqCst) {
            return;
        }
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            while !win::microphone_is_allowed() || app.surfaces.bar_is_open() || locked(&app.view).talking.live {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            app.start_again("microphone").await;
        });
    }

    /// Ends the app and starts it anew, as soon as nothing is being done.
    async fn start_again(&self, why: &str) {
        if self.starts_again.swap(true, SeqCst) {
            return;
        }
        while self.busy.load(SeqCst) > 0 {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        self.log.event_with("app.starts_again", why);
        self.settings.set(AGAIN, if self.surfaces.main_is_open() { WITH_ITS_WINDOW } else { "" });
        self.handle.request_restart();
    }

    /// The browser processes behind all windows have ended, and nothing is left of the windows but empty frames. Windows does that when
    /// the user stops a shutdown at the last moment (action 11), and they can also fail. Only a new start brings them back. If they fail
    /// again and again, this happens at most once a minute.
    pub fn browser_is_gone(&self) {
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            tokio::time::sleep_until(app.start + Duration::from_secs(60)).await;
            app.start_again("browser").await;
        });
    }

    /// The user wants to quit. Returns whether the app can end now. What is being done comes to its end first: if a move to another disk
    /// stopped in the middle, half of the files would be here and half of them there, and nobody could undo it. Has to be called on the
    /// main thread.
    pub fn may_end(&self) -> bool {
        self.ends.store(true, SeqCst);
        if self.busy.load(SeqCst) == 0 {
            return true;
        }
        self.log.event("app.ends_later");
        self.talk(Event::Escape);
        hotkeys::rest();
        self.surfaces.remove_small();
        self.close_main();
        tray::ends_later(&self.handle);
        false
    }

    /// Windows wants to shut down, or stays after all. In the middle of an action, this is why it has to wait: a move that breaks off would
    /// leave half of the files here and half of them there. The user can still insist.
    pub fn windows_ends(&self, wants: bool) -> Option<&'static str> {
        let waits = wants && self.busy.load(SeqCst) > 0;
        self.windows_waits.store(waits, SeqCst);
        if waits {
            self.log.event("windows.waits");
        }
        waits.then_some("Something is still being done, such as moving files. It ends by itself.")
    }

    // The pages.

    /// A page has loaded and wants to know what happens from now on.
    pub fn watch(&self, page: &str, channel: Channel<AppEvent>) {
        {
            // Nothing can change between the first state and the next one that the page hears of.
            let view = locked(&self.view);
            let _ = channel.send(AppEvent::State { state: Box::new(view.clone()) });
            locked(&self.watchers).insert(page.to_owned(), channel);
        }
        self.main_has_come(page);
        match page {
            ORB_WINDOW => {
                self.surfaces.place_orb();
                if self.pulses.swap(false, SeqCst) {
                    self.tell(ORB_WINDOW, AppEvent::Pulse);
                }
            }
            QUICK_BAR => self.surfaces.tell_whether_bar_is_open(),
            _ => {}
        }
    }

    /// Has to be called on the main thread.
    pub fn page_is_gone(&self, page: &str) {
        locked(&self.watchers).remove(page);
        // With the window, the mouse has left it too.
        if [CARD, MAIN].contains(&page) {
            self.with_tasks(|tasks, now| tasks.using(false, now));
        }
        // A page that is closed while it records a shortcut says nothing more. The next time, the window begins at its first page.
        if page == MAIN {
            self.record_shortcut(false);
            self.go_to(Page::Talk, None);
            self.end_the_tries();
            // What was offered there goes with it, unless it still stands beside the orb.
            if locked(&self.view).nudge.is_none() {
                self.end_nudge();
            }
        }
    }

    pub fn tell(&self, page: &str, event: AppEvent) {
        if let Some(channel) = locked(&self.watchers).get(page) {
            let _ = channel.send(event);
        }
    }

    /// Changes what the pages show, and tells all of them. Nobody else changes anything until they have been told, or the older
    /// state could arrive last.
    pub fn change(&self, change: impl FnOnce(&mut View)) {
        let mut view = locked(&self.view);
        let before = view.clone();
        change(&mut view);
        if *view == before {
            return;
        }
        for channel in locked(&self.watchers).values() {
            let _ = channel.send(AppEvent::State { state: Box::new(view.clone()) });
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
        rules::belongs_to(&self.settings, &account.email);
        locked(&self.nudges).open_again();
        // Taking stock of the apps and files takes a moment, and nothing here waits for it.
        self.doing.get_or_init(|| Doing::new(&self.handle, self.start));
        self.follow_the_folders();
        self.change(|view| {
            view.account = Some(account.into());
            // Another person has other folders and other approvals.
            view.rules = Rules::open(&self.settings);
            view.signed_out = None;
            view.online = true;
        });
        self.begin_the_first_run();
        if self.surfaces.create_small().is_err() {
            self.log.event("window.small_failed");
        }
        self.listen_for_the_shortcuts();

        let (link, tell, mut events) = Link::new(self.session.clone(), VERSION);
        let in_use = tell.downgrade();
        *locked(&self.link) = Some(tell);
        spawn(link.run());
        self.send_the_unsent();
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
        self.forget_the_user();
        self.talk(Event::StopEverything);
        self.talk(Event::Offline);
        // Without anybody who could tell it something, the connection ends.
        locked(&self.link).take();
        let _ = self.handle.run_on_main_thread(hotkeys::rest);
        self.surfaces.remove_small();
        locked(&self.greeting).waits = None;
        Preferences::forget(&self.settings);
        self.change(|view| {
            view.account = None;
            view.can_talk = false;
            (view.minutes, view.plan, view.trouble) = (None, None, None);
            (view.nudge, view.outcome, view.hint) = (None, None, None);
            view.page = Page::Talk;
            (view.found, view.sources, view.suggestions) = (Vec::new(), Vec::new(), Vec::new());
            view.signed_out = because;
            let start_with_windows = view.preferences.start_with_windows;
            view.preferences = Preferences { start_with_windows, ..Preferences::open(&self.settings) };
        });
    }

    pub async fn sign_out(&self) {
        self.leave(None);
        self.end_the_tries();
        self.session.end().await;
        self.log.event("sign_in.ended");
    }

    // The connection.

    async fn hear(&self, event: LinkEvent) {
        match event {
            LinkEvent::Online(welcome) => {
                let WelcomeMessage {
                    ts,
                    user,
                    settings,
                    plan,
                    usage,
                    listening,
                    acting,
                    features,
                    min_app_version,
                    ..
                } = *welcome;
                // The user may have signed out in this moment. Then nothing of them comes back to this PC.
                let Some(account) = self.session.update(&user).await else { return };
                // A server from before the voice does not say how the app is to listen, and would refuse every sound.
                let can_talk = listening.is_some() && features.get("voice").copied().unwrap_or(false);
                self.change(|view| {
                    view.online = true;
                    view.can_talk = can_talk;
                    view.preferences.hear(&self.settings, &settings);
                    view.minutes = Some(Minutes { left: Minutes::left(&usage), of: plan.limits.voice_minutes_a_day });
                    view.account = Some(account.into());
                    view.trouble = Trouble::at_the_server(&plan, &min_app_version)
                        .or(view.trouble.take().filter(|trouble| trouble.kind == Wrong::Microphone));
                    view.plan = Some(plan);
                });
                if let Some(acting) = acting {
                    self.take_limits(&acting);
                }
                let zone = system::time_zone().filter(|_| clock_is_right(&ts));
                if let Some(change) = Preferences::other_time_zone(&self.settings, &settings.time_zone, zone) {
                    let handle = self.handle.clone();
                    spawn(async move {
                        let app = handle.state::<Self>();
                        let zone = if let Change::TimeZone(zone) = &change { zone.clone() } else { return };
                        // Without an answer, it is told again with the next connection.
                        if app.set_preference(change).await.is_ok() {
                            Preferences::told_time_zone(&app.settings, &zone);
                        }
                    });
                }
                // The server has to know it before it greets the user, and forgets it with every connection.
                self.send_status();
                self.with_tasks(Tasks::online);
                let adds_up_breaks = features.get("breaks").copied().unwrap_or(false);
                self.talk(Event::Online { listening, can_talk, adds_up_breaks });
                self.refresh_tray();
                self.log.event("link.online");
            }
            LinkEvent::Offline => {
                self.change(|view| view.online = false);
                self.with_tasks(|tasks, _| tasks.offline());
                self.talk(Event::Offline);
                self.refresh_tray();
                self.log.event("link.offline");
            }
            LinkEvent::SignedOut => {
                self.leave(Some(SIGNED_OUT));
                self.log.event("link.signed_out");
                self.surfaces.open_main();
            }
            LinkEvent::Message(message) => match *message {
                ServerToApp::AnswerPanel(answer) => {
                    // Where a spoken answer comes from arrives alone, before it is heard.
                    if !answer.sources.is_empty() {
                        self.change(|view| view.sources = answer.sources);
                    }
                    if !answer.suggestions.is_empty() {
                        self.change(|view| view.suggestions = answer.suggestions);
                    }
                    if !answer.text.is_empty() {
                        // Whoever has asked in the main window reads the answer there, also if the bar is open by now.
                        let main = self.surfaces.main_is_open() && self.asked_in_main.load(SeqCst);
                        let bar = !main && (self.surfaces.bar_is_open() || !self.surfaces.main_is_open());
                        self.tell(
                            if bar { QUICK_BAR } else { MAIN },
                            AppEvent::Answer { text: answer.text, help: None },
                        );
                    }
                }
                ServerToApp::ActionRequest(request) => self.order(Order::Request(Box::new(request))),
                ServerToApp::ActionCancel(cancel) => {
                    self.order(cancel.request_id.map_or(Order::CancelWaiting, Order::Cancel));
                }
                ServerToApp::TaskUpdate(update) => self.with_tasks(|tasks, now| tasks.hear(update, now)),
                ServerToApp::Announce(announce) => self.talk(Event::Announce(announce.announcement_id)),
                ServerToApp::RemindersUpcoming(upcoming) => self.take_reminders(&upcoming.reminders),
                ServerToApp::ActivityAdded(added) => self.activity_added(added.item),
                ServerToApp::PersonalChanged(changed) => self.tell(MAIN, AppEvent::Personal { what: changed.what }),
                ServerToApp::Usage(usage) => self.change(|view| {
                    if let Some(minutes) = &mut view.minutes {
                        minutes.left = Minutes::left(&usage.usage);
                        // A new day has begun, or there is more again.
                        if minutes.left > 0 {
                            view.trouble.take_if(|trouble| trouble.kind == Wrong::MinutesUsedUp);
                        }
                    }
                }),
                ServerToApp::Notice(notice) => {
                    let kind = match notice.kind {
                        NoticeKind::MinutesUsedUp => Some(Wrong::MinutesUsedUp),
                        NoticeKind::PlanEnded => Some(Wrong::PlanEnded),
                        NoticeKind::UpdateRequired => Some(Wrong::UpdateRequired),
                        NoticeKind::VoiceDown => Some(Wrong::VoiceDown),
                        _ => None,
                    };
                    if let Some(kind) = kind {
                        let text = notice.text.clone();
                        self.change(|view| view.trouble = Some(Trouble { kind, text, help: None }));
                    }
                    self.talk(Event::Server(Box::new(ServerToApp::Notice(notice))));
                }
                ServerToApp::SessionReady(ready) => {
                    self.change(|view| {
                        view.trouble.take_if(|trouble| trouble.kind == Wrong::VoiceDown);
                    });
                    self.talk(Event::Server(Box::new(ServerToApp::SessionReady(ready))));
                }
                other => self.talk(Event::Server(Box::new(other))),
            },
            LinkEvent::Sound(frame) => self.talk(Event::Sound(frame)),
        }
    }

    pub fn send(&self, command: LinkCommand) -> bool {
        locked(&self.link).as_ref().is_some_and(|link| link.try_send(command).is_ok())
    }

    /// The user begins to talk, and the assistant has to know what they mean with "this".
    pub fn tell_what_is_in_front(&self, app: Option<String>) {
        {
            let mut front = locked(&self.front);
            if *front == app {
                return;
            }
            front.clone_from(&app);
        }
        self.send_status();
    }

    /// What the greeting can speak of (7.4), and which app is in front.
    fn send_status(&self) {
        let mut status = win::status(self.locked.load(SeqCst));
        status.foreground_app.clone_from(&locked(&self.front));
        let percent = |known: Option<i64>| known.map_or("unknown".to_owned(), |percent| percent.to_string());
        let battery = percent(status.battery.as_ref().map(|battery| battery.percent));
        self.log.event_with("pc.status", &format!("disk {} battery {battery}", percent(status.disk_percent)));
        let (id, v, ts) = envelope();
        self.send(LinkCommand::Send(Box::new(AppToServer::PcStatus(PcStatusMessage { id, v, ts, status }))));
    }

    /// Sends what the user has typed, or a sentence on which they have clicked. The conversation does it, because the server has to know first
    /// what was heard until then. `in_main`: the answer belongs into the main window.
    pub fn ask(&self, text: &str, in_main: bool) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > LONGEST_TEXT {
            return Err("This is too long. Say it in fewer words.".to_owned());
        }
        if !locked(&self.view).online {
            return Err(OFFLINE.to_owned());
        }
        self.asked_in_main.store(in_main, SeqCst);
        self.nothing_found();
        self.order(Order::Front);
        self.order(Order::Asked(self.start.elapsed()));
        let (id, v, ts) = envelope();
        self.talk(Event::Sent(Box::new(TextInputMessage { id, v, ts, session_id: None, text: text.to_owned() })));
        Ok(())
    }

    /// The PC has woken up, so the old connection is worth nothing. A conversation from before is over, and nobody has to hear
    /// that the app was offline for a moment.
    pub fn awake(&self) {
        self.talk(Event::Escape);
        self.send(LinkCommand::TryNow);
        // The clock has gone on while the PC slept.
        self.rings.notify_one();
        // On a PC that only ever sleeps, the app does not begin anew for weeks.
        self.clear_old_drafts();
    }

    /// Windows is locked, or open again.
    pub fn lock(&self, locked: bool) {
        self.locked.store(locked, SeqCst);
        self.change(|view| view.locked = locked);
        self.look_whether_somebody_looks();
        if locked {
            self.end_the_tries();
        }
        self.talk(Event::Locked(locked));
    }

    /// Whether something waits for a word or a click of the user.
    pub fn asks(&self) -> bool {
        let view = locked(&self.view);
        view.card.is_some() || view.task.as_ref().is_some_and(Task::needs_the_user)
    }

    /// Nobody sees how a task ends while Windows is locked or a game is on. So that waits.
    pub fn look_whether_somebody_looks(&self) {
        let nobody = self.locked.load(SeqCst) || crate::app::locked(&self.view).game;
        self.with_tasks(|tasks, now| tasks.unseen(nobody, now));
    }

    // The conversation.

    /// Something has happened that a conversation has to know.
    pub fn talk(&self, event: Event) {
        // This one ends more than the words: a question for an approval closes, and nothing is counted down any more. The task that runs
        // pauses, and hears of that first: it would go on without the step that was asked about.
        if matches!(event, Event::StopEverything) {
            self.pause_the_task();
            self.order(Order::StopEverything);
            self.end_the_tries();
        }
        let _ = self.talk.send(event);
    }

    /// What was found for the last question has nothing to do with the next one, and goes with the bar in which it stood.
    pub fn nothing_found(&self) {
        self.change(|view| {
            (view.found, view.sources, view.suggestions) = (Vec::new(), Vec::new(), Vec::new());
        });
    }

    /// What is said has changed, or who is speaking.
    pub fn show_talking(&self, talking: &talk::View) {
        let (was_muted, had_said) = {
            let view = locked(&self.view);
            (view.talking.muted, !view.talking.says.is_empty())
        };
        if had_said && talking.says.is_empty() {
            self.nothing_found();
        }
        self.change(|view| {
            view.talking = talking.clone();
            // It gives a sound again.
            if talking.microphone {
                view.trouble.take_if(|trouble| trouble.kind == Wrong::Microphone);
            }
        });
        // A conversation has begun in the middle of the first run, and the microphone and the loudspeaker belong to it now.
        if talking.live {
            self.change(|view| (view.sample, view.tries_microphone) = (None, false));
        }
        win::hold_back(!talking.live && locked(&self.view).game && self.busy.load(SeqCst) == 0);
        self.something_happens();
        if was_muted != talking.muted {
            // It stays as the user has left it, also after a restart.
            if talking.muted {
                self.settings.set(MUTED, "");
                self.end_the_try_of_the_microphone();
            } else {
                self.settings.remove(MUTED);
            }
            self.refresh_tray();
        }
    }

    /// The orb moves with the real sound (8.1): with the microphone while it listens, and with the assistant while it speaks.
    fn show_level(&self, mode: Mode, level: f32) {
        {
            let view = locked(&self.view);
            let in_the_first_run = match mode {
                Mode::Listening => view.tries_microphone,
                Mode::Speaking => view.sample.is_some(),
                _ => false,
            };
            if view.talking.mode != mode && !in_the_first_run {
                return;
            }
        }
        for page in [ORB_WINDOW, QUICK_BAR, MAIN] {
            self.tell(page, AppEvent::Level { level });
        }
    }

    pub fn character(&self) -> Character {
        locked(&self.view).preferences.character
    }

    pub fn wants_sounds(&self) -> bool {
        locked(&self.view).preferences.sounds
    }

    /// Tells the user something: under the quick bar if it is open, and otherwise beside the orb. The bar may only be about to
    /// open, and it does so on the main thread, so this waits there for its turn.
    pub fn inform_next(&self, text: &str, help: Option<Help>) {
        let text = text.to_owned();
        self.surfaces.on_main_thread(move |surfaces| surfaces.state().inform(text, help));
    }

    fn inform(&self, text: String, help: Option<Help>) {
        if self.surfaces.bar_is_open() {
            self.tell(QUICK_BAR, AppEvent::Answer { text, help });
        } else if self.surfaces.main_is_in_front() {
            self.tell(MAIN, AppEvent::Answer { text, help });
        } else {
            self.nudge(text);
        }
    }

    /// The microphone does not work. That stays on the page Talk until it does (13.13).
    pub fn deaf(&self, text: &'static str, help: Help) {
        self.change(|view| {
            view.trouble = Some(Trouble { kind: Wrong::Microphone, text: text.to_owned(), help: Some(help) });
            view.tries_microphone = false;
        });
        // In the first run, it stands where the microphone is tried.
        if locked(&self.view).set_up {
            self.inform_next(text, Some(help));
        }
    }

    pub fn help(&self, help: Help) {
        let group = match help {
            Help::Privacy => {
                win::open_microphone_settings();
                return;
            }
            Help::Microphone => Group::Voice,
            Help::Folders => Group::Folders,
            Help::Shortcuts => Group::Shortcuts,
        };
        self.go_to(Page::Settings, Some(group));
        self.open_main();
    }

    pub fn refresh_tray(&self) {
        let sign = {
            let view = locked(&self.view);
            let waits = matches!(view.card, Some(Card::Question(_)));
            tray::Sign { offline: !view.online, muted: view.talking.muted, waits }
        };
        tray::show(&self.handle, sign);
    }

    // What the user has set.

    /// Changes one setting. What belongs to the user has to reach the server first, because it counts on all devices.
    pub async fn set_preference(&self, change: Change) -> Result<(), String> {
        if let Change::StartWithWindows(on) = change {
            return self.start_with_windows(on);
        }
        let is_another_microphone = matches!(change, Change::Microphone(_));
        let mut preferences = locked(&self.view).preferences.clone();
        if let Some(change) = preferences.change(&self.settings, change) {
            let me = self.session.change_settings(&change).await.map_err(|error| error.message().to_owned())?;
            // The user can have signed out before the answer came.
            if let Some(account) = self.session.update(&me.user).await {
                self.change(|view| {
                    view.preferences.hear(&self.settings, &me.settings);
                    view.account = Some(account.into());
                });
            }
            return Ok(());
        }
        self.talk(Event::FollowUp(preferences.follow_up));
        self.sound.choose(Chosen::from(&preferences));
        self.sound.set_volume(preferences.volume);
        self.change(|view| {
            view.preferences = preferences;
            // What was wrong with the last one says nothing about this one. If it does not work either, the next try says so.
            if is_another_microphone {
                view.trouble.take_if(|trouble| trouble.kind == Wrong::Microphone);
            }
        });
        // The glass, the orb, what moves and what counts as a game can be others now.
        self.look_at_the_windows();
        self.look_changes.notify_one();
        Ok(())
    }

    // The shortcuts.

    fn listen_for_the_shortcuts(&self) {
        let handle = self.handle.clone();
        let _ = self.handle.run_on_main_thread(move || {
            let problems = hotkeys::listen();
            let app = handle.state::<Self>();
            let first = problems.iter().flatten().next().cloned();
            app.change(|view| view.shortcuts.note(problems));
            if let Some(problem) = first {
                app.log.event("shortcut.taken");
                // In the first run, it stands beside the shortcut.
                if locked(&app.view).set_up {
                    app.nudge(problem);
                }
            }
        });
    }

    /// Whether the assistant may speak by itself. If not, the orb shows once that it is there (7.4).
    pub fn may_greet(&self) -> bool {
        let Some(why) = self.wants_quiet() else { return true };
        self.log.event_with("greeting.waits", &why);
        if locked(&self.watchers).contains_key(ORB_WINDOW) {
            self.tell(ORB_WINDOW, AppEvent::Pulse);
        } else {
            self.pulses.store(true, SeqCst);
        }
        false
    }

    /// What the assistant says by itself. It grows while it is said, and begins anew when a model fails. It never takes the place
    /// of another message, but comes after it.
    pub fn greet(&self, text: &str) {
        // How a task has ended stands on its card, and then in its bubble. The assistant says it too, and nobody has to read it twice.
        let is_not_read = {
            let view = locked(&self.view);
            let has_ended = view.outcome.is_some() || view.task.as_ref().is_some_and(Task::is_over);
            // Without captions, what is spoken stands nowhere. A greeting that is only written is no caption.
            let Preferences { captions, greeting, .. } = &view.preferences;
            has_ended || (!captions && *greeting == GreetingMode::Spoken)
        };
        if is_not_read {
            return;
        }
        let mut greeting = locked(&self.greeting);
        if locked(&self.view).nudge.is_some() && self.bubbles.load(SeqCst) != greeting.bubble {
            greeting.waits = Some(text.to_owned());
        } else {
            greeting.bubble = self.nudge(text.to_owned());
        }
    }

    /// Says a few words beside the orb for a short while (13.1). Returns the number of this bubble.
    pub fn nudge(&self, text: String) -> u32 {
        self.bubble(text, None)
    }

    /// The same, with buttons if it says what has come of a task (16.5).
    pub fn bubble(&self, text: String, outcome: Option<Outcome>) -> u32 {
        self.show_bubble(text, outcome, None)
    }

    /// The same for something that the assistant offers by itself. It takes the place of nothing, and everything else takes its place.
    pub fn show_bubble(&self, text: String, outcome: Option<Outcome>, hint: Option<Hint>) -> u32 {
        if hint.is_none() {
            locked(&self.nudges).gone();
        }
        self.change(|view| (view.nudge, view.outcome, view.hint) = (Some(text), outcome, hint));
        self.something_happens();
        let number = self.bubbles.fetch_add(1, SeqCst) + 1;
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            if app.surfaces.create_nudge().is_err() {
                app.log.event("window.nudge_failed");
            }
            tokio::time::sleep(NUDGE).await;
            if app.bubbles.load(SeqCst) != number {
                return;
            }
            // What the assistant offers stays on the page Talk for as long as somebody has it open.
            let stays = locked(&app.view).hint.is_some() && app.surfaces.main_is_open();
            if stays {
                app.change(|view| view.nudge = None);
                app.surfaces.remove_nudge();
            } else {
                app.end_nudge();
            }
        });
        number
    }

    pub fn end_nudge(&self) {
        // Nobody has wanted what it offered, so it does not come again so soon.
        if let Some(hint) = locked(&self.view).hint.clone() {
            locked(&self.nudges).later(hint.id, system::now());
        }
        self.change(|view| (view.nudge, view.outcome, view.hint) = (None, None, None));
        let waits = locked(&self.greeting).waits.take();
        match waits {
            Some(text) => self.greet(&text),
            None => self.surfaces.remove_nudge(),
        }
    }

    /// While a new shortcut is recorded, the present ones sleep. Has to be called on the main thread.
    pub fn record_shortcut(&self, on: bool) {
        // If the user holds one of them at this moment, Windows does not say any more when it is let go.
        self.talk(Event::KeyUp);
        let problems = hotkeys::record(on);
        if !on {
            self.change(|view| view.shortcuts.note(problems));
        }
    }

    /// Judges the keys that were pressed in the recorder. Has to be called on the main thread.
    pub fn check_shortcut(&self, name: Name, pressed: &Pressed) -> Checked {
        let Some(shortcut) = pressed.shortcut() else {
            let unknown = || Verdict::Refused("This key can't be used. Choose another one.".to_owned());
            let verdict = if pressed.is_unknown() { unknown() } else { Verdict::Good };
            return Checked { saved: None, keys: pressed.modifiers(), verdict };
        };
        let verdict = match judge(&shortcut) {
            refused @ Verdict::Refused(_) => refused,
            other => hotkeys::try_out(name, &shortcut).map_or_else(Verdict::Refused, |()| other),
        };
        Checked { saved: Some(shortcut.saved()), keys: shortcut.labels(), verdict }
    }

    /// Uses a new shortcut from now on. Has to be called on the main thread.
    pub fn save_shortcut(&self, name: Name, saved: &str) -> Result<(), String> {
        let shortcut = Shortcut::parse(saved).ok_or("Choose another shortcut.")?;
        if let Verdict::Refused(why) = judge(&shortcut) {
            return Err(why);
        }
        let problems = hotkeys::change(name, shortcut.clone())?;
        self.settings.set(name.key(), &shortcut.saved());
        self.change(|view| {
            view.shortcuts.each()[name as usize].keys = shortcut.labels();
            view.shortcuts.note(problems);
        });
        self.end_nudge();
        self.log.event("shortcut.changed");
        Ok(())
    }

    /// The screens, the taskbar or the colours of Windows have changed. Has to be called on the main thread.
    pub fn desktop_has_changed(&self) {
        self.surfaces.place_orb();
        self.refresh_tray();
        self.change(|view| view.graphics = win::has_graphics());
        self.look_at_the_windows();
    }

    pub fn open_main(&self) {
        // What the assistant offers stands on the page Talk as well, and stays there.
        if locked(&self.view).hint.is_none() {
            self.end_nudge();
        }
        self.surfaces.open_main();
    }

    /// The user closes the main window by hand. Whoever has just begun to talk there does not want to be heard any more. An answer that is
    /// being spoken goes on, as it does when the bar closes.
    pub fn main_closes_by_hand(&self) {
        let listens = locked(&self.view).talking.mode == Mode::Listening;
        if listens && !self.surfaces.bar_is_open() {
            self.talk(Event::Escape);
        }
    }

    pub fn close_main(&self) {
        self.surfaces.close_main();
        self.page_is_gone(MAIN);
    }
}
