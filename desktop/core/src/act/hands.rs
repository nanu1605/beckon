//! Does what the server asks for, one thing after the other (spec 10). Whoever has sent a request, it is checked here: against the list
//! of actions, the allowed folders and the rules for approvals. What the user has to approve waits on a card, and nothing else waits
//! for it.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    },
    time::Duration,
};

use beckon_protocol::{
    actions::{ActionCall, ActionTier, BeckonControlParameters},
    protocol::{
        Acting, ActionRequestMessage, ActionResult, ActionResultMessage, ActivityReportMessage, AppToServer,
        ApprovalOpenMessage, ApprovalOutcome, ApprovalQuestion, ApprovalResolvedAnsweredOn, ApprovalResolvedMessage,
        ResultCode, Source, Tier,
    },
};
use serde::Serialize;
use serde_json::{Value, json};

use super::{
    approval::{self, Answer, Kind, Needs, Question, WAITS},
    documents,
    index::Index,
    pc::Pc,
    refs::Refs,
    results::{Or, ends_of, for_the_user, not},
    scope::{Folders, Known},
    undo::UndoLog,
};
use crate::{link::envelope, secret::new_uuid, settings::Settings};

/// Where the settings keep what the user has always allowed, and the folders.
pub const ALWAYS: &str = "always_allow";
pub const FOLDERS: &str = "folders";
/// So long before the PC sleeps or shuts down, the user can stop it (10.3).
pub(super) const BEFORE_SLEEP: Duration = Duration::from_secs(5);
pub(super) const BEFORE_POWER: Duration = Duration::from_secs(10);
/// For so long, text from outside counts in a conversation that is taken up again. The server remembers one for twelve hours.
const REMEMBERED: Duration = Duration::from_secs(12 * 3_600);

/// What a card beside the orb shows (13.1).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Card {
    Question(Question),
    /// Something happens in a few seconds, unless the user stops it. `text` goes on with "in 5 seconds".
    Countdown {
        id: String,
        text: String,
        seconds: u64,
    },
}

/// Something that an action has found, for the screen. A click on it opens it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub reference: String,
    pub name: String,
    pub folder: String,
    pub is_folder: bool,
}

/// What a request can bring that is too large for a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Content {
    Text,
    Jpeg,
}

/// The rest of the app, as the actions need it.
pub trait Outside: Send + 'static {
    /// The time since the app has started.
    fn clock(&self) -> Duration;
    fn send(&self, message: AppToServer);
    /// Takes something to the server that belongs to a request. Returns when the server does not need it any more, and whether it has
    /// arrived. `about` is what a model has to know about it.
    fn upload(&self, request: &str, kind: Content, content: Vec<u8>, about: &str) -> bool;
    fn show(&self, card: Option<Card>);
    /// What was found last. An empty list takes it away.
    fn found(&self, items: Vec<Shown>);
    /// Something that the user should know although nobody waits for it any more.
    fn tell(&self, text: &str);
    /// Something is being done now. As long as what this returns lives, the app does not end in the middle of it, and the server hears that
    /// the PC is still at this request: moving a film to another disk takes minutes. A click in the app has no request.
    fn working(&self, request: Option<&str>) -> Box<dyn Send>;
    /// The name of the app that the user works in. Never the title of its window, which can name a document or a person.
    fn front(&self, app: Option<String>);
    /// The app itself: its window, the character, the microphone (10.6).
    fn control(&self, wish: &BeckonControlParameters) -> ActionResult;
}

/// What comes in. All of it is done one after the other.
#[derive(Debug)]
pub enum Order {
    Request(Box<ActionRequestMessage>),
    /// The user has said stop: a question for an approval closes, and a countdown ends. This is the id of the request.
    Cancel(String),
    /// The same for all of them, with the shortcut.
    StopEverything,
    /// The user has pressed a button on the card.
    Answer {
        id: String,
        answer: Answer,
    },
    /// The user has clicked on something that was found.
    Open(String),
    /// The user has clicked on Undo.
    Undo {
        id: String,
        tell: Sender<ActionResult>,
    },
    /// The user has finished a sentence with this last word.
    Asked(Duration),
    /// What the server allows.
    Limits(Limits),
    /// A conversation begins or goes on. The assistant has to know which app is in front, or "close this" means nothing to it.
    Front,
}

/// Gives orders from any thread.
#[derive(Clone)]
pub struct Orders {
    sender: Sender<Order>,
    stop: Arc<AtomicBool>,
}

impl Orders {
    pub fn give(&self, order: Order) {
        // What is being typed right now ends at once, and does not wait for its turn.
        if matches!(order, Order::Cancel(_) | Order::StopEverything) {
            self.stop.store(true, SeqCst);
        }
        let _ = self.sender.send(order);
    }
}

pub(super) type Work<P, O> = Box<dyn FnOnce(&mut Hands<P, O>) -> ActionResult + Send>;

/// An action that was checked and is ready to be done.
pub(super) struct Act<P, O> {
    pub tier: ActionTier,
    pub kind: Option<Kind>,
    /// For the card: one line, everything that it is about, and what the user should know.
    pub question: String,
    pub details: Vec<String>,
    pub note: Option<&'static str>,
    pub countdown: Option<Countdown>,
    pub work: Work<P, O>,
}

pub(super) struct Countdown {
    pub text: &'static str,
    pub lasts: Duration,
    /// The assistant speaks while it counts, so this is its result.
    pub result: ActionResult,
}

impl<P, O> Act<P, O> {
    /// Everybody may do this at any time. The question is for the case that somebody else demands one.
    pub fn everyday(
        question: impl Into<String>,
        work: impl FnOnce(&mut Hands<P, O>) -> ActionResult + Send + 'static,
    ) -> Self {
        Self {
            tier: ActionTier::Everyday,
            kind: None,
            question: question.into(),
            details: Vec::new(),
            note: None,
            countdown: None,
            work: Box::new(work),
        }
    }
}

/// Whose wish it is, and so who hears how it ends.
#[derive(Clone, Debug)]
enum For {
    Server {
        request: String,
        action: String,
    },
    /// A click in the app.
    App {
        action: &'static str,
    },
}

impl For {
    fn is(&self, id: &str) -> bool {
        matches!(self, Self::Server { request, .. } if request == id)
    }
}

struct Waiting<P, O> {
    question: Question,
    act: Act<P, O>,
    wish: For,
    may_always: Option<Kind>,
    until: Duration,
}

struct Counting<P, O> {
    id: String,
    text: &'static str,
    until: Duration,
    seconds: u64,
    wish: For,
    work: Work<P, O>,
}

pub struct Hands<P, O> {
    pub(super) pc: P,
    pub(super) app: O,
    pub(super) index: Arc<Index>,
    pub(super) refs: Refs,
    pub(super) undo: UndoLog,
    pub(super) settings: Settings,
    pub(super) limits: Limits,
    /// Set while something is to stop in the middle.
    pub(super) stop: Arc<AtomicBool>,
    /// Conversations into which this PC has given text from a file, the screen or the clipboard, and until when that counts (10.4).
    outside: HashMap<String, Duration>,
    /// The first one is on the card.
    waiting: VecDeque<Waiting<P, O>>,
    counting: Option<Counting<P, O>>,
    shown: Option<Card>,
    last_word: Option<Duration>,
}

/// Numbers that the owner can change on the server (10.3).
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub items_to_delete: usize,
    pub bytes_to_read: u64,
    /// How much of a document is read.
    pub document: documents::Limits,
}

impl From<&Acting> for Limits {
    fn from(acting: &Acting) -> Self {
        Self {
            items_to_delete: usize::try_from(acting.delete_at_most).unwrap_or(1),
            bytes_to_read: acting.read_megabytes.max(1).unsigned_abs() * 1024 * 1024,
            document: documents::Limits {
                pages: usize::try_from(acting.read_pages).unwrap_or(1),
                words: usize::try_from(acting.read_words).unwrap_or(100),
                ..documents::Limits::default()
            },
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self { items_to_delete: 200, bytes_to_read: 20 * 1024 * 1024, document: documents::Limits::default() }
    }
}

/// A request that is being checked.
pub(super) struct Request<'a> {
    pub id: &'a str,
    pub conversation: &'a str,
    pub source: Source,
}

impl<P: Pc, O: Outside> Hands<P, O> {
    pub fn new(pc: P, app: O, index: Arc<Index>, settings: Settings) -> (Self, Orders, Receiver<Order>) {
        let stop = Arc::new(AtomicBool::new(false));
        let (sender, orders) = channel();
        let hands = Self {
            pc,
            app,
            index,
            refs: Refs::default(),
            undo: UndoLog::new(settings.clone()),
            settings,
            limits: Limits::default(),
            stop: Arc::clone(&stop),
            outside: HashMap::new(),
            waiting: VecDeque::new(),
            counting: None,
            shown: None,
            last_word: None,
        };
        (hands, Orders { sender, stop }, orders)
    }

    /// Works until nobody can give an order any more. This is for a thread of its own.
    pub fn run(mut self, orders: &Receiver<Order>) {
        loop {
            let wait = self.next().map(|at| at.saturating_sub(self.app.clock()));
            let order = match wait {
                Some(wait) => orders.recv_timeout(wait),
                None => orders.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match order {
                Ok(order) => self.follow(order),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            self.look_at_the_clock();
        }
    }

    /// When something is due next.
    fn next(&self) -> Option<Duration> {
        self.waiting.iter().map(|one| one.until).chain(self.counting.as_ref().map(|one| one.until)).min()
    }

    pub fn follow(&mut self, order: Order) {
        match order {
            Order::Request(request) => self.request(*request),
            Order::Cancel(id) => {
                self.take_back(|wish| wish.is(&id));
                self.stop.store(false, SeqCst);
            }
            Order::StopEverything => {
                self.take_back(|_| true);
                self.stop.store(false, SeqCst);
            }
            Order::Answer { id, answer } => self.answered(&id, answer),
            Order::Open(reference) => {
                let act = self.open_found(&reference);
                self.go_on(For::App { action: "files.open" }, act, false, None, false);
            }
            Order::Undo { id, tell } => {
                let still = self.app.working(None);
                let result = self.undo(&id);
                self.report("undo_last", &result);
                let _ = tell.send(ActionResult { summary: for_the_user(&result.summary), ..result });
                drop(still);
            }
            Order::Asked(last_word) => self.last_word = Some(last_word),
            Order::Limits(limits) => self.limits = limits,
            Order::Front => {
                let front = self.pc.in_use().map(|window| self.name_of_window(&window));
                self.app.front(front);
            }
        }
        self.show_card();
    }

    /// Ends what has waited for too long, and does what was counted down.
    pub fn look_at_the_clock(&mut self) {
        let now = self.app.clock();
        while let Some(at) = self.waiting.iter().position(|one| now >= one.until) {
            let Some(one) = self.waiting.remove(at) else { break };
            self.resolved(&one.question.id, ApprovalOutcome::TimedOut);
            self.answer(
                &one.wish,
                not(ResultCode::Timeout, "The user has not answered the question on the card, so nothing was done."),
            );
        }
        if self.counting.as_ref().is_some_and(|one| now >= one.until)
            && let Some(one) = self.counting.take()
        {
            // The card has to be gone before the PC sleeps.
            self.show_card();
            let result = (one.work)(self);
            if !result.ok {
                // The assistant has already said that it would happen.
                self.app.tell(&for_the_user(&result.summary));
                self.report(action_of(one.text), &result);
            }
        }
        self.show_card();
    }

    fn request(&mut self, message: ActionRequestMessage) {
        let ActionRequestMessage {
            id,
            action,
            parameters,
            source,
            untrusted_content,
            conversation_id,
            must_ask,
            unattended,
            ..
        } = message;
        let wish = For::Server { request: id.clone(), action: action.clone() };
        let call =
            serde_json::from_value::<ActionCall>(json!({ "action": action, "parameters": Value::Object(parameters) }));
        let conversation = conversation_id.unwrap_or_default();
        let act = match call {
            Ok(call) => self.check(call, &Request { id: &id, conversation: &conversation, source }),
            // Unknown parameters are refused like unknown actions (17.5).
            Err(_) => {
                Err(not(ResultCode::NotSupported, "This version of the app cannot do that, so nothing was done."))
            }
        };
        let now = self.app.clock();
        let outside = untrusted_content || self.outside.get(&conversation).is_some_and(|until| now < *until);
        self.go_on(wish, act, outside, must_ask, unattended.unwrap_or(false));
    }

    /// What was checked is done now, or waits for the user. `alone`: nobody may be there, because a routine runs at its time.
    fn go_on(&mut self, wish: For, act: Or<Act<P, O>>, outside: bool, must_ask: Option<String>, alone: bool) {
        let act = match act {
            Ok(act) => act,
            Err(result) => return self.answer(&wish, result),
        };
        let allowed = self.always_allowed();
        let Needs::Approval { may_always } = approval::needs(act.tier, act.kind, &allowed, outside, must_ask.is_some())
        else {
            return self.begin(wish, act);
        };
        if alone {
            let why = "This needs the user's approval, and a routine that runs by itself never asks for one. So it was not done.";
            return self.answer(&wish, not(ResultCode::NotSupported, why));
        }
        let always_was_set = act.kind.is_some_and(|kind| allowed.contains(&kind));
        let why = must_ask.or_else(|| (outside && always_was_set).then(|| approval::OUTSIDE.to_owned()));
        let question = Question {
            id: new_uuid(),
            text: act.question.clone(),
            details: act.details.clone(),
            always: may_always.map(Kind::covers),
            note: why.or_else(|| act.note.map(str::to_owned)),
            dangerous: act.tier == ActionTier::Dangerous,
        };
        if let For::Server { request, action } = &wish {
            self.ask_the_server_to_wait(request, action, act.tier, &question);
        }
        let until = self.app.clock() + WAITS;
        self.waiting.push_back(Waiting { question, act, wish, may_always, until });
    }

    fn ask_the_server_to_wait(&self, request: &str, action: &str, tier: ActionTier, question: &Question) {
        let (id, v, ts) = envelope();
        self.app.send(AppToServer::ApprovalOpen(ApprovalOpenMessage {
            id,
            v,
            ts,
            approval: ApprovalQuestion {
                approval_id: question.id.clone(),
                request_id: request.to_owned(),
                action: action.to_owned(),
                tier: match tier {
                    ActionTier::Everyday => Tier::Everyday,
                    ActionTier::Risky => Tier::Risky,
                    ActionTier::Dangerous => Tier::Dangerous,
                },
                question: ends_of(&question.text, 440, 50),
                details: question.details.iter().take(500).map(|one| ends_of(one, 440, 50)).collect(),
                may_always_allow: question.always.is_some(),
                always_allow_covers: question.always.map(str::to_owned),
                expires_at: crate::link::in_a_while(WAITS),
            },
        }));
    }

    fn answered(&mut self, id: &str, answer: Answer) {
        if self.counting.as_ref().is_some_and(|one| one.id == id) {
            return self.stop_counting();
        }
        let Some(at) = self.waiting.iter().position(|one| one.question.id == id) else { return };
        let Some(one) = self.waiting.remove(at) else { return };
        let always = one.may_always.filter(|_| answer == Answer::Always);
        self.resolved(
            id,
            match answer {
                Answer::Cancel => ApprovalOutcome::Cancelled,
                // The page never offers it where it may not be.
                Answer::Always if always.is_some() => ApprovalOutcome::Always,
                Answer::Once | Answer::Always => ApprovalOutcome::Once,
            },
        );
        if answer == Answer::Cancel {
            return self
                .answer(&one.wish, not(ResultCode::Denied, "The user has not allowed it, so nothing was done."));
        }
        if let Some(kind) = always {
            self.always_allow(kind, true);
        }
        self.begin(one.wish, one.act);
    }

    fn begin(&mut self, wish: For, act: Act<P, O>) {
        let Some(Countdown { text, lasts, result }) = act.countdown else {
            let still = self.app.working(if let For::Server { request, .. } = &wish { Some(request) } else { None });
            let result = (act.work)(self);
            self.answer(&wish, result);
            return drop(still);
        };
        // Two at a time make no sense: whoever wants to shut down now does not want to sleep any more.
        self.stop_counting();
        self.answer(&wish, result);
        self.counting = Some(Counting {
            id: new_uuid(),
            text,
            until: self.app.clock() + lasts,
            seconds: lasts.as_secs(),
            wish,
            work: act.work,
        });
    }

    /// The user does not want it any more.
    fn take_back(&mut self, which: impl Fn(&For) -> bool) {
        while let Some(at) = self.waiting.iter().position(|one| which(&one.wish)) {
            let Some(one) = self.waiting.remove(at) else { break };
            self.resolved(&one.question.id, ApprovalOutcome::Cancelled);
            self.answer(&one.wish, not(ResultCode::Cancelled, "The user has cancelled it, so nothing was done."));
        }
        if self.counting.as_ref().is_some_and(|one| which(&one.wish)) {
            self.stop_counting();
        }
    }

    fn stop_counting(&mut self) {
        if let Some(one) = self.counting.take() {
            let what = match one.text {
                SLEEPING => "The PC stays awake",
                LOCKING => "The PC stays open",
                _ => "The PC stays on",
            };
            self.report(
                action_of(one.text),
                &not(ResultCode::Cancelled, format!("{what}, because the user has stopped it.")),
            );
        }
    }

    fn answer(&mut self, wish: &For, result: ActionResult) {
        match wish {
            For::Server { request, .. } => {
                let waited = self.last_word.take().map(|from| self.app.clock().saturating_sub(from));
                let (id, v, ts) = envelope();
                self.app.send(AppToServer::ActionResult(ActionResultMessage {
                    id,
                    v,
                    ts,
                    request_id: request.clone(),
                    result,
                    waited_ms: waited.and_then(|waited| i64::try_from(waited.as_millis()).ok()),
                }));
            }
            For::App { action } => {
                if !result.ok {
                    self.app.tell(&for_the_user(&result.summary));
                }
                self.report(action, &result);
            }
        }
    }

    /// Something that the server has not asked for, for the page "Activity".
    fn report(&self, action: &str, result: &ActionResult) {
        let (id, v, ts) = envelope();
        self.app.send(AppToServer::ActivityReport(ActivityReportMessage {
            id,
            v,
            ts,
            action: action.to_owned(),
            summary: result.summary.clone(),
            code: result.code,
        }));
    }

    fn resolved(&self, approval: &str, outcome: ApprovalOutcome) {
        let (id, v, ts) = envelope();
        let answered_on = if outcome == ApprovalOutcome::TimedOut {
            ApprovalResolvedAnsweredOn::Nobody
        } else {
            ApprovalResolvedAnsweredOn::Pc
        };
        self.app.send(AppToServer::ApprovalResolved(ApprovalResolvedMessage {
            id,
            v,
            ts,
            approval_id: approval.to_owned(),
            outcome,
            answered_on,
        }));
    }

    fn show_card(&mut self) {
        let counting = self.counting.as_ref();
        let card =
            counting.map(|one| Card::Countdown { id: one.id.clone(), text: one.text.to_owned(), seconds: one.seconds });
        let card = card.or_else(|| self.waiting.front().map(|one| Card::Question(one.question.clone())));
        if card != self.shown {
            self.app.show(card.clone());
            self.shown = card;
        }
    }

    /// Text from a file, the screen or the clipboard is in this conversation now, so every risky action asks again (10.4).
    pub(super) fn mark_outside(&mut self, conversation: &str) {
        let now = self.app.clock();
        self.outside.retain(|_, until| now < *until);
        self.outside.insert(conversation.to_owned(), now + REMEMBERED);
    }

    fn always_allowed(&self) -> Vec<Kind> {
        always_allowed(&self.settings)
    }

    fn always_allow(&self, kind: Kind, on: bool) {
        always_allow(&self.settings, kind, on);
    }

    pub(super) fn folders(&self) -> Folders {
        folders(&self.settings)
    }

    /// The names of the allowed folders, for people.
    pub(super) fn places(&self) -> Vec<(String, String)> {
        let folders = self.folders();
        let known = Known::ALL.into_iter().filter_map(|which| Some((self.pc.known(which)?, which.name().to_owned())));
        let added = folders.added.iter().map(|path| (path.clone(), super::scope::label(path, &[])));
        known.chain(added).collect()
    }

    // -- Checking -------------------------------------------------------------------------------

    /// Looks at a request, and gets it ready. Nothing has happened after this.
    fn check(&mut self, call: ActionCall, request: &Request<'_>) -> Or<Act<P, O>> {
        match call {
            ActionCall::AppOpen(wish) => self.open_app(wish),
            ActionCall::AppClose(wish) => self.close_app(&wish),
            ActionCall::AppSwitch(wish) => self.switch(&wish),
            ActionCall::AppMinimise(wish) => self.resize(&wish),
            ActionCall::SystemVolume(wish) => {
                Ok(Act::everyday("Change the volume?", move |hands: &mut Self| hands.pc.volume(&wish)))
            }
            ActionCall::SystemMedia(wish) => {
                Ok(Act::everyday("Control what is playing?", move |hands: &mut Self| hands.pc.media(&wish)))
            }
            ActionCall::SystemBrightness(wish) => {
                Ok(Act::everyday("Change the brightness?", move |hands: &mut Self| hands.pc.brightness(&wish)))
            }
            ActionCall::SystemBluetooth(wish) => {
                Ok(Act::everyday("Switch Bluetooth?", move |hands: &mut Self| hands.pc.bluetooth(&wish)))
            }
            ActionCall::SystemLock(_) => Ok(self.lock(request)),
            ActionCall::SystemSleep(_) => self.sleep(),
            ActionCall::SystemPower(wish) => Ok(Self::power(wish.mode)),
            ActionCall::SystemScreenshot(wish) => Ok(Act::everyday("Take a screenshot?", move |hands: &mut Self| {
                hands.screenshot(wish.area).unwrap_or_else(|result| result)
            })),
            ActionCall::FilesFind(wish) => Ok(Act::everyday("Look for files?", move |hands: &mut Self| {
                hands.find(&wish).unwrap_or_else(|result| result)
            })),
            ActionCall::FilesOpen(wish) => self.open_file(&wish),
            ActionCall::FilesNewFolder(wish) => self.new_folder(&wish),
            ActionCall::FilesMoveRename(wish) => self.move_files(&wish),
            ActionCall::FilesDelete(wish) => self.delete(&wish),
            ActionCall::FilesRead(wish) => self.read_file(&wish, request),
            ActionCall::CreateSpreadsheet(wish) => self.spreadsheet(wish),
            ActionCall::CreateDocument(wish) => self.document(wish),
            ActionCall::CreateNote(wish) => self.note(wish),
            ActionCall::CreateEmailDraft(wish) => self.email(&wish),
            ActionCall::WebOpen(wish) => Self::open_page(&wish),
            ActionCall::WebSearchPlay(wish) => Ok(self.search(&wish)),
            ActionCall::ScreenExplain(wish) => Ok(self.look(wish.area, request)),
            ActionCall::Clipboard(wish) => self.clipboard(wish, request),
            ActionCall::TypeText(wish) => Self::type_text(wish),
            ActionCall::PcStatus(_) => {
                Ok(Act::everyday("Look at how the PC is doing?", |hands: &mut Self| hands.pc.status()))
            }
            ActionCall::PcSlow(_) => {
                Ok(Act::everyday("Look at what slows the PC?", |hands: &mut Self| hands.pc.slow()))
            }
            ActionCall::UndoLast(_) => {
                Ok(Act::everyday("Undo the last change?", |hands: &mut Self| match hands.undo.last(hands.pc.now()) {
                    Some(id) => hands.undo(&id),
                    None => not(
                        ResultCode::NotFound,
                        "There is no move, rename or deletion of the last 30 days that could be undone.",
                    ),
                }))
            }
            ActionCall::BeckonControl(wish) => {
                Ok(Act::everyday("Change something in the app?", move |hands: &mut Self| hands.app.control(&wish)))
            }
            // The server does these itself, or they come with a later version.
            ActionCall::WebLiveAnswer(_)
            | ActionCall::WebResearchReport(_)
            | ActionCall::Reminders(_)
            | ActionCall::Memory(_)
            | ActionCall::Routines(_)
            | ActionCall::PhoneSendScreenshot(_)
            | ActionCall::PhoneSendFile(_)
            | ActionCall::StartTask(_)
            | ActionCall::TaskControl(_) => {
                Err(not(ResultCode::NotSupported, "This version of the app cannot do that, so nothing was done."))
            }
        }
    }
}

pub(super) const SLEEPING: &str = "Sleeping";
pub(super) const SHUTTING_DOWN: &str = "Shutting down";
pub(super) const RESTARTING: &str = "Restarting";
pub(super) const LOCKING: &str = "Locking";

/// Which action a countdown belongs to.
fn action_of(text: &str) -> &'static str {
    match text {
        SLEEPING => "system.sleep",
        LOCKING => "system.lock",
        _ => "system.power",
    }
}

pub fn always_allowed(settings: &Settings) -> Vec<Kind> {
    settings.get(ALWAYS).unwrap_or_default().split(',').filter_map(Kind::from_key).collect()
}

/// The user allows a kind of action for good, or takes that back.
pub fn always_allow(settings: &Settings, kind: Kind, on: bool) {
    let mut all = always_allowed(settings);
    all.retain(|known| *known != kind);
    if on {
        all.push(kind);
    }
    settings.set(ALWAYS, &all.iter().map(|kind| kind.key()).collect::<Vec<_>>().join(","));
}

pub fn folders(settings: &Settings) -> Folders {
    settings.get(FOLDERS).and_then(|saved| serde_json::from_str(&saved).ok()).unwrap_or_default()
}

pub fn set_folders(settings: &Settings, folders: &Folders) -> bool {
    serde_json::to_string(folders).is_ok_and(|text| settings.set(FOLDERS, &text))
}
