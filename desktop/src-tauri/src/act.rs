//! Joins what the assistant does on the PC with the rest of the app (spec 10). What the server asks for goes to a thread of its own, and
//! what comes of it goes back to the server and onto the screen. Reminders are here too, because the PC shows them by itself.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, MutexGuard, atomic::Ordering::SeqCst, mpsc},
    thread,
    time::Duration,
};

use beckon_core::{
    act::{
        approval::{Answer, Kind, Question},
        hands::{self, Card, Content, Hands, Limits, Order, Orders, Outside, Shown},
        history::{self, Lines},
        index::Index,
        paths::name_of,
        remind::{Due, Reminders},
        results::{done, not},
        rules::{self, Rules},
        scope::Known,
        web,
        when::FileTime,
    },
    api::{ApiError, Belongs},
    link::{LinkCommand, envelope},
    preferences::{Change, Game},
    talk::{Chime, Event},
};
use beckon_pc::{
    Home, Windows, file_rules,
    files::{self, Keeper},
    system,
    toast::{self, Click, Toast},
};
use beckon_protocol::{
    actions::{
        BeckonControlParameters, BeckonControlParametersCharacter as Who, BeckonControlParametersOp as Op,
        BeckonControlParametersPage as At, BeckonControlParametersState as Switched,
    },
    identity::{APP_ID, SHORT_NAME},
    protocol::{
        Acting, ActionProgressMessage, ActionResult, ActivityItem, AppToServer, Character, ReminderAnswerAnswer,
        ReminderAnswerMessage, ReminderShownMessage, ResultCode, UpcomingReminder,
    },
};
use tauri::{
    AppHandle, Manager,
    async_runtime::{JoinHandle, block_on, spawn, spawn_blocking},
};
use tokio::time::Instant;

use crate::{
    app::{App, AppEvent, Group, Page, locked},
    surfaces::{MAIN, Surfaces},
    win,
};

/// How long "Snooze" on a notification puts a reminder off.
const SNOOZE_MINUTES: i64 = 10;
/// The clock of Windows can be changed, and a PC can sleep. So the app looks at least this often when a reminder is waiting.
const LOOK_AGAIN: Duration = Duration::from_secs(60);
/// The server waits 15 seconds for a result, unless it hears that the PC is still at it.
const STILL_AT_IT: Duration = Duration::from_secs(5);
/// Files that are opened in the program for mail are kept here for a day.
const DRAFTS: &str = "drafts";
/// Windows shows this picture beside every notification.
const PICTURE: &str = "notification.png";

/// Everything that does something on this PC. It begins when somebody has signed in, and stays until the app ends.
pub struct Doing {
    pub orders: Orders,
    keeper: Keeper,
}

/// The app, as the actions see it.
struct Near {
    app: AppHandle,
    start: Instant,
}

impl Near {
    fn app(&self) -> tauri::State<'_, App> {
        self.app.state::<App>()
    }
}

impl Outside for Near {
    fn clock(&self) -> Duration {
        self.start.elapsed()
    }

    fn send(&self, message: AppToServer) {
        if let AppToServer::ActionResult(done) = &message
            && done.result.code == ResultCode::OutOfScope
        {
            self.app().has_looked_outside();
        }
        self.app().send(LinkCommand::Send(Box::new(message)));
    }

    fn upload(&self, request: &str, kind: Content, bytes: Vec<u8>, about: &str) -> bool {
        let app = self.app();
        // As long as the server has the picture, everybody can see it (17.7).
        let looks = kind == Content::Jpeg;
        if looks {
            app.show_looking(true);
        }
        let kind = if looks { "image/jpeg" } else { "text/plain" };
        let arrived = block_on(app.session.content(request, &Belongs { kind, bytes, about: about.to_owned() }));
        if looks {
            app.show_looking(false);
        }
        if let Err(error) = &arrived {
            app.log.event_with("content.failed", &format!("{error:?}"));
        }
        arrived.is_ok()
    }

    fn show(&self, card: Option<Card>) {
        self.app().show_card(card);
    }

    fn found(&self, items: Vec<Shown>) {
        self.app().change(|view| view.found = items);
    }

    fn tell(&self, text: &str) {
        self.app().inform_next(text, None);
    }

    fn working(&self, request: Option<&str>) -> Box<dyn Send> {
        self.app().busy.fetch_add(1, SeqCst);
        self.app().something_happens();
        // What is started from here is as quick as this app is.
        win::hold_back(false);
        let tells = request.map(str::to_owned).map(|request| {
            let app = self.app.clone();
            spawn(async move {
                loop {
                    tokio::time::sleep(STILL_AT_IT).await;
                    let (id, v, ts) = envelope();
                    let progress = ActionProgressMessage { id, v, ts, request_id: request.clone(), done: 0, total: 1 };
                    app.state::<App>().send(LinkCommand::Send(Box::new(AppToServer::ActionProgress(progress))));
                }
            })
        });
        Box::new(Still { app: self.app.clone(), tells })
    }

    fn front(&self, app: Option<String>) {
        self.app().tell_what_is_in_front(app);
    }

    fn control(&self, wish: &BeckonControlParameters) -> ActionResult {
        self.app().control(wish)
    }
}

/// An action goes on until this is dropped. The server hears of it, and the app does not end meanwhile.
struct Still {
    app: AppHandle,
    tells: Option<JoinHandle<()>>,
}

impl Drop for Still {
    fn drop(&mut self) {
        if let Some(tells) = &self.tells {
            tells.abort();
        }
        let app = self.app.state::<App>();
        if app.busy.fetch_sub(1, SeqCst) != 1 {
            return;
        }
        let steps_back = {
            let view = locked(&app.view);
            view.game && !view.talking.live
        };
        win::hold_back(steps_back);
        let windows_waits = app.windows_waits.swap(false, SeqCst);
        if windows_waits {
            app.surfaces.on_main_thread(Surfaces::windows_may_end);
        }
        if windows_waits || app.ends.load(SeqCst) {
            // The user has said "Quit" meanwhile, or Windows waits for this app. What came of the action is still on its way to the server.
            let handle = self.app.clone();
            spawn(async move {
                tokio::time::sleep(Duration::from_millis(500)).await;
                handle.exit(0);
            });
        }
    }
}

/// What the actions have to know about this app.
struct Here(AppHandle);

impl Here {
    fn app(&self) -> tauri::State<'_, App> {
        self.0.state::<App>()
    }
}

impl Home for Here {
    fn windows(&self) -> Vec<isize> {
        win::windows_of_this_app()
    }

    fn before(&self) -> Option<isize> {
        self.app().surfaces.before()
    }

    fn accent(&self) -> [u8; 3] {
        match self.app().character() {
            Character::Vesper => [0xff, 0xb4, 0x8a],
            _ => [0x2f, 0xe0, 0xa0],
        }
    }

    fn calm(&self) -> bool {
        self.app().is_calm()
    }

    fn is_locked(&self) -> bool {
        self.app().locked.load(SeqCst)
    }

    fn picture_sides(&self) -> (u32, u32) {
        *locked(&self.app().picture_sides)
    }

    fn drafts(&self) -> PathBuf {
        self.app().folder.join(DRAFTS)
    }

    fn note(&self, what: &'static str, word: &'static str) {
        self.app().log.event_with(what, word);
    }

    fn step_aside(&self) {
        if self.app().surfaces.bar_is_open() {
            self.app().surfaces.on_main_thread(|surfaces| surfaces.close_quick_bar("action"));
            // The window needs a moment to get the keyboard.
            thread::sleep(Duration::from_millis(60));
        }
    }

    fn be_silent(&self) {
        // The conversation has to know first, or it would open both again.
        self.app().talk(Event::Escape);
        thread::sleep(Duration::from_millis(100));
        self.app().sound.rest();
        // Both close on threads of their own.
        thread::sleep(Duration::from_millis(200));
    }
}

impl Doing {
    /// Begins to know the apps and files of this PC, and to do what it is told.
    pub fn new(handle: &AppHandle, start: Instant) -> Self {
        let app = handle.state::<App>();
        app.clear_old_drafts();
        let index = Arc::new(Index::open(&app.folder));
        let keeper = Keeper::new(Arc::clone(&index), &hands::folders(&app.settings));
        let pc = Windows::new(Here(handle.clone()), &app.folder);
        let near = Near { app: handle.clone(), start };
        let (hands, orders, waiting) = Hands::new(pc, near, index, app.settings.clone());
        let work = move || hands.run(&waiting);
        thread::Builder::new().name("hands".to_owned()).spawn(work).expect("Windows gives the app another thread");
        Self { orders, keeper }
    }
}

impl App {
    // -- What the server asks for ---------------------------------------------------------------

    /// Gives an order, if somebody is signed in. An app that is about to end begins nothing any more.
    pub fn order(&self, order: Order) {
        if self.ends.load(SeqCst) {
            if let Some(answer) = order.at_the_end() {
                self.send(LinkCommand::Send(Box::new(answer)));
            }
        } else if let Some(doing) = self.doing.get() {
            doing.orders.give(order);
        }
    }

    /// The server has said how much an action may do.
    pub fn take_limits(&self, acting: &Acting) {
        let side = |side: i64| u32::try_from(side).unwrap_or(1_568);
        *locked(&self.picture_sides) = (side(acting.picture_side), side(acting.large_picture_side));
        self.order(Order::Limits(Limits::from(acting)));
    }

    /// The assistant is asked to do something with this app itself (10.6).
    fn control(&self, wish: &BeckonControlParameters) -> ActionResult {
        match wish.op {
            Op::Open => {
                let (page, name) = match wish.page {
                    None | Some(At::Talk) => (Page::Talk, SHORT_NAME),
                    Some(At::Settings) => (Page::Settings, "the settings"),
                    Some(At::Activity) => (Page::Activity, "the page Activity"),
                    Some(At::Memory) => (Page::Memory, "the page Memory"),
                    Some(At::Routines) => (Page::Routines, "the page Routines"),
                    Some(At::Reminders) => (Page::Reminders, "the page Reminders"),
                    Some(At::Research) => (Page::Research, "the page Research"),
                };
                self.go_to(page, None);
                self.open_main();
                done(format!("Opened {name}."))
            }
            Op::SwitchCharacter => {
                let (who, name) = match wish.character {
                    Some(Who::Sterling) => (Character::Sterling, "Sterling"),
                    Some(Who::Vesper) => (Character::Vesper, "Vesper"),
                    // There are two, so it is the other one.
                    None if self.character() == Character::Sterling => (Character::Vesper, "Vesper"),
                    None => (Character::Sterling, "Sterling"),
                };
                match block_on(self.set_preference(Change::Character(who))) {
                    Ok(()) => done(format!("From the next answer on, it is {name}.")),
                    Err(why) => not(ResultCode::Failed, why),
                }
            }
            Op::MuteMicrophone => {
                if locked(&self.view).talking.muted {
                    return done("The microphone is muted already.");
                }
                self.talk(Event::Mute);
                done("The microphone is muted now. The shortcut for it, or a click on it in the bar, opens it again.")
            }
            Op::QuietMode => {
                let on = wish.state != Some(Switched::Off);
                let _ = block_on(self.set_preference(Change::QuietMode(on)));
                done(if on {
                    "Quiet mode is on. Nothing is said or offered without being asked, and reminders only show a notification."
                } else {
                    "Quiet mode is off."
                })
            }
            Op::GameMode => {
                // "Off" in the settings would also switch off the looking for games, which nobody means who ends a game.
                let on = wish.state != Some(Switched::Off);
                let _ = block_on(self.set_preference(Change::Game(if on { Game::On } else { Game::Automatic })));
                done(if on {
                    "Game mode is on until the user switches it off. The orb is hidden, and nothing disturbs."
                } else {
                    "Game mode is off. It still comes by itself while a game fills the screen."
                })
            }
        }
    }

    // -- The screen -----------------------------------------------------------------------------

    /// What waits for the user, or nothing (13.1).
    fn show_card(&self, card: Option<Card>) {
        let asks = {
            let view = locked(&self.view);
            let id_of = |card: &Option<Card>| match card {
                Some(Card::Question(question)) => Some(question.id.clone()),
                _ => None,
            };
            let new = id_of(&card).is_some_and(|id| id_of(&view.card) != Some(id));
            new && view.preferences.approval_sounds
        };
        if asks {
            self.sound.chime(Chime::Asks);
        }
        self.something_happens();
        self.change(|view| {
            view.card = card;
            // The user may just have allowed something for good.
            view.rules = Rules::open(&self.settings);
        });
        self.refresh_tray();
        self.open_or_close_the_card(Duration::ZERO);
    }

    /// The user has closed the card with Alt + F4. If it asks something, this means the same as Escape. A task goes on without its card.
    pub fn close_the_card(&self) {
        let card = locked(&self.view).card.clone();
        match card {
            Some(Card::Question(Question { id, .. }) | Card::Countdown { id, .. }) => {
                self.order(Order::Answer { id, answer: Answer::Cancel });
            }
            None => self.with_tasks(|tasks, _| tasks.close()),
        }
    }

    /// The assistant looks at the screen, or has seen enough (16.3).
    fn show_looking(&self, looks: bool) {
        self.change(|view| view.looking = looks);
        if !looks {
            return self.surfaces.remove_chip();
        }
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            if app.surfaces.create_chip().is_err() {
                app.log.event("window.chip_failed");
            }
            if !locked(&app.view).looking {
                app.surfaces.remove_chip();
            }
        });
    }

    /// A page of the main window, and a part of the settings.
    pub fn go_to(&self, page: Page, group: Option<Group>) {
        self.change(|view| (view.page, view.group) = (page, group.unwrap_or(view.group)));
    }

    /// Something lies in a folder that the user has not allowed. Whoever opens the settings now wants to see the folders.
    fn has_looked_outside(&self) {
        if locked(&self.view).page != Page::Settings {
            self.change(|view| view.group = Group::Folders);
        }
    }

    /// The user has emptied the page "Activity". The server has done so already.
    pub fn forget_the_activity(&self) {
        history::forget(&self.settings);
    }

    /// The user has clicked on one of the pages from which an answer comes. No other address can be opened this way.
    pub fn open_source(&self, address: &str) {
        let known = locked(&self.view).sources.iter().any(|source| source.url == address);
        if known && web::check(address).is_ok() {
            win::open_page(address);
        }
    }

    // -- Activity -------------------------------------------------------------------------------

    /// What the assistant has done, the newest first (13.4).
    pub async fn activity(&self, before: Option<i64>) -> Result<Lines, String> {
        let now = system::now();
        match self.session.activity(before).await {
            Ok(page) => Ok(history::lines(&self.settings, page, before.is_none(), now)),
            // Without a connection, what was there the last time is better than nothing. Any other error is said as it is.
            Err(error) => match history::kept(&self.settings, now) {
                Some(kept) if before.is_none() && error == ApiError::Offline => Ok(kept),
                _ => Err(error.message().to_owned()),
            },
        }
    }

    /// Takes something back that was moved, renamed or sent to the Recycle Bin (10.7). Returns what came of it.
    pub async fn undo(&self, id: String) -> Result<String, String> {
        // The page asks for the list anew, to see what can still be undone.
        let result = self.take_back(id).await.map(|result| result.summary);
        result.ok_or_else(|| "It could not be undone now. Try again.".to_owned())
    }

    /// The same, for whoever has to know whether it has worked. Nothing if nobody could do it.
    pub async fn take_back(&self, id: String) -> Option<ActionResult> {
        let (tell, hear) = mpsc::channel();
        self.order(Order::Undo { id, tell });
        spawn_blocking(move || hear.recv()).await.ok().and_then(Result::ok)
    }

    // -- What the user has set ------------------------------------------------------------------

    fn rules_have_changed(&self) {
        self.change(|view| view.rules = Rules::open(&self.settings));
        self.follow_the_folders();
    }

    /// The index of names holds what is in the allowed folders, and nothing else.
    pub fn follow_the_folders(&self) {
        if let Some(doing) = self.doing.get() {
            doing.keeper.follow(&hands::folders(&self.settings));
        }
    }

    /// From now on, the user is asked again.
    pub fn ask_again(&self, kind: Kind) {
        hands::always_allow(&self.settings, kind, false);
        self.rules_have_changed();
    }

    pub fn switch_folder(&self, which: Known, on: bool) {
        rules::switch(&self.settings, which, on);
        self.rules_have_changed();
    }

    /// Lets the user choose a folder in the window of Windows for that. Returns when it is closed.
    pub async fn add_folder(&self) -> Result<(), String> {
        let owner = self.surfaces.main_handle();
        let chosen = spawn_blocking(move || win::choose_folder(owner)).await.ok().flatten();
        let Some(chosen) = chosen else { return Ok(()) };
        let checked = spawn_blocking(move || files::may_allow(&chosen).map_err(|refused| (refused, chosen))).await;
        match checked.map_err(|_| "Windows did not answer. Try again.".to_owned())? {
            Ok(path) => {
                rules::add(&self.settings, &path);
                self.rules_have_changed();
                Ok(())
            }
            Err((refused, chosen)) => Err(refused.result(name_of(&chosen)).summary),
        }
    }

    pub fn remove_folder(&self, path: &str) {
        rules::remove(&self.settings, path);
        self.rules_have_changed();
    }

    // -- Reminders ------------------------------------------------------------------------------

    /// Shows every reminder and every timer at its time, also without a connection (action 30).
    pub async fn watch_the_clock(&self) {
        loop {
            let next = locked(&self.reminders).next();
            let wait = async {
                match next {
                    Some(at) => {
                        let left = u64::try_from(at.saturating_sub(system::now())).unwrap_or(0);
                        tokio::time::sleep(Duration::from_nanos(left.saturating_mul(100)).min(LOOK_AGAIN)).await;
                    }
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = wait => {}
                () = self.rings.notified() => {}
            }
            let due = {
                let (mut reminders, now) = self.reminders_now();
                reminders.due(now, system::offset(now))
            };
            for one in due {
                self.remind(one).await;
            }
        }
    }

    /// The reminders, and the time. If the clock of the PC has been set since the last look, everything that waits is moved by as much first.
    /// So whoever notes a time has to come this way as well: what is noted after a jump must not be moved by it.
    fn reminders_now(&self) -> (MutexGuard<'_, Reminders>, FileTime) {
        /// More than this in one go is no correction of a clock that runs a little fast.
        const A_JUMP: Duration = Duration::from_secs(5);
        let mut reminders = locked(&self.reminders);
        let mut looked = locked(&self.looked_at_the_clock);
        let now = system::now();
        if let Some((said, at)) = *looked {
            // This one also counts while the PC sleeps, and nobody can set it.
            let passed = i64::try_from(at.elapsed().as_nanos() / 100).unwrap_or(i64::MAX);
            let jump = now.saturating_sub(said).saturating_sub(passed);
            if u128::from(jump.unsigned_abs()) * 100 > A_JUMP.as_nanos() {
                self.log.event("clock.moved");
                reminders.moved(jump);
            }
        }
        *looked = Some((now, Instant::now()));
        (reminders, now)
    }

    async fn remind(&self, Due { id, due_at, title, text }: Due) {
        self.log.event("reminder.shown");
        let (message, v, ts) = envelope();
        let shown = ReminderShownMessage { id: message, v, ts, reminder_id: id.clone(), due_at };
        self.send(LinkCommand::Send(Box::new(AppToServer::ReminderShown(shown))));
        // The assistant says it as well, if it can and may speak now. The notification has its own sound in any case: the server may refuse the
        // voice, for example when the minutes of the day are used up, and nobody may miss a timer for that.
        let speaks = {
            let view = locked(&self.view);
            view.online && view.can_talk
        };
        let speaks = speaks && !self.locked.load(SeqCst) && !self.is_night() && self.wants_quiet().is_none();
        let toast = Toast { id: id.clone(), title: title.clone(), text: text.clone() };
        let seen = spawn_blocking(move || toast::show(APP_ID, &toast)).await.is_ok_and(|shown| shown.is_ok());
        if !seen {
            // The user has switched the notifications off, and still wants to be reminded.
            self.log.event("reminder.no_notification");
            self.nudge(format!("{title}: {text}"));
        }
        if speaks {
            self.talk(Event::Announce(id));
        }
    }

    /// Begins to hear what the user clicks on in notifications. If Windows has started the app for a click, it waits for this. Never on
    /// the main thread.
    pub fn listen_to_toasts(&self) {
        let picture = self.folder.join(PICTURE);
        let Ok(program) = std::env::current_exe() else { return };
        if !picture.exists() {
            let _ = std::fs::write(&picture, include_bytes!("../../../brand/app-icon/beckon-app-icon-rounded.png"));
        }
        if toast::introduce(APP_ID, Path::new(&program), &picture).is_err() {
            self.log.event("notifications.unknown");
        }
        let handle = self.handle.clone();
        match toast::listen(move |id, click| handle.state::<Self>().clicked(id, click)) {
            Ok(listening) => *locked(&self.clicks) = Some(listening),
            Err(_) => self.log.event("notifications.deaf"),
        }
    }

    fn clicked(&self, id: String, click: Click) {
        let (answer, minutes) = match click {
            Click::Done => (ReminderAnswerAnswer::Done, None),
            Click::Snooze => {
                let (mut reminders, now) = self.reminders_now();
                reminders.snooze(&id, SNOOZE_MINUTES, now);
                drop(reminders);
                self.rings.notify_one();
                (ReminderAnswerAnswer::Snooze, Some(SNOOZE_MINUTES))
            }
            Click::Open => return self.open_main(),
        };
        let (message, v, ts) = envelope();
        let answer = ReminderAnswerMessage { id: message, v, ts, reminder_id: id, answer, minutes };
        // The click may have started the app, and then there is no connection yet. Without this answer, the server would believe that the
        // reminder is over, and its next list would take it away again.
        let mut waiting = locked(&self.unsent);
        if !self.send(LinkCommand::Send(Box::new(AppToServer::ReminderAnswer(answer.clone())))) {
            waiting.push(answer);
        }
    }

    /// There is a connection now, or there will be one. What the user has clicked before goes first.
    pub fn send_the_unsent(&self) {
        for answer in locked(&self.unsent).drain(..) {
            self.send(LinkCommand::Send(Box::new(AppToServer::ReminderAnswer(answer))));
        }
    }

    /// The server has said what comes in the next days.
    pub fn take_reminders(&self, all: &[UpcomingReminder]) {
        let (mut reminders, now) = self.reminders_now();
        reminders.hear(all, now);
        drop(reminders);
        self.rings.notify_one();
    }

    /// Emails that were made ready more than a day ago are not needed any more.
    pub fn clear_old_drafts(&self) {
        let drafts = self.folder.join(DRAFTS);
        spawn_blocking(move || file_rules::clear_drafts(&drafts, file_rules::A_DRAFT_STAYS));
    }

    /// Nobody is signed in any more. What the last user wanted to be reminded of, their tasks and their emails are nobody else's business.
    pub fn forget_the_user(&self) {
        self.with_tasks(|tasks, _| tasks.forget());
        locked(&self.nudges).forget();
        locked(&self.reminders).forget();
        locked(&self.unsent).clear();
        self.rings.notify_one();
        let drafts = self.folder.join(DRAFTS);
        spawn_blocking(move || {
            let _ = toast::clear(APP_ID);
            file_rules::clear_drafts(&drafts, Duration::ZERO);
        });
    }

    /// Something was added to the list of what was done.
    pub fn activity_added(&self, item: ActivityItem) {
        // Tips and "Try saying" are about what the user does not know yet (13.8).
        locked(&self.nudges).used(&item.action);
        let line = history::line(&self.settings, item, system::now());
        self.tell(MAIN, AppEvent::Activity { line: Box::new(line) });
    }
}
