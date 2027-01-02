//! Does what the server asks for, one thing after the other (spec 10). Whoever has sent a request, it is checked here: against the list
//! of actions, the allowed folders and the rules for approvals. What the user has to approve waits on a card, and nothing else waits
//! for it.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel},
    },
    thread,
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
    results::{Or, ends_of, for_the_server, for_the_user, not},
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
/// After a stop, a routine does nothing more, unless the user has said something new since then.
const STAYS_STOPPED: Duration = Duration::from_secs(30);
/// By then, the server has sent the next step of a routine.
const NEXT_STEP: Duration = Duration::from_secs(3);
/// Almost everything is moved or deleted by then. What takes longer goes on beside everything else.
const SOON: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 1_000 });
/// So often, somebody looks whether that is over.
const LOOKS: Duration = Duration::from_millis(150);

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

/// A report that the assistant has written and that is still there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Report {
    pub reference: String,
    pub name: String,
    pub folder: String,
    /// When it was changed last, in UTC, such as 2026-12-28T10:00:00.000Z.
    pub at: String,
    pub bytes: u64,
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
    /// The same for everything that waits for the user, whoever has asked for it.
    CancelWaiting,
    /// The same with the shortcut. What waits for its turn is not done either.
    StopEverything,
    /// The user has pressed a button on the card.
    Answer {
        id: String,
        answer: Answer,
    },
    /// The user has clicked on something that was found.
    Open(String),
    /// The same, but they want to see it in its folder.
    Show(String),
    /// The page "Research" wants to know which reports are there (13.4).
    Reports(Sender<Vec<Report>>),
    /// How many files lie in Downloads, for a nudge (13.8). Nothing if the assistant may not look there.
    Downloads(Sender<Option<usize>>),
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
    /// Something stands in the quick lane.
    Look,
}

/// An order, and how often the user had stopped everything when it was given.
#[derive(Debug)]
pub struct Given {
    order: Order,
    stops: u64,
}

/// The quick lane. While a film goes to another disk, everything else waits for its turn. But a button on the card and a "stop" must not:
/// a countdown would end in the meantime, and what the user has just stopped would be done.
#[derive(Default)]
pub(super) struct Lane {
    quick: Mutex<Quick>,
    /// Set while something is to stop in the middle, such as typing.
    pub stop: AtomicBool,
}

#[derive(Default)]
struct Quick {
    orders: VecDeque<Order>,
    /// The request that is being done now. Empty for a click.
    now: Option<String>,
    stops: u64,
}

impl Lane {
    fn quick(&self) -> MutexGuard<'_, Quick> {
        self.quick.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Something begins, unless the user has stopped it by now. False if so.
    fn begin(&self, request: &str) -> bool {
        let mut quick = self.quick();
        if quick.orders.iter().any(|order| order.ends(request)) {
            return false;
        }
        quick.now = Some(request.to_owned());
        self.stop.store(false, SeqCst);
        true
    }

    fn end(&self) {
        self.quick().now = None;
        self.stop.store(false, SeqCst);
    }
}

impl Order {
    /// Whether what is done for this request ends in the middle.
    fn ends(&self, request: &str) -> bool {
        matches!(self, Self::StopEverything) || matches!(self, Self::Cancel(id) if id == request)
    }

    /// An app that is about to end begins nothing any more. Most of what comes then is simply not done. But a task has to hear that the PC goes
    /// away: then it waits for the next start, and does not take it for a failure.
    pub fn at_the_end(&self) -> Option<AppToServer> {
        let Self::Request(request) = self else { return None };
        let why = "The app is about to end on this PC, so nothing was done.";
        let result = (request.source == Source::Task).then(|| not(ResultCode::Offline, why))?;
        let (id, v, ts) = envelope();
        Some(AppToServer::ActionResult(ActionResultMessage {
            id,
            v,
            ts,
            request_id: request.id.clone(),
            result,
            waited_ms: None,
        }))
    }

    fn is_quick(&self) -> bool {
        matches!(self, Self::Cancel(_) | Self::CancelWaiting | Self::StopEverything | Self::Answer { .. })
    }
}

/// Gives orders from any thread.
#[derive(Clone)]
pub struct Orders {
    sender: Sender<Given>,
    lane: Arc<Lane>,
}

impl Orders {
    pub fn give(&self, order: Order) {
        let mut quick = self.lane.quick();
        let given = if order.is_quick() {
            if matches!(order, Order::StopEverything) {
                quick.stops += 1;
            }
            if quick.now.as_ref().is_some_and(|now| order.ends(now)) {
                self.lane.stop.store(true, SeqCst);
            }
            // Whoever has allowed something and then thinks better of it, while the PC is still busy with something else, is in time.
            if let Order::Answer { id, answer: Answer::Cancel } = &order {
                quick.orders.retain(|one| !matches!(one, Order::Answer { id: before, .. } if before == id));
            }
            quick.orders.push_back(order);
            Order::Look
        } else {
            order
        };
        let _ = self.sender.send(Given { order: given, stops: quick.stops });
    }
}

pub(super) type Work<P, O> = Box<dyn FnOnce(&mut Hands<P, O>) -> Ends<P, O> + Send>;
/// The part of an action that can take minutes. It has nothing but the PC.
pub(super) type Slow<P, O> = Box<dyn FnOnce(&P) -> Then<P, O> + Send>;
/// What belongs to it when it is over.
pub(super) type Then<P, O> = Box<dyn FnOnce(&mut Hands<P, O>) -> ActionResult + Send>;

/// How an action ends.
pub(super) enum Ends<P, O> {
    Now(ActionResult),
    /// A film goes to another disk for minutes, and "pause the music" cannot wait for that. So this has a thread of its own, and everything
    /// else goes on. `what` begins a sentence: "Moving film.mkv".
    Slowly {
        what: String,
        work: Slow<P, O>,
    },
}

impl<P, O> From<ActionResult> for Ends<P, O> {
    fn from(result: ActionResult) -> Self {
        Self::Now(result)
    }
}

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
    pub fn everyday<E: Into<Ends<P, O>>>(
        question: impl Into<String>,
        work: impl FnOnce(&mut Hands<P, O>) -> E + Send + 'static,
    ) -> Self {
        Self {
            tier: ActionTier::Everyday,
            kind: None,
            question: question.into(),
            details: Vec::new(),
            note: None,
            countdown: None,
            work: Box::new(|hands| work(hands).into()),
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
    /// The same for Undo, where the page waits for what comes of it.
    Undo {
        tell: Sender<ActionResult>,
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
    /// Nothing as long as another question is on the card: nobody can answer what they do not see.
    until: Option<Duration>,
}

/// More than these wait for nobody.
const MOST_CANCELLED: usize = 100;

struct Counting<P, O> {
    id: String,
    text: &'static str,
    until: Duration,
    seconds: u64,
    wish: For,
    work: Work<P, O>,
}

/// Something that goes on beside everything else.
pub(super) struct Aside<P, O> {
    wish: For,
    pub what: String,
    over: Receiver<Then<P, O>>,
    /// As long as this lives, the app does not end, and the server knows that the PC is still at it.
    still: Box<dyn Send>,
}

pub struct Hands<P, O> {
    pub(super) pc: Arc<P>,
    pub(super) app: O,
    pub(super) index: Arc<Index>,
    pub(super) refs: Refs,
    pub(super) undo: UndoLog,
    pub(super) settings: Settings,
    pub(super) limits: Limits,
    pub(super) lane: Arc<Lane>,
    /// Requests that were cancelled before their turn has come.
    cancelled: VecDeque<String>,
    /// Conversations into which this PC has given text from a file, the screen or the clipboard, and until when that counts (10.4).
    outside: HashMap<String, Duration>,
    /// The first one is on the card.
    waiting: VecDeque<Waiting<P, O>>,
    counting: Option<Counting<P, O>>,
    pub(super) aside: Vec<Aside<P, O>>,
    shown: Option<Card>,
    last_word: Option<Duration>,
    /// When the user has stopped everything.
    stopped: Option<Duration>,
    /// The conversation of the last step of a routine that runs by itself, and when it was over.
    last_alone: Option<(String, Duration)>,
    /// The user was asked whether they mean this old change, and when.
    pub(super) asked_undo: Option<(String, Duration)>,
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

/// Why something was not done after a question. It names the question, or the page Activity would only say that something was not allowed.
fn left(question: &Question, why: &str) -> String {
    format!("{why}, so nothing was done: {}", ends_of(&question.text, 240, 50))
}

impl<P: Pc, O: Outside> Hands<P, O> {
    pub fn new(pc: P, app: O, index: Arc<Index>, settings: Settings) -> (Self, Orders, Receiver<Given>) {
        let lane = Arc::new(Lane::default());
        let (sender, orders) = channel();
        let hands = Self {
            pc: Arc::new(pc),
            app,
            index,
            refs: Refs::new(settings.clone()),
            undo: UndoLog::new(settings.clone()),
            settings,
            limits: Limits::default(),
            lane: Arc::clone(&lane),
            cancelled: VecDeque::new(),
            outside: HashMap::new(),
            waiting: VecDeque::new(),
            counting: None,
            aside: Vec::new(),
            shown: None,
            last_word: None,
            stopped: None,
            last_alone: None,
            asked_undo: None,
        };
        (hands, Orders { sender, lane }, orders)
    }

    /// Works until nobody can give an order any more. This is for a thread of its own.
    pub fn run(mut self, orders: &Receiver<Given>) {
        loop {
            let wait = self.next().map(|at| at.saturating_sub(self.app.clock()));
            let order = match wait {
                Some(wait) => orders.recv_timeout(wait),
                None => orders.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match order {
                Ok(given) => self.turn(Some(given)),
                Err(RecvTimeoutError::Timeout) => self.turn(None),
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    /// One order, and then whatever is due.
    pub fn turn(&mut self, given: Option<Given>) {
        self.hear_the_quick_ones();
        if let Some(given) = given {
            self.take(given);
            self.hear_the_quick_ones();
        }
        self.look_at_the_clock();
    }

    /// An order whose turn has come, unless the user has stopped everything since it was given.
    fn take(&mut self, Given { order, stops }: Given) {
        if stops == self.lane.quick().stops {
            return self.follow(order);
        }
        let stopped = || not(ResultCode::Cancelled, "The user has stopped it, so it was not done.");
        match order {
            Order::Request(request) => {
                self.answer(&For::Server { request: request.id, action: request.action }, stopped());
            }
            Order::Undo { tell, .. } => {
                let _ = tell.send(stopped());
            }
            Order::Open(_) | Order::Show(_) => {}
            other => self.follow(other),
        }
    }

    /// Buttons on the card, and everything that the user has stopped.
    fn hear_the_quick_ones(&mut self) {
        loop {
            // In a line of its own, so that the lane is open again while the order is followed.
            let order = self.lane.quick().orders.pop_front();
            let Some(order) = order else { return };
            self.follow(order);
        }
    }

    /// When something is due next.
    fn next(&self) -> Option<Duration> {
        let over = (!self.aside.is_empty()).then(|| self.app.clock() + LOOKS);
        self.waiting
            .iter()
            .filter_map(|one| one.until)
            .chain(self.counting.as_ref().map(|one| one.until))
            .chain(over)
            .min()
    }

    pub fn follow(&mut self, order: Order) {
        match order {
            Order::Request(request) => self.request(*request),
            Order::Cancel(id) => {
                if !self.take_back(|wish| wish.is(&id)) {
                    // It has not come yet, or it is over.
                    self.cancelled.push_back(id);
                    if self.cancelled.len() > MOST_CANCELLED {
                        self.cancelled.pop_front();
                    }
                }
            }
            Order::CancelWaiting => {
                self.take_back(|_| true);
            }
            Order::StopEverything => {
                self.stopped = Some(self.app.clock());
                self.take_back(|_| true);
            }
            Order::Look => {}
            Order::Answer { id, answer } => self.answered(&id, answer),
            Order::Open(reference) => {
                let act = self.open_found(&reference, false);
                self.go_on(For::App { action: "files.open" }, act, false, None, false, None);
            }
            Order::Show(reference) => {
                let act = self.open_found(&reference, true);
                self.go_on(For::App { action: "files.open" }, act, false, None, false, None);
            }
            Order::Reports(tell) => {
                let _ = tell.send(self.reports());
            }
            Order::Downloads(tell) => {
                let _ = tell.send(self.downloads());
            }
            Order::Undo { id, tell } => {
                let still = self.app.working(None);
                let ends = self.undo(&id);
                self.end(For::Undo { tell }, ends, still);
            }
            Order::Asked(last_word) => {
                self.last_word = Some(last_word);
                self.stopped = None;
            }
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
        self.look_beside();
        let now = self.app.clock();
        while let Some(at) = self.waiting.iter().position(|one| one.until.is_some_and(|until| now >= until)) {
            let Some(one) = self.waiting.remove(at) else { break };
            self.resolved(&one.question.id, ApprovalOutcome::TimedOut);
            let why = left(&one.question, "The user has not answered the question on the card");
            self.answer(&one.wish, not(ResultCode::Timeout, why));
        }
        if self.counting.as_ref().is_some_and(|one| now >= one.until)
            && let Some(one) = self.counting.take()
        {
            // The card has to be gone before the PC sleeps.
            self.show_card();
            // Nothing that is counted down takes its time afterwards.
            let Ends::Now(result) = (one.work)(self) else { return };
            if !result.ok {
                // The assistant has already said that it would happen.
                self.app.tell(&for_the_user(&result.summary));
                self.report(action_of(one.text), &result);
            }
        }
        self.show_card();
    }

    /// Whether something that goes on beside everything else is over by now.
    fn look_beside(&mut self) {
        let over = |one: &Aside<P, O>| match one.over.try_recv() {
            Ok(then) => Some(Some(then)),
            Err(TryRecvError::Disconnected) => Some(None),
            Err(TryRecvError::Empty) => None,
        };
        while let Some((at, then)) = self.aside.iter().enumerate().find_map(|(at, one)| Some((at, over(one)?))) {
            let one = self.aside.remove(at);
            let result = then.map_or_else(lost, |then| then(self));
            self.answer(&one.wish, result);
            drop(one.still);
        }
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
        if let Some(at) = self.cancelled.iter().position(|one| *one == id) {
            self.cancelled.remove(at);
            return self.answer(
                &wish,
                not(ResultCode::Cancelled, "It was cancelled before it had begun, so nothing was done."),
            );
        }
        let (alone, routine) = (unattended.unwrap_or(false), source == Source::Routine);
        if routine && self.is_stopped(conversation_id.as_deref(), alone) {
            let why = "The user has stopped the routine, so this was not done.";
            return self.answer(&wish, not(ResultCode::Cancelled, why));
        }
        // To look at some large folders can take longer than the server waits for an answer.
        let still = self.app.working(Some(&id));
        let call =
            serde_json::from_value::<ActionCall>(json!({ "action": action, "parameters": Value::Object(parameters) }));
        let conversation = conversation_id.unwrap_or_default();
        let act = match call {
            Ok(call) if source == Source::Task && !may_be_in_a_task(&call) => {
                let why =
                    "A task never types, looks at the screen, or locks or shuts down the PC. So nothing was done.";
                Err(not(ResultCode::NotSupported, why))
            }
            Ok(call) => self.check(call, &Request { id: &id, conversation: &conversation, source }),
            // Unknown parameters are refused like unknown actions (17.5).
            Err(_) => {
                Err(not(ResultCode::NotSupported, "This version of the app cannot do that, so nothing was done."))
            }
        };
        // And nobody is even asked about a program: whoever has allowed a few steps of a task would allow this one too.
        let act = match act {
            Ok(act) if source == Source::Task && act.tier == ActionTier::Dangerous => {
                let why = "A task never opens a program or a script, so nothing was done.";
                Err(not(ResultCode::NotSupported, why))
            }
            act => act,
        };
        let now = self.app.clock();
        let outside = untrusted_content || self.outside.get(&conversation).is_some_and(|until| now < *until);
        // Only a wish of the user is what they wait for. A routine runs by itself, perhaps hours after their last word.
        if matches!(source, Source::Routine | Source::Task) {
            self.last_word = None;
        }
        self.go_on(wish, act, outside, must_ask, alone, Some(still));
        if routine && alone {
            self.last_alone = Some((conversation, self.app.clock()));
        }
    }

    /// Whether this is a step of a routine that the user has stopped. The server sends one step after the other, and the shortcut for stop
    /// is only heard here. One that runs by itself at its time counts only if it was running then.
    fn is_stopped(&self, conversation: Option<&str>, alone: bool) -> bool {
        let Some(at) = self.stopped.filter(|at| self.app.clock() < *at + STAYS_STOPPED) else { return false };
        let was_running = |(id, over): &(String, Duration)| Some(id.as_str()) == conversation && at < *over + NEXT_STEP;
        !alone || self.last_alone.as_ref().is_some_and(was_running)
    }

    /// What was checked is done now, or waits for the user. `alone`: nobody may be there, because a routine runs at its time. `still` tells
    /// the server that this PC is at it.
    fn go_on(
        &mut self,
        wish: For,
        act: Or<Act<P, O>>,
        outside: bool,
        must_ask: Option<String>,
        alone: bool,
        still: Option<Box<dyn Send>>,
    ) {
        let act = match act {
            Ok(act) => act,
            Err(result) => return self.answer(&wish, result),
        };
        let allowed = self.always_allowed();
        let Needs::Approval { may_always } = approval::needs(act.tier, act.kind, &allowed, outside, must_ask.is_some())
        else {
            return self.begin(wish, act, still);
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
        self.waiting.push_back(Waiting { question, act, wish, may_always, until: None });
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
                details: for_the_server(&question.details),
                may_always_allow: question.always.is_some(),
                always_allow_covers: question.always.map(str::to_owned),
                // Those before it have their own time.
                expires_at: crate::link::in_a_while(WAITS * u32::try_from(self.waiting.len() + 1).unwrap_or(1)),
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
            let why = left(&one.question, "The user has not allowed this");
            return self.answer(&one.wish, not(ResultCode::Denied, why));
        }
        if let Some(kind) = always {
            self.always_allow(kind, true);
        }
        self.begin(one.wish, one.act, None);
    }

    fn begin(&mut self, wish: For, act: Act<P, O>, still: Option<Box<dyn Send>>) {
        let Some(Countdown { text, lasts, result }) = act.countdown else {
            let request = if let For::Server { request, .. } = &wish { Some(request.as_str()) } else { None };
            let still = still.unwrap_or_else(|| self.app.working(request));
            if !self.lane.begin(request.unwrap_or_default()) {
                let why = "The user has stopped it before it had begun, so nothing was done.";
                return self.answer(&wish, not(ResultCode::Cancelled, why));
            }
            // The question is answered, so its card goes before the work begins.
            self.show_card();
            let ends = (act.work)(self);
            self.lane.end();
            return self.end(wish, ends, still);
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

    /// Something is done, or goes on beside everything else from now on.
    fn end(&mut self, wish: For, ends: Ends<P, O>, still: Box<dyn Send>) {
        let result = match ends {
            Ends::Now(result) => result,
            Ends::Slowly { what, work } => {
                let ((tell, over), pc) = (channel(), Arc::clone(&self.pc));
                let begun = thread::Builder::new().name("beside".to_owned()).spawn(move || tell.send(work(&pc)));
                match over.recv_timeout(SOON) {
                    Ok(then) => then(self),
                    Err(RecvTimeoutError::Timeout) => return self.aside.push(Aside { wish, what, over, still }),
                    Err(RecvTimeoutError::Disconnected) if begun.is_err() => {
                        not(ResultCode::Failed, "Windows has no room for this at the moment, so nothing was done.")
                    }
                    Err(RecvTimeoutError::Disconnected) => lost(),
                }
            }
        };
        self.answer(&wish, result);
        drop(still);
    }

    /// The user does not want it any more. False if nothing like it waits.
    fn take_back(&mut self, which: impl Fn(&For) -> bool) -> bool {
        let mut some = false;
        while let Some(at) = self.waiting.iter().position(|one| which(&one.wish)) {
            let Some(one) = self.waiting.remove(at) else { break };
            self.resolved(&one.question.id, ApprovalOutcome::Cancelled);
            let why = left(&one.question, "The user has cancelled this");
            self.answer(&one.wish, not(ResultCode::Cancelled, why));
            some = true;
        }
        if self.counting.as_ref().is_some_and(|one| which(&one.wish)) {
            self.stop_counting();
            some = true;
        }
        some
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
                    // Nobody waits for longer than an hour, and the server does not take it.
                    waited_ms: waited
                        .and_then(|waited| i64::try_from(waited.as_millis()).ok())
                        .filter(|ms| *ms <= 3_600_000),
                }));
            }
            For::App { action } => {
                if !result.ok {
                    self.app.tell(&for_the_user(&result.summary));
                }
                self.report(action, &result);
            }
            For::Undo { tell } => {
                self.report("undo_last", &result);
                let _ = tell.send(ActionResult { summary: for_the_user(&result.summary), ..result });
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
            summary: ends_of(&result.summary, 440, 50),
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
        if self.counting.is_none()
            && let Some(first) = self.waiting.front_mut()
        {
            // The two minutes begin when the user can read it.
            first.until.get_or_insert(self.app.clock() + WAITS);
        }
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
            ActionCall::SystemPower(wish) => self.power(wish.mode),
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
            ActionCall::UndoLast(_) => Ok(Act::everyday("Undo the last change?", |hands: &mut Self| hands.undo_last())),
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

/// A task works beside the user, who does something else meanwhile (11.3). So it never types, looks at the screen or takes the PC away.
fn may_be_in_a_task(call: &ActionCall) -> bool {
    !matches!(
        call,
        ActionCall::SystemLock(_)
            | ActionCall::SystemSleep(_)
            | ActionCall::SystemPower(_)
            | ActionCall::TypeText(_)
            | ActionCall::ScreenExplain(_)
    )
}

/// The thread has gone without a word.
fn lost() -> ActionResult {
    not(ResultCode::Failed, "It broke off, so it is not known what became of the files.")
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
