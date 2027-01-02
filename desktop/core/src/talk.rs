//! How a conversation goes on the PC, from the key to the last word (spec 7.7, 7.9, 8.3 to 8.5, 13.2).
//!
//! This part knows no microphone, no window and no clock. What happens comes in as an [`Event`] with its time, and what has to
//! be done goes out through a [`Body`]. So all of it can be tested without any sound.

use std::{collections::VecDeque, time::Duration};

use beckon_protocol::{
    protocol::{
        AppToServer, CaptionWho, Codec, InterruptMessage, Listening, NoticeKind, OrbState, ServerToApp,
        SessionEndMessage, SessionStartMessage, SessionStartTrigger, SpeechEndMessage, TextInputMessage,
        TurnHeardMessage,
    },
    sound::SoundFrame,
};
use serde::Serialize;
use tokio::{
    sync::mpsc,
    time::{Instant, sleep_until},
};

use crate::{
    ears::Piece,
    echo::{Room, Whose},
    link::envelope,
    mouth::News,
    secret::new_uuid,
    speech::{Found, PIECE, SpeechFinder, VOICE, pieces},
};

/// The key was only tapped if it is let go before this (7.9).
const HOLD: Duration = Duration::from_millis(300);
/// So much of the sound before the first word goes along (8.3): 300 ms, and the time that the first judgement of it takes.
const BEFORE: Duration = Duration::from_millis(340);
/// A little more is kept, because a voice is only noticed after a few pieces. Over the assistant's voice from a loudspeaker, that can
/// take longer. Whatever lies before a pause of the third length was something else.
const KEPT: Duration = Duration::from_millis(500);
const KEPT_MEANWHILE: Duration = Duration::from_secs(2);
const A_PAUSE: Duration = Duration::from_millis(400);
/// Whoever talks over the assistant for this long means it. A cough or a door does not, and the assistant goes on.
const SURELY: Duration = Duration::from_millis(200);
/// Once it has fallen silent for somebody, they have to go on for so long. Its own voice does not.
const CONFIRMS: Duration = Duration::from_millis(100);
/// While something is played and nothing is known about the room, it takes up to two seconds until it is clear who speaks. In
/// most cases it takes one.
const UNCLEAR: Duration = Duration::from_secs(2);
/// If nothing is played any more after this time, it was no film, but only a short sound, such as the one with which the app
/// begins to listen. Half a second of it is the time in which a sound can still be heard in the room.
const A_SHORT_SOUND: Duration = Duration::from_millis(900);
/// After this silence it was only a cough.
const ONLY_A_COUGH: Duration = Duration::from_millis(300);
/// A sound this short is no word.
const SHORTEST_WORD: Duration = Duration::from_millis(120);
/// Nobody speaks longer than this without a pause. The server would not take more.
const LONGEST: Duration = Duration::from_secs(55);
/// The server gives up earlier, and says so. This is for the case that it says nothing at all.
const NO_REPLY: Duration = Duration::from_secs(40);
/// If a complete reply is not over so long after the time that it takes to play it, the loudspeaker stands still.
const STANDS_STILL: Duration = Duration::from_secs(10);
/// After a tap, the microphone waits at least this long, also when it is not to stay open after a reply.
const FIRST_WORD: Duration = Duration::from_secs(8);
/// A greeting that comes later than this after the start of the app would only disturb.
const STILL_NEW: Duration = Duration::from_secs(60);
/// So long the assistant waits with something that it wants to say by itself, until nobody else speaks. The server forgets it
/// after a minute.
const STILL_NEWS: Duration = Duration::from_secs(45);
/// Bytes in a millisecond of the assistant's voice: 24,000 samples a second, with 16 bits each.
const BYTES_A_MS: u64 = 48;

const MUTED: &str = "Your microphone is muted.";
const OFFLINE: &str = "I'm offline. I'll be back when the connection returns.";
const NO_ANSWER: &str = "I got no answer. Please try again.";
const NOT_READY: &str = "Your microphone wasn't ready yet. Please say it again.";

/// Why the microphone gives nothing (13.13).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deaf {
    /// There is none.
    Missing,
    /// The privacy settings of Windows do not let the app use it.
    Blocked,
    /// Another app has it for itself, or it does not work.
    Broken,
    /// It gives nothing but perfect silence. Many laptops have a key that does this.
    SwitchedOff,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Chime {
    /// The microphone is open.
    Listening,
    /// It is closed again, because nobody has said anything.
    Done,
    /// Something waits for the user's yes (10.4, 13.6).
    Asks,
}

/// What a conversation can do with the PC.
pub trait Body {
    /// Opens the microphone. [`Event::Heard`] follows for every piece, or [`Event::Deaf`].
    fn listen(&mut self);
    fn stop_listening(&mut self);
    /// Plays something, after everything that is still waiting.
    fn speak(&mut self, sound: &[u8], ready: bool);
    /// Nothing more comes for this reply. [`Event::Spoken`] follows when the user has heard the last of it.
    fn finish(&mut self);
    /// Falls silent at once, and keeps the rest.
    fn pause(&mut self);
    fn go_on(&mut self);
    /// The assistant fell silent because somebody seemed to speak over it, and there was nobody. The ears learn from that.
    fn nobody_spoke(&mut self) {}
    /// Somebody has spoken over it, and went on when it was silent.
    fn somebody_spoke(&mut self) {}
    /// Falls silent at once, and forgets the rest. Returns how many milliseconds of the reply were heard.
    fn hush(&mut self) -> u32;
    fn send(&mut self, message: AppToServer);
    fn send_sound(&mut self, frame: SoundFrame);
    /// The user has finished a sentence with this last word. How long they wait for something counts from here (8.8).
    fn asked(&mut self, _last_word: Duration) {}
    /// What the windows show has changed.
    fn show(&mut self, view: &View);
    fn open_bar(&mut self);
    fn close_bar(&mut self);
    fn chime(&mut self, chime: Chime);
    /// The user should read this.
    fn tell(&mut self, text: &str);
    /// Whether the assistant may speak by itself now. During a game or a presentation, it only shows that it is there (7.4).
    fn may_greet(&mut self) -> bool;
    /// What the assistant says by itself, beside the orb.
    fn greet(&mut self, text: &str);
    /// The microphone does not work. The user has to do something about it.
    fn deaf(&mut self, why: Deaf);
}

pub enum Event {
    /// The shortcut for Talk goes down, and is let go.
    KeyDown,
    KeyUp,
    /// The same as a tap on the shortcut (13.2).
    OrbClicked,
    /// The same in the main window, which shows by itself what is said. So no bar opens (16.1).
    TalkHere,
    /// The user begins to type in the bar.
    Typing,
    /// The user sends something typed. It goes out after everything else, so that the server knows what they have heard until then.
    Sent(Box<TextInputMessage>),
    /// The user has closed the bar with Esc, so the assistant falls silent too. A click elsewhere closes only the bar.
    Escape,
    Mute,
    StopEverything,
    /// Windows is locked, or open again.
    Locked(bool),
    Online {
        /// Missing from a server that knows nothing of a voice yet.
        listening: Option<Listening>,
        can_talk: bool,
        /// One from before version 0.4.1 would refuse the whole message with these numbers.
        adds_up_breaks: bool,
    },
    Offline,
    /// The user has started the app, and is greeted if a connection comes soon (7.4).
    Started,
    /// The user has just finished setting the app up, and is greeted for the first time (13.5).
    SetUp,
    /// The assistant wants to say something by itself: how an action ended that the user has approved, or a reminder. This is
    /// its id.
    Announce(String),
    /// The next 20 ms from the microphone. `at` is the time of their end.
    Heard {
        piece: Piece,
        at: Duration,
    },
    Deaf(Deaf),
    /// From now on the user hears the reply. `ready` is true for the words that were spoken beforehand.
    Audible {
        ready: bool,
    },
    /// Everything that has come so far has been heard, and more is to come.
    Waiting,
    /// The loudspeaker has run dry, because the PC was busy.
    Gap,
    /// The reply has been heard to its end.
    Spoken,
    Server(Box<ServerToApp>),
    Sound(SoundFrame),
    /// A setting has changed: whether the microphone stays open after a reply.
    FollowUp(bool),
    /// The time of [`Talk::next`] has come.
    Tick,
}

impl From<News> for Event {
    fn from(news: News) -> Self {
        match news {
            News::Begins { ready } => Self::Audible { ready },
            News::Waits => Self::Waiting,
            News::Ends => Self::Spoken,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Idle,
    Listening,
    Working,
    Speaking,
}

/// What the windows show of a conversation.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct View {
    pub mode: Mode,
    pub muted: bool,
    /// The conversation goes on: somebody speaks, or the microphone is open.
    pub live: bool,
    /// Sound comes from the microphone, also while the assistant works or speaks. One can always see that (17.7).
    pub microphone: bool,
    /// What the user is saying.
    pub hears: String,
    /// What the assistant is saying.
    pub says: String,
}

/// How the user talks.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Way {
    /// The key is down, and it is not clear yet whether it will be held.
    Undecided,
    /// The microphone stays open, and the app finds out when somebody speaks.
    HandsFree,
    /// The user says something exactly as long as the key is held.
    Held,
    /// The microphone is closed: the assistant speaks by itself, or the key was let go.
    Closed,
}

struct Reply {
    turn: u32,
    last_word: Duration,
    /// When something was last heard of it.
    since: Duration,
    /// How long all of its sound takes that has come so far.
    given: Duration,
    /// When the user heard the first sound, and the first one of the answer itself.
    first: Option<Duration>,
    answer: Option<Duration>,
    /// Some sound has come.
    sound: bool,
    audible: bool,
    /// Nothing more comes.
    complete: bool,
    breaks: Breaks,
}

impl Reply {
    fn new(turn: u32, last_word: Duration, now: Duration) -> Self {
        Self {
            turn,
            last_word,
            since: now,
            given: Duration::ZERO,
            first: None,
            answer: None,
            sound: false,
            audible: false,
            complete: false,
            breaks: Breaks::default(),
        }
    }

    /// Until then something has to happen, or nobody will ever hear anything of it.
    fn limit(&self) -> Duration {
        let plays = if self.audible || self.complete { self.given } else { Duration::ZERO };
        self.since + plays + if self.complete { STANDS_STILL } else { NO_REPLY }
    }
}

/// What the user hears as a voice that breaks, and what then goes on. The server adds it up, so that one sees how often that happens
/// (`times.sh`). If the assistant takes its own voice for the user's and stops altogether, that counts as interrupted: nobody but the user knows better.
#[derive(Default)]
struct Breaks {
    /// How often the assistant fell silent, because somebody seemed to speak.
    paused: u32,
    /// How often its sound did not come in time.
    gaps: u32,
    /// When everything that had come was heard, in the middle of the answer.
    dry: Option<Duration>,
}

impl Breaks {
    /// Between two sentences, the assistant can also do something. Then the next one comes later than any sound that is only late.
    const WORKS: Duration = Duration::from_millis(1_500);
}

/// With which of these pieces the user has begun to speak.
fn where_it_began(kept: &VecDeque<Piece>) -> usize {
    let (mut first, mut quiet) = (kept.len(), 0);
    for (index, piece) in kept.iter().enumerate().rev() {
        if piece.voice >= VOICE {
            (first, quiet) = (index, 0);
        } else {
            quiet += 1;
            if first < kept.len() && quiet > pieces(A_PAUSE) {
                break;
            }
        }
    }
    if first < kept.len() { first } else { 0 }
}

enum Phase {
    Quiet,
    /// `voiced` counts the pieces with a voice.
    Hearing {
        since: Duration,
        last_word: Duration,
        voiced: usize,
    },
    Reply(Reply),
}

struct Session {
    id: String,
    way: Way,
    finder: SpeechFinder,
    /// The last pieces that were not sent.
    kept: VecDeque<Piece>,
    /// What has come, and when, since something is played of which it is not known whether the microphone hears it. So it is not
    /// known either who speaks in it.
    unclear: Vec<(Piece, Duration)>,
    /// It has waited long enough for that to become clear.
    impatient: bool,
    /// Pieces that were sent.
    number: u32,
    /// The number of the last turn.
    turn: u32,
    phase: Phase,
    /// Somebody may be talking over the assistant, and it is not certain yet. If it is `paused` meanwhile, it may have to go on.
    doubt: bool,
    paused: bool,
    /// After so much voice it is certain.
    enough: Duration,
    /// The last one who began to speak did so over the assistant's voice from a loudspeaker.
    broke_in: bool,
    /// The microphone waits this long for somebody to speak.
    waits_until: Option<Duration>,
    /// Some sound has come from the microphone. That of a Bluetooth headset needs seconds, and only then can the user begin.
    hears: bool,
    /// Nothing but perfect silence has come so far.
    dead: bool,
    /// The user has not been told yet that the microphone is open.
    chime: bool,
    /// The server does not go on after this reply.
    over: bool,
}

pub struct Talk<B> {
    body: B,
    online: bool,
    can_talk: bool,
    /// The server takes the numbers of [`Breaks`].
    adds_up_breaks: bool,
    listening: Listening,
    follow_up: bool,
    locked: bool,
    /// Until when the start of the app is worth a greeting, and whether it is the first one of all.
    greets: Option<Duration>,
    first_run: bool,
    /// What the assistant wants to say by itself, and until when it is worth it.
    news: VecDeque<(String, Duration)>,
    /// What was typed last, if nobody has answered it yet.
    typed: Option<String>,
    /// When the key went down, until it is let go.
    key: Option<Duration>,
    session: Option<Session>,
    view: View,
    shown: View,
}

fn ms(time: Duration) -> i64 {
    i64::try_from(time.as_millis()).unwrap_or(i64::MAX)
}

fn time(ms: i64) -> Duration {
    Duration::from_millis(ms.max(0).unsigned_abs())
}

impl<B: Body> Talk<B> {
    /// `muted` is how the user has left the microphone the last time.
    pub fn new(body: B, follow_up: bool, muted: bool) -> Self {
        let view = View { muted, ..View::default() };
        Self {
            body,
            online: false,
            can_talk: false,
            adds_up_breaks: false,
            // The server names its own as soon as it is there.
            listening: Listening { silence_ms: 600, follow_up_ms: 8_000 },
            follow_up,
            locked: false,
            greets: None,
            first_run: false,
            news: VecDeque::new(),
            typed: None,
            key: None,
            session: None,
            shown: view.clone(),
            view,
        }
    }

    pub fn body(&mut self) -> &mut B {
        &mut self.body
    }

    /// When this wants to be called again with [`Event::Tick`], if nothing else happens until then.
    pub fn next(&self) -> Option<Duration> {
        let session = self.session.as_ref()?;
        let hold = self.key.filter(|_| session.way == Way::Undecided).map(|since| since + HOLD);
        let phase = match &session.phase {
            Phase::Quiet => session.waits_until,
            Phase::Hearing { since, .. } => Some(*since + LONGEST),
            Phase::Reply(reply) => Some(reply.limit()),
        };
        hold.into_iter().chain(phase).min()
    }

    pub fn handle(&mut self, now: Duration, event: Event) {
        match event {
            Event::KeyDown => self.key_down(now, true),
            Event::KeyUp => self.key_up(now),
            Event::OrbClicked | Event::TalkHere => {
                self.key_down(now, matches!(event, Event::OrbClicked));
                self.key_up(now);
            }
            Event::Typing => self.typing(),
            Event::Escape => self.stop(),
            Event::Sent(message) => {
                self.stop();
                self.forget_words();
                self.typed = Some(message.id.clone());
                self.body.send(AppToServer::TextInput(*message));
            }
            Event::Mute => self.mute(),
            Event::StopEverything => {
                self.stop();
                self.forget_words();
                self.body.close_bar();
            }
            Event::Locked(locked) => {
                self.locked = locked;
                if locked {
                    self.stop();
                }
            }
            Event::Online { listening, can_talk, adds_up_breaks } => {
                self.drop_session();
                // Whoever was signed out while they held the key has let it go since.
                self.key = None;
                (self.online, self.can_talk, self.adds_up_breaks) = (true, can_talk, adds_up_breaks);
                self.listening = listening.unwrap_or_else(|| self.listening.clone());
                self.greet(now);
            }
            Event::Offline => {
                self.online = false;
                if self.drop_session() {
                    self.body.tell(OFFLINE);
                }
            }
            Event::Started | Event::SetUp => {
                self.first_run = matches!(event, Event::SetUp);
                self.greets = Some(now + STILL_NEW);
                self.greet(now);
            }
            Event::Announce(id) => self.news.push_back((id, now + STILL_NEWS)),
            Event::Heard { piece, at } => self.heard(now, piece, at),
            Event::Deaf(why) => {
                // Somebody may only have tried the microphone in the first run. It may not open by itself later, when there is one again.
                if self.session.is_none() {
                    self.body.stop_listening();
                }
                // What the assistant is saying can still be heard.
                if self.session.as_ref().is_some_and(|session| matches!(session.phase, Phase::Reply(_))) {
                    self.close_microphone();
                } else {
                    self.stop();
                }
                self.body.deaf(why);
            }
            Event::Audible { ready } => self.audible(now, ready),
            Event::Waiting => {
                if let Some(Session { phase: Phase::Reply(reply), .. }) = &mut self.session {
                    // How long nothing comes counts from now on, or a pause in a long story would be the end of it.
                    (reply.audible, reply.since) = (false, now);
                    // After the first words, the answer itself takes its time. That is no break.
                    reply.breaks.dry = reply.answer.map(|_| now);
                }
            }
            Event::Gap => {
                if let Some(Session { phase: Phase::Reply(reply), .. }) = &mut self.session {
                    reply.breaks.gaps += 1;
                }
            }
            Event::Spoken => self.reply_is_over(now),
            Event::Server(message) => self.server(now, *message),
            Event::Sound(frame) => self.sound(now, &frame),
            Event::FollowUp(on) => self.follow_up = on,
            Event::Tick => self.tick(now),
        }
        self.announce(now);
        self.show();
    }

    // -- The user -------------------------------------------------------------------------------

    fn key_down(&mut self, now: Duration, opens_bar: bool) {
        if self.key.is_some() {
            return;
        }
        self.key = Some(now);
        self.greets = None;
        if self.session.is_none() {
            self.forget_words();
        }
        if opens_bar {
            self.body.open_bar();
        }
        if !self.online {
            self.body.tell(OFFLINE);
        } else if self.view.muted && self.can_talk {
            self.body.tell(MUTED);
        }
        if !self.online || !self.can_talk || self.locked || self.view.muted {
            return;
        }
        self.cut();
        if let Some(session) = &mut self.session {
            session.broke_in = false;
            // What was kept for longer was for somebody who speaks over the assistant without a key.
            if !session.finder.speaking() {
                session.kept.drain(..session.kept.len().saturating_sub(pieces(KEPT)));
            }
        }
        if self.session.as_ref().is_some_and(|session| session.over || session.way == Way::Closed) {
            self.end_session();
        }
        match &mut self.session {
            // The microphone is open already, so what was said a moment ago counts too.
            Some(session) => {
                session.way = Way::Undecided;
                session.waits_until = None;
            }
            None => {
                self.begin_session(SessionStartTrigger::Hotkey, None, Way::Undecided);
                self.body.listen();
            }
        }
        (self.view.hears, self.view.says) = (String::new(), String::new());
    }

    fn key_up(&mut self, now: Duration) {
        if self.key.take().is_none() {
            return;
        }
        let window = self.first_word();
        let Some(session) = &mut self.session else { return };
        match session.way {
            Way::Undecided => {
                session.way = Way::HandsFree;
                session.waits_until = Some(now + window);
                // Somebody who is speaking already does not have to be told.
                if session.finder.speaking() {
                    self.begin_turn(now);
                } else if session.hears {
                    self.body.chime(Chime::Listening);
                } else {
                    session.chime = true;
                }
            }
            Way::Held => {
                session.way = Way::Closed;
                self.body.stop_listening();
                self.end_turn(now);
            }
            Way::HandsFree | Way::Closed => {}
        }
    }

    /// The sound of the keys would disturb, and the user wants to write now. What the assistant is saying is still heard.
    fn typing(&mut self) {
        let Some(session) = &mut self.session else { return };
        if session.way != Way::HandsFree {
            return;
        }
        match session.phase {
            Phase::Reply(_) => self.close_microphone(),
            Phase::Quiet | Phase::Hearing { .. } => self.stop(),
        }
    }

    fn mute(&mut self) {
        self.view.muted = !self.view.muted;
        if !self.view.muted {
            return;
        }
        let Some(session) = &self.session else { return };
        match session.phase {
            Phase::Reply(_) => self.close_microphone(),
            Phase::Quiet | Phase::Hearing { .. } => self.stop(),
        }
    }

    fn close_microphone(&mut self) {
        let Some(session) = &mut self.session else { return };
        if session.way != Way::Closed {
            session.way = Way::Closed;
            session.finder.forget();
            session.kept.clear();
            session.unclear.clear();
            self.body.stop_listening();
        }
        session.doubt = false;
        if std::mem::take(&mut session.paused) {
            self.body.go_on();
        }
    }

    /// What was said before does not belong to what comes now, and not to whoever signs in next. The windows hear so at once.
    fn forget_words(&mut self) {
        (self.view.hears, self.view.says) = (String::new(), String::new());
        self.show();
    }

    /// How long the microphone waits after a tap for somebody to speak.
    fn first_word(&self) -> Duration {
        time(self.listening.follow_up_ms).max(FIRST_WORD)
    }

    /// Everything falls silent, and the conversation is closed.
    fn stop(&mut self) {
        self.greets = None;
        self.cut();
        self.end_session();
    }

    // -- One turn -------------------------------------------------------------------------------

    /// A piece from the microphone. While a film or music is on, the first ones have to wait for a second or two after the first
    /// tap: only then it is clear whether the film speaks in them, or the user.
    fn heard(&mut self, now: Duration, piece: Piece, at: Duration) {
        let window = self.first_word();
        let Some(session) = &mut self.session else { return };
        if session.way == Way::Closed {
            return;
        }
        session.hears = true;
        session.dead &= piece.dead;
        if std::mem::take(&mut session.chime) {
            session.waits_until = Some(now + window);
            self.body.chime(Chime::Listening);
        }
        // A film can also make a pause meanwhile.
        let film = piece.over || session.unclear.len() > pieces(A_SHORT_SOUND);
        if film && piece.room == Room::Unknown && !session.impatient && matches!(session.phase, Phase::Quiet) {
            session.unclear.push((piece, at));
            session.impatient = session.unclear.len() >= pieces(UNCLEAR);
            if session.impatient {
                self.look_back(now, false);
            }
            return;
        }
        self.look_back(now, piece.room == Room::Echoes);
        self.react(now, piece, at);
    }

    /// It is clear now who speaks in what had to wait. If not, it has to be the user, because their words must not get lost.
    fn look_back(&mut self, now: Duration, was_the_film: bool) {
        let Some(session) = &mut self.session else { return };
        for (mut piece, at) in std::mem::take(&mut session.unclear) {
            if was_the_film {
                piece.voice = 0.0;
            }
            self.react(now, piece, at);
        }
    }

    fn react(&mut self, now: Duration, piece: Piece, at: Duration) {
        let Some(session) = &mut self.session else { return };
        let whose = piece.whose;
        let found = session.finder.hear(piece.voice, piece.new, piece.over, whose);
        if let Phase::Hearing { last_word, voiced, .. } = &mut session.phase {
            if piece.voice >= VOICE {
                *last_word = at;
                *voiced += 1;
            }
            self.send_piece(piece);
            if found == Some(Found::Ended) && self.session.as_ref().is_some_and(|s| s.way == Way::HandsFree) {
                self.end_turn(now);
            }
            return;
        }

        session.kept.push_back(piece);
        // While the key is down, everything since then counts, and while somebody seems to talk over the assistant too.
        if session.way != Way::Undecided && !session.doubt && !session.finder.speaking() {
            let longest = if whose == Whose::Unclear { KEPT_MEANWHILE } else { KEPT };
            while session.kept.len() > pieces(longest) {
                session.kept.pop_front();
            }
        }
        if session.way == Way::Undecided {
            return;
        }
        let over_it = whose == Whose::OverIt;
        let voiced = session.finder.voiced();
        if !session.doubt {
            match (&mut session.phase, found) {
                (Phase::Quiet, Some(Found::Begun)) => {
                    session.broke_in = over_it;
                    self.begin_turn(now);
                }
                (Phase::Reply(reply), Some(Found::Begun)) => {
                    (session.doubt, session.broke_in) = (true, over_it);
                    // With a headset, a cough or somebody else in the room looks the same for a moment. The user would hear how the
                    // voice breaks, so it goes on until this is as good as certain. As long as it says nothing, nobody hears that it waits.
                    if over_it || !reply.audible {
                        session.enough = if over_it { voiced + CONFIRMS } else { SURELY };
                        session.paused = true;
                        self.body.pause();
                    }
                }
                _ => {}
            }
        } else if !session.paused && (over_it || voiced >= SURELY) {
            if matches!(session.phase, Phase::Reply(_)) {
                // It can still be the assistant's own voice, which ends now, or a long cough.
                (session.paused, session.broke_in, session.enough) = (true, over_it, voiced + CONFIRMS);
                self.body.pause();
            } else {
                self.begin_turn(now);
            }
        } else if session.paused && voiced >= session.enough {
            if session.broke_in {
                self.body.somebody_spoke();
            }
            self.cut();
            self.begin_turn(now);
        } else if found == Some(Found::Ended) || session.finder.silence() >= ONLY_A_COUGH {
            session.doubt = false;
            session.finder.forget();
            if std::mem::take(&mut session.paused) {
                if std::mem::take(&mut session.broke_in) {
                    self.body.nobody_spoke();
                }
                if let Phase::Reply(reply) = &mut session.phase {
                    reply.since = now;
                    reply.breaks.paused += u32::from(reply.audible);
                }
                self.body.go_on();
            }
        }
    }

    /// The user says something. What was kept from before the first word goes along.
    fn begin_turn(&mut self, now: Duration) {
        let Some(session) = &mut self.session else { return };
        session.turn += 1;
        (session.waits_until, session.doubt, session.paused) = (None, false, false);
        let kept = std::mem::take(&mut session.kept);
        let voiced = kept.iter().filter(|piece| piece.voice >= VOICE).count();
        session.phase = Phase::Hearing { since: now, last_word: now, voiced };
        let from = if session.way == Way::HandsFree { where_it_began(&kept).saturating_sub(pieces(BEFORE)) } else { 0 };
        (self.view.hears, self.view.says) = (String::new(), String::new());
        for piece in kept.into_iter().skip(from) {
            self.send_piece(piece);
        }
    }

    fn send_piece(&mut self, Piece { sound, voice, .. }: Piece) {
        let Some(session) = &mut self.session else { return };
        let frame = SoundFrame {
            session_id: session.id.clone(),
            turn: session.turn,
            number: session.number,
            codec: Codec::Pcm16,
            quiet: SpeechFinder::is_quiet(voice),
            first_words: false,
            sound: sound.iter().flat_map(|sample| sample.to_le_bytes()).collect(),
        };
        session.number = session.number.wrapping_add(1);
        self.body.send_sound(frame);
    }

    /// The user has finished.
    fn end_turn(&mut self, now: Duration) {
        let window = self.first_word();
        let Some(session) = &mut self.session else { return };
        let Phase::Hearing { last_word, voiced, .. } = session.phase else { return };
        // A click was taken for a voice.
        if session.way == Way::HandsFree && voiced < pieces(SHORTEST_WORD) {
            self.cut();
            let Some(session) = &mut self.session else { return };
            session.finder.forget();
            session.waits_until = Some(now + window);
            return;
        }
        // While the key is held, the user alone says what counts, and not the speech detection (8.3). But the microphone has
        // to give something.
        if session.way != Way::HandsFree && session.dead {
            let switched_off = session.hears;
            self.cut();
            self.end_session();
            // That of a headset can take a second or two, and all that was said until then is lost.
            if switched_off {
                self.body.deaf(Deaf::SwitchedOff)
            } else {
                self.body.tell(NOT_READY)
            }
            return;
        }
        // Whoever holds the key waits from the moment that they let it go.
        let last_word = if session.way == Way::HandsFree { last_word } else { now };
        self.body.asked(last_word);
        let (session_id, turn) = (session.id.clone(), session.turn);
        session.finder.forget();
        session.phase = Phase::Reply(Reply::new(turn, last_word, now));
        let (id, v, ts) = envelope();
        self.body.send(AppToServer::SpeechEnd(SpeechEndMessage {
            id,
            v,
            ts,
            session_id,
            turn: turn.into(),
            silence_ms: ms(now.saturating_sub(last_word)),
        }));
    }

    /// Stops what is going on: the user speaks, or does not want to hear any more.
    fn cut(&mut self) {
        let Some(session) = &mut self.session else { return };
        let (turn, heard_ms) = match &session.phase {
            Phase::Quiet => return,
            Phase::Hearing { .. } => (session.turn, 0),
            Phase::Reply(reply) => (reply.turn, self.body.hush()),
        };
        self.report(heard_ms);
        let Some(session) = &mut self.session else { return };
        (session.phase, session.doubt, session.paused) = (Phase::Quiet, false, false);
        let (id, v, ts) = envelope();
        let session_id = session.id.clone();
        self.body.send(AppToServer::Interrupt(InterruptMessage {
            id,
            v,
            ts,
            session_id,
            turn: turn.into(),
            heard_ms: heard_ms.into(),
        }));
    }

    fn audible(&mut self, now: Duration, ready: bool) {
        let Some(Session { phase: Phase::Reply(reply), .. }) = &mut self.session else { return };
        (reply.audible, reply.since) = (true, now);
        reply.first.get_or_insert(now);
        if reply.breaks.dry.take().is_some_and(|dry| now.saturating_sub(dry) < Breaks::WORKS) {
            reply.breaks.gaps += 1;
        }
        if !ready {
            reply.answer.get_or_insert(now);
        }
    }

    /// Tells the server how long the user has waited (8.8).
    fn report(&mut self, heard_ms: u32) {
        let Some(Session { id: session_id, phase: Phase::Reply(reply), .. }) = &mut self.session else { return };
        let Some(first) = reply.first.filter(|_| reply.turn > 0) else { return };
        let (id, v, ts) = envelope();
        let adds_up = self.adds_up_breaks;
        let count = |breaks: u32| adds_up.then_some(breaks.into());
        let last_word = reply.last_word;
        let waited = |until: Duration| ms(until.saturating_sub(last_word));
        let message = AppToServer::TurnHeard(TurnHeardMessage {
            id,
            v,
            ts,
            session_id: session_id.clone(),
            turn: reply.turn.into(),
            first_sound_ms: waited(first),
            answer_ms: reply.answer.filter(|answer| *answer != first).map(waited),
            heard_ms: heard_ms.into(),
            // Since 0.4.2, it never gets quieter any more.
            lowered: count(0),
            paused: count(reply.breaks.paused),
            gaps: count(reply.breaks.gaps),
        });
        self.body.send(message);
    }

    /// The user has heard all of it, or there was nothing to hear. The microphone stays open for a while (7.7).
    fn reply_is_over(&mut self, now: Duration) {
        let Some(Session { phase: Phase::Reply(reply), .. }) = &self.session else { return };
        // Also without any sound: the mouth can be paused, because somebody seems to speak again. The next reply would not be heard.
        let sound = reply.sound;
        let heard_ms = self.body.hush();
        if sound {
            self.report(heard_ms);
        }
        let window = time(self.listening.follow_up_ms);
        let Some(session) = &mut self.session else { return };
        (session.phase, session.paused) = (Phase::Quiet, false);
        // Not a single word was in what it took for somebody's.
        if !session.doubt && std::mem::take(&mut session.broke_in) && !sound && self.view.hears.is_empty() {
            self.body.nobody_spoke();
        }
        // After something that Beckon has said by itself, the microphone never opens (decision 0009).
        if session.over || session.way != Way::HandsFree {
            return self.end_session();
        }
        // Somebody may have just begun to speak, during its last word.
        let waits = if self.follow_up && !window.is_zero() {
            window
        } else if session.doubt {
            SURELY + ONLY_A_COUGH
        } else {
            return self.end_session();
        };
        session.waits_until = Some(now + waits);
    }

    // -- The server -----------------------------------------------------------------------------

    fn sound(&mut self, now: Duration, frame: &SoundFrame) {
        let Some(session) = &mut self.session else { return };
        if session.id != frame.session_id {
            return;
        }
        let Phase::Reply(reply) = &mut session.phase else { return };
        // What comes for an earlier turn was stopped by the user.
        if reply.turn == frame.turn && !reply.complete {
            (reply.sound, reply.since) = (true, now);
            reply.given += Duration::from_millis(frame.sound.len() as u64 / BYTES_A_MS);
            self.body.speak(&frame.sound, frame.first_words);
        }
    }

    fn server(&mut self, now: Duration, message: ServerToApp) {
        match message {
            ServerToApp::Caption(caption) => {
                let Some(session) = self.session.as_ref().filter(|session| session.id == caption.session_id) else {
                    return;
                };
                let now_heard = match &session.phase {
                    Phase::Reply(reply) => i64::from(reply.turn) == caption.turn,
                    Phase::Hearing { .. } => i64::from(session.turn) == caption.turn,
                    Phase::Quiet => false,
                };
                if caption.turn == 0 {
                    if caption.who == CaptionWho::Assistant && !caption.text.is_empty() {
                        // In a conversation, the user looks at the bar.
                        if session.way == Way::Closed {
                            self.body.greet(&caption.text);
                        } else {
                            self.view.says = caption.text;
                        }
                    }
                } else if now_heard {
                    match caption.who {
                        CaptionWho::User => self.view.hears = caption.text,
                        CaptionWho::Assistant => self.view.says = caption.text,
                        CaptionWho::Unknown => {}
                    }
                }
            }
            ServerToApp::State(state) => {
                let Some(session) = &mut self.session else { return };
                if state.session_id.as_ref().is_some_and(|id| *id != session.id) {
                    return;
                }
                let turn = state.turn.and_then(|turn| u32::try_from(turn).ok());
                match state.state {
                    OrbState::Idle => {
                        session.over = true;
                        self.no_more_sound(now, turn);
                    }
                    OrbState::Listening => self.no_more_sound(now, turn),
                    OrbState::Working | OrbState::Speaking | OrbState::Unknown => {}
                }
            }
            ServerToApp::Notice(notice) => {
                self.body.tell(&notice.text);
                if notice.kind == NoticeKind::MovedToPhone {
                    self.stop();
                }
            }
            // The bar waits for the answer to what was typed, and one that has failed ends that too.
            ServerToApp::Error(error)
                if self.session.is_some() || (error.about.is_some() && error.about == self.typed) =>
            {
                self.typed = None;
                // It may have been somebody after all.
                if let Some(session) = &mut self.session {
                    session.broke_in = false;
                }
                self.body.tell(&error.message);
            }
            _ => {}
        }
    }

    /// The server has sent everything for this turn. Without a turn, it means whatever is going on.
    fn no_more_sound(&mut self, now: Duration, turn: Option<u32>) {
        let Some(session) = &mut self.session else { return };
        match &mut session.phase {
            Phase::Reply(reply) if turn.is_none_or(|turn| turn == reply.turn) => {
                (reply.complete, reply.since) = (true, now);
                if reply.sound {
                    self.body.finish();
                } else {
                    self.reply_is_over(now);
                }
            }
            // It does not want to hear anything, so the user should not go on talking to it.
            Phase::Quiet | Phase::Hearing { .. } if session.over && turn.is_none_or(|turn| turn >= session.turn) => {
                self.end_session();
            }
            _ => {}
        }
    }

    fn greet(&mut self, now: Duration) {
        if !self.online || self.greets.take_if(|until| now < *until).is_none() {
            return;
        }
        if self.can_talk && !self.locked && self.session.is_none() && self.body.may_greet() {
            let is_first = std::mem::take(&mut self.first_run);
            let trigger = if is_first { SessionStartTrigger::FirstRun } else { SessionStartTrigger::AppStart };
            self.begin_session(trigger, None, Way::Closed);
            if let Some(session) = &mut self.session {
                session.phase = Phase::Reply(Reply::new(0, now, now));
            }
        }
    }

    /// Lets the assistant say something by itself, as soon as nobody else speaks. In a conversation, the user can go on
    /// afterwards as after every reply. Otherwise, the microphone stays closed (decision 0009).
    fn announce(&mut self, now: Duration) {
        while self.news.front().is_some_and(|(_, until)| now >= *until) {
            self.news.pop_front();
        }
        if self.news.is_empty() || self.key.is_some() {
            return;
        }
        if !self.online || !self.can_talk || self.locked {
            // It can be read. Nobody wants to hear it when they come back.
            self.news.clear();
            return;
        }
        let hears = match &self.session {
            None => None,
            Some(session) if matches!(session.phase, Phase::Quiet) && !session.finder.speaking() && !session.over => {
                (session.way == Way::HandsFree).then_some((session.hears, session.dead, session.chime))
            }
            Some(_) => return,
        };
        if hears.is_none() && !self.body.may_greet() {
            self.news.clear();
            return;
        }
        let Some((about, _)) = self.news.pop_front() else { return };
        let way = if hears.is_some() { Way::HandsFree } else { Way::Closed };
        // The microphone stays open, so the old session only makes room.
        if way == Way::Closed {
            self.end_session();
        }
        self.begin_session(SessionStartTrigger::Announcement, Some(about), way);
        if let Some(session) = &mut self.session {
            session.phase = Phase::Reply(Reply::new(0, now, now));
            (session.hears, session.dead, session.chime) = hears.unwrap_or((false, true, false));
        }
    }

    // -- The session ----------------------------------------------------------------------------

    fn begin_session(&mut self, trigger: SessionStartTrigger, about: Option<String>, way: Way) {
        // Somebody may just be trying the microphone in the first run, and here it is to stay closed.
        if way == Way::Closed {
            self.body.stop_listening();
        }
        let session_id = new_uuid();
        let (id, v, ts) = envelope();
        self.body.send(AppToServer::SessionStart(SessionStartMessage {
            id,
            v,
            ts,
            session_id: session_id.clone(),
            trigger,
            about,
            codec: Codec::Pcm16,
            push_to_talk: false,
        }));
        self.session = Some(Session {
            id: session_id,
            way,
            finder: SpeechFinder::new(time(self.listening.silence_ms)),
            kept: VecDeque::new(),
            unclear: Vec::new(),
            impatient: false,
            number: 0,
            turn: 0,
            phase: Phase::Quiet,
            doubt: false,
            paused: false,
            broke_in: false,
            enough: SURELY,
            waits_until: None,
            hears: false,
            dead: true,
            chime: false,
            over: false,
        });
    }

    fn end_session(&mut self) {
        let Some(session) = self.session.take() else { return };
        if session.way != Way::Closed {
            self.body.stop_listening();
        }
        let (id, v, ts) = envelope();
        self.body.send(AppToServer::SessionEnd(SessionEndMessage { id, v, ts, session_id: session.id }));
    }

    /// The connection is gone, and the server has forgotten the session. Returns whether there was one.
    fn drop_session(&mut self) -> bool {
        let Some(session) = self.session.take() else { return false };
        if session.way != Way::Closed {
            self.body.stop_listening();
        }
        self.body.hush();
        true
    }

    fn tick(&mut self, now: Duration) {
        let Some(session) = &mut self.session else { return };
        if session.way == Way::Undecided && self.key.is_some_and(|since| now >= since + HOLD) {
            // With the key, only the user says when they speak.
            self.look_back(now, false);
            if let Some(session) = &mut self.session {
                session.way = Way::Held;
            }
            return self.begin_turn(now);
        }
        match &session.phase {
            Phase::Quiet if session.waits_until.is_some_and(|until| now >= until) => {
                let (hears, dead) = (session.hears, session.dead);
                self.end_session();
                match (hears, dead) {
                    (false, _) => self.body.deaf(Deaf::Broken),
                    (true, true) => self.body.deaf(Deaf::SwitchedOff),
                    (true, false) => self.body.chime(Chime::Done),
                }
            }
            Phase::Hearing { since, .. } if now >= *since + LONGEST => {
                if session.way == Way::Held {
                    session.way = Way::Closed;
                    self.body.stop_listening();
                }
                self.end_turn(now);
            }
            Phase::Reply(reply) if now >= reply.limit() => {
                // What has come can be read.
                let asked = reply.turn > 0 && !reply.complete;
                self.stop();
                if asked {
                    self.body.tell(NO_ANSWER);
                }
            }
            _ => {}
        }
    }

    // -- The windows ----------------------------------------------------------------------------

    fn show(&mut self) {
        self.view.live = self.session.is_some();
        self.view.microphone = self.session.as_ref().is_some_and(|session| session.hears && session.way != Way::Closed);
        self.view.mode = match &self.session {
            None => Mode::Idle,
            Some(session) => match &session.phase {
                Phase::Reply(_) if session.paused => Mode::Listening,
                Phase::Reply(reply) if reply.audible => Mode::Speaking,
                // Nobody has asked for a greeting, so nobody waits for it.
                Phase::Reply(reply) if reply.turn == 0 => Mode::Idle,
                Phase::Reply(_) => Mode::Working,
                _ if session.way == Way::Closed || !session.hears => Mode::Idle,
                _ => Mode::Listening,
            },
        };
        if self.view != self.shown {
            self.shown = self.view.clone();
            self.body.show(&self.shown);
        }
    }
}

/// Leads the conversation until nobody sends events any more. All times count from `start`.
pub async fn run<B: Body>(mut talk: Talk<B>, mut events: mpsc::UnboundedReceiver<Event>, start: Instant) {
    loop {
        let next = talk.next();
        // Without a next time, this branch is never taken.
        let tick = async {
            match next {
                Some(next) => sleep_until(start + next).await,
                None => std::future::pending().await,
            }
        };
        let event = tokio::select! {
            event = events.recv() => match event {
                Some(event) => event,
                None => return,
            },
            () = tick => Event::Tick,
        };
        talk.handle(start.elapsed(), event);
    }
}

/// How long the pieces of a conversation are. For whoever feeds it.
pub const PIECE_MS: u64 = PIECE.as_millis() as u64;

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes down what a conversation wants from the PC.
    #[derive(Default)]
    struct Notes {
        log: Vec<String>,
        /// How much of the reply the user has heard so far.
        heard_ms: u32,
        /// Pieces of sound that were sent, by turn, and how many of them were quiet.
        sent: Vec<(u32, bool)>,
        session: String,
        /// A film or a game is on.
        disturbs: bool,
        last_word: Option<Duration>,
    }

    impl Notes {
        fn note(&mut self, what: impl Into<String>) {
            self.log.push(what.into());
        }
    }

    impl Body for Notes {
        fn listen(&mut self) {
            self.note("listen");
        }
        fn stop_listening(&mut self) {
            self.note("stop listening");
        }
        fn speak(&mut self, sound: &[u8], ready: bool) {
            self.note(format!("speak {}{}", sound.len(), if ready { " ready" } else { "" }));
        }
        fn finish(&mut self) {
            self.note("finish");
        }
        fn pause(&mut self) {
            self.note("pause");
        }
        fn go_on(&mut self) {
            self.note("go on");
        }
        fn nobody_spoke(&mut self) {
            self.note("nobody spoke");
        }
        fn somebody_spoke(&mut self) {
            self.note("somebody spoke");
        }
        fn hush(&mut self) -> u32 {
            self.note("hush");
            std::mem::take(&mut self.heard_ms)
        }
        fn send(&mut self, message: AppToServer) {
            let note = match &message {
                AppToServer::SessionStart(m) => {
                    self.session.clone_from(&m.session_id);
                    self.sent.clear();
                    let about = m.about.as_ref().map(|about| format!(" of {about}")).unwrap_or_default();
                    format!("start {:?}{about}", m.trigger)
                }
                AppToServer::SpeechEnd(m) => format!("end of {} after {}", m.turn, m.silence_ms),
                AppToServer::Interrupt(m) => format!("interrupt {} at {}", m.turn, m.heard_ms),
                AppToServer::TurnHeard(m) => {
                    let breaks = match [m.lowered, m.paused, m.gaps] {
                        [None, None, None] => ", and no word of breaks".to_owned(),
                        breaks if breaks == [Some(0); 3] => String::new(),
                        breaks => format!(", breaks {:?}", breaks.map(Option::unwrap)),
                    };
                    format!("heard {}: {} {:?} {}{breaks}", m.turn, m.first_sound_ms, m.answer_ms, m.heard_ms)
                }
                AppToServer::SessionEnd(_) => "leave".to_owned(),
                AppToServer::TextInput(m) => format!("type {}", m.text),
                other => panic!("{other:?}"),
            };
            self.note(note);
        }
        fn send_sound(&mut self, frame: SoundFrame) {
            assert_eq!(frame.session_id, self.session);
            assert_eq!(frame.number as usize, self.sent.len());
            assert_eq!(frame.sound.len(), 640);
            self.sent.push((frame.turn, frame.quiet));
        }
        fn asked(&mut self, last_word: Duration) {
            self.last_word = Some(last_word);
        }
        fn show(&mut self, view: &View) {
            self.note(format!("{:?}", view.mode));
        }
        fn open_bar(&mut self) {
            self.note("bar");
        }
        fn close_bar(&mut self) {
            self.note("no bar");
        }
        fn chime(&mut self, chime: Chime) {
            self.note(format!("chime {chime:?}"));
        }
        fn tell(&mut self, text: &str) {
            self.note(format!("tell {text}"));
        }
        fn may_greet(&mut self) -> bool {
            self.note("may greet?");
            !self.disturbs
        }
        fn greet(&mut self, text: &str) {
            self.note(format!("greet {text}"));
        }
        fn deaf(&mut self, why: Deaf) {
            self.note(format!("deaf {why:?}"));
        }
    }

    /// A PC on which time passes only when the test says so.
    struct Pc {
        talk: Talk<Notes>,
        now: Duration,
    }

    impl Pc {
        fn new() -> Self {
            let mut pc = Self { talk: Talk::new(Notes::default(), true, false), now: Duration::from_secs(100) };
            pc.online(true);
            pc
        }

        fn online(&mut self, can_talk: bool) {
            self.on(Event::Online {
                listening: Some(Listening { silence_ms: 600, follow_up_ms: 8_000 }),
                can_talk,
                adds_up_breaks: true,
            });
        }

        fn on(&mut self, event: Event) {
            self.talk.handle(self.now, event);
        }

        /// What was noted since the last time.
        fn notes(&mut self) -> Vec<String> {
            std::mem::take(&mut self.talk.body().log)
        }

        /// Time passes, and the timer of the app works.
        fn pass(&mut self, ms: u64) {
            let until = self.now + Duration::from_millis(ms);
            while let Some(next) = self.talk.next().filter(|next| *next <= until) {
                self.now = self.now.max(next);
                self.on(Event::Tick);
            }
            self.now = until;
        }

        /// The microphone hears something for a while.
        fn hear(&mut self, voice: f32, ms: u64) {
            self.hear_as(Whose::TheUsers, voice, ms);
        }

        fn hear_as(&mut self, whose: Whose, voice: f32, ms: u64) {
            for _ in 0..ms / PIECE_MS {
                self.pass(PIECE_MS);
                let over = self.talk.shown.mode == Mode::Speaking;
                let room = Room::Echoes;
                let piece = Piece { sound: vec![1; 320], voice, new: true, over, room, whose, ..Piece::default() };
                self.on(Event::Heard { piece, at: self.now });
            }
        }

        fn write(&mut self, text: &str) {
            let (id, v, ts) = ("typed-0001".to_owned(), 1, "2026-12-26T09:30:00.000Z".to_owned());
            self.on(Event::Sent(Box::new(TextInputMessage { id, v, ts, session_id: None, text: text.to_owned() })));
        }

        fn tap(&mut self) {
            self.on(Event::KeyDown);
            self.hear(0.1, 80);
            self.on(Event::KeyUp);
        }

        /// A sentence of one second, and the silence after it.
        fn say(&mut self) {
            self.hear(0.1, 400);
            self.hear(0.95, 1_000);
            self.hear(0.05, 600);
        }

        fn sound(&mut self, turn: u32, ready: bool) {
            let session_id = self.talk.body().session.clone();
            let sound = vec![0; 4_800];
            self.on(Event::Sound(SoundFrame {
                session_id,
                turn,
                number: 0,
                codec: Codec::Pcm16,
                quiet: false,
                first_words: ready,
                sound,
            }));
        }

        fn server(&mut self, message: &str) {
            let session = self.talk.body().session.clone();
            let head = r#"{"id":"msg-0001-sample","v":1,"ts":"2026-12-26T09:30:00.000Z","#;
            let message = format!("{head}{}", message.replace('$', &session));
            self.on(Event::Server(Box::new(serde_json::from_str(&message).unwrap())));
        }

        fn state(&mut self, state: &str, turn: u32) {
            self.server(&format!(r#""type":"state","session_id":"$","turn":{turn},"state":"{state}"}}"#));
        }

        fn caption(&mut self, turn: u32, who: &str, text: &str) {
            self.server(&format!(
                r#""type":"caption","session_id":"$","turn":{turn},"who":"{who}","text":"{text}","final":true}}"#
            ));
        }

        fn shown(&self) -> &View {
            &self.talk.shown
        }

        /// The whole way to a reply that the user is hearing.
        fn until_the_assistant_speaks(&mut self) {
            self.tap();
            self.say();
            self.pass(300);
            self.sound(1, false);
            self.pass(100);
            self.on(Event::Audible { ready: false });
            self.notes();
        }
    }

    #[test]
    fn a_tap_opens_the_bar_and_the_microphone_and_a_sentence_goes_all_the_way() {
        let mut pc = Pc::new();
        pc.tap();
        assert_eq!(pc.notes(), ["bar", "start Hotkey", "listen", "Idle", "Listening", "chime Listening"]);
        pc.say();
        // 340 ms from before the first word, the sentence, and the silence after it.
        let sent = std::mem::take(&mut pc.talk.body().sent);
        assert_eq!(sent.len(), 17 + 50 + 30);
        assert_eq!(
            (sent.iter().all(|(turn, _)| *turn == 1), sent.iter().filter(|(_, quiet)| *quiet).count()),
            (true, 47)
        );
        assert_eq!(pc.notes(), ["end of 1 after 600", "Working"]);

        pc.caption(1, "user", "What time is it?");
        assert_eq!(pc.shown().hears, "What time is it?");
        pc.pass(340);
        pc.sound(1, true);
        pc.on(Event::Audible { ready: true });
        assert_eq!(pc.shown().mode, Mode::Speaking);
        pc.pass(700);
        pc.on(Event::Waiting);
        assert_eq!(pc.shown().mode, Mode::Working);
        pc.pass(1_000);
        pc.sound(1, false);
        pc.on(Event::Audible { ready: false });
        pc.caption(1, "assistant", "It is four.");
        pc.state("listening", 1);
        pc.notes();
        pc.pass(900);
        pc.talk.body().heard_ms = 1_600;
        pc.on(Event::Spoken);
        assert_eq!(pc.notes(), ["hush", "heard 1: 940 Some(2640) 1600", "Listening"]);
        assert_eq!((pc.shown().says.as_str(), pc.shown().live), ("It is four.", true));

        // Nobody says anything more, so the microphone closes after eight seconds.
        pc.hear(0.1, 7_980);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.hear(0.1, 40);
        assert_eq!(pc.notes(), ["stop listening", "leave", "chime Done", "Idle"]);
        assert_eq!((pc.shown().says.as_str(), pc.shown().live), ("It is four.", false));
        assert_eq!(pc.talk.next(), None);
    }

    #[test]
    fn a_follow_up_needs_no_key_and_has_a_number_of_its_own() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.state("listening", 1);
        pc.on(Event::Spoken);
        pc.notes();
        pc.pass(5_000);
        pc.say();
        assert_eq!(pc.notes(), ["end of 2 after 600", "Working"]);
        assert_eq!((pc.shown().hears.as_str(), pc.shown().says.as_str()), ("", ""));

        // The server can want the microphone closed after every reply. A tap still opens it.
        let mut pc = Pc::new();
        pc.on(Event::Online {
            listening: Some(Listening { silence_ms: 600, follow_up_ms: 0 }),
            can_talk: true,
            adds_up_breaks: true,
        });
        pc.until_the_assistant_speaks();
        pc.state("listening", 1);
        pc.on(Event::Spoken);
        assert!(!pc.shown().live);

        // Without the setting, the microphone closes with the end of the reply.
        let mut pc = Pc::new();
        pc.on(Event::FollowUp(false));
        pc.until_the_assistant_speaks();
        pc.state("listening", 1);
        pc.on(Event::Spoken);
        assert_eq!(pc.notes()[2..], ["heard 1: 1000 None 0", "stop listening", "leave", "Idle"]);
    }

    #[test]
    fn while_the_key_is_held_everything_counts_and_the_end_is_the_moment_it_is_let_go() {
        let mut pc = Pc::new();
        pc.on(Event::KeyDown);
        pc.hear(0.9, 240);
        assert!(pc.talk.body().sent.is_empty(), "it is not clear yet whether it is a tap");
        pc.hear(0.9, 300);
        // A long pause does not end it.
        pc.hear(0.05, 1_000);
        pc.hear(0.9, 400);
        pc.hear(0.05, 100);
        pc.notes();
        pc.on(Event::KeyUp);
        assert_eq!(pc.notes(), ["stop listening", "end of 1 after 0", "Working"], "the wait begins only now");
        assert_eq!(pc.talk.body().sent.len(), (240 + 300 + 1_000 + 400 + 100) / 20);
        // The microphone stays closed after the reply.
        pc.sound(1, false);
        pc.on(Event::Audible { ready: false });
        pc.state("listening", 1);
        pc.on(Event::Spoken);
        assert_eq!(pc.notes().last().unwrap(), "Idle");
        assert!(!pc.shown().live);
    }

    #[test]
    fn whoever_speaks_while_tapping_does_not_have_to_begin_again() {
        let mut pc = Pc::new();
        pc.on(Event::KeyDown);
        pc.hear(0.9, 200);
        pc.on(Event::KeyUp);
        assert!(!pc.notes().iter().any(|note| note.starts_with("chime")));
        pc.hear(0.9, 500);
        pc.hear(0.05, 600);
        assert_eq!(pc.talk.body().sent.len(), 1_300 / 20);
        assert_eq!(pc.notes(), ["end of 1 after 600", "Working"]);
    }

    #[test]
    fn the_user_talks_over_the_assistant_and_it_falls_silent_in_time() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear(0.3, 2_000);
        pc.hear(0.45, 40);
        pc.hear(0.1, 200);
        pc.hear(0.9, 100);
        assert_eq!(pc.notes(), Vec::<String>::new(), "it goes on as if nothing were, until that is certain");
        pc.talk.body().heard_ms = 2_100;
        pc.talk.body().sent.clear();
        // The numbers go on, so the notes have to as well.
        let before = pc.talk.session.as_ref().unwrap().number;
        pc.talk.session.as_mut().unwrap().number = 0;
        pc.hear(0.9, 120);
        assert_eq!(pc.notes(), ["pause", "Listening"], "after 0.2 seconds");
        pc.hear(0.9, 100);
        assert_eq!(pc.notes(), ["hush", "heard 1: 1000 None 2100", "interrupt 1 at 2100"]);
        assert!(before > 0);
        pc.hear(0.9, 380);
        pc.hear(0.05, 600);
        assert_eq!(pc.notes(), ["end of 2 after 600", "Working"]);
        // From 340 ms before the first word on, although that was still in doubt.
        assert_eq!(pc.talk.body().sent.len(), (340 + 700 + 600) / 20);

        // What still comes for the first turn is not heard any more.
        pc.sound(1, false);
        pc.state("listening", 1);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.sound(2, false);
        assert_eq!(pc.notes(), ["speak 4800"]);
    }

    #[test]
    fn what_sounds_like_a_voice_that_breaks_is_counted() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        // With a headset, nobody hears anything of a cough.
        pc.hear(0.9, 140);
        pc.hear(0.05, 1_000);
        // Over a loudspeaker, the assistant takes something for somebody who speaks over it, and it was nobody.
        pc.hear_as(Whose::Unclear, 0.9, 1_000);
        pc.hear_as(Whose::Unclear, 0.1, 500);
        pc.hear_as(Whose::OverIt, 0.9, 20);
        pc.hear_as(Whose::Unclear, 0.05, 1_000);
        // Its sound comes too late, and the PC is busy. And once it does something between two sentences.
        pc.on(Event::Waiting);
        pc.pass(400);
        pc.on(Event::Audible { ready: false });
        pc.on(Event::Gap);
        pc.on(Event::Waiting);
        pc.pass(3_000);
        pc.on(Event::Audible { ready: false });
        pc.state("listening", 1);
        pc.talk.body().heard_ms = 4_000;
        pc.on(Event::Spoken);
        let notes = pc.notes();
        assert!(notes.iter().any(|note| note.ends_with("4000, breaks [0, 1, 2]")), "{notes:?}");

        // An older server would refuse the whole message.
        let mut pc = Pc::new();
        pc.on(Event::Online { listening: None, can_talk: true, adds_up_breaks: false });
        pc.until_the_assistant_speaks();
        pc.on(Event::Gap);
        pc.state("listening", 1);
        pc.on(Event::Spoken);
        let notes = pc.notes();
        assert!(notes.iter().any(|note| note.ends_with("0, and no word of breaks")), "{notes:?}");
    }

    #[test]
    fn with_a_headset_the_assistant_goes_on_through_a_cough_and_stops_for_a_word() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        for _ in 0..3 {
            pc.hear(0.9, 180);
            pc.hear(0.05, 400);
        }
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.hear(0.9, 340);
        assert_eq!(pc.notes(), ["pause", "Listening", "hush", "heard 1: 1000 None 0", "interrupt 1 at 0"]);
        // A long cough, or its own voice because the headset was pulled out a moment ago: nothing of the reply is lost.
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear(0.9, 260);
        pc.hear(0.05, 300);
        assert_eq!(pc.notes(), ["pause", "Listening", "go on", "Speaking"]);
        // Its last word is over while somebody has just begun to speak. That is no interruption, and nothing of it is lost.
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.state("listening", 1);
        pc.hear(0.9, 100);
        pc.on(Event::Spoken);
        pc.notes();
        let before = pc.talk.body().sent.len();
        pc.hear(0.9, 400);
        pc.hear(0.05, 600);
        assert_eq!(pc.notes(), ["end of 2 after 600", "Working"]);
        assert!(pc.talk.body().sent.len() - before >= (100 + 400 + 600) / 20);
        // Also if the microphone closes after a reply. Without a word, it does so a moment later.
        for (goes_on, last) in [(400, "Working"), (40, "Idle")] {
            let mut pc = Pc::new();
            pc.on(Event::FollowUp(false));
            pc.until_the_assistant_speaks();
            pc.state("listening", 1);
            pc.hear(0.9, 100);
            pc.on(Event::Spoken);
            assert!(!pc.notes().contains(&"stop listening".to_owned()));
            pc.hear(0.9, goes_on);
            pc.hear(0.05, 600);
            assert_eq!(pc.notes().last().unwrap(), last);
        }
    }

    #[test]
    fn whoever_holds_the_key_over_the_assistant_sends_nothing_of_what_it_has_just_said() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear_as(Whose::Unclear, 0.05, 3_000);
        let before = pc.talk.body().sent.len();
        pc.on(Event::KeyDown);
        pc.hear(0.9, 1_000);
        pc.on(Event::KeyUp);
        let sent = (pc.talk.body().sent.len() - before) * 20;
        assert!((1_500..=1_520).contains(&sent), "{sent}");
    }

    #[test]
    fn whoever_speaks_over_the_loudspeaker_is_noticed_later_and_all_of_it_is_sent() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear_as(Whose::Unclear, 0.05, 3_000);
        // The canceller lets only parts of it through.
        for _ in 0..4 {
            pc.hear_as(Whose::Unclear, 0.9, 100);
            pc.hear_as(Whose::Unclear, 0.05, 200);
        }
        assert_eq!(pc.notes(), Vec::<String>::new());
        let before = pc.talk.body().sent.len();
        pc.hear_as(Whose::OverIt, 0.9, 20);
        assert_eq!(pc.notes(), ["pause", "Listening"]);
        pc.hear(0.9, 100);
        assert_eq!(pc.notes(), ["somebody spoke", "hush", "heard 1: 1000 None 0", "interrupt 1 at 0"]);
        let sent = (pc.talk.body().sent.len() - before) * 20;
        assert!((340 + 1_200 + 60..=340 + 1_200 + 120).contains(&sent), "{sent}");
    }

    #[test]
    fn when_it_stops_and_there_was_not_a_word_the_ears_learn_from_it() {
        // The assistant has stopped because of its own voice, and the server finds nothing in what it got.
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear_as(Whose::Unclear, 0.9, 200);
        pc.hear_as(Whose::OverIt, 0.9, 140);
        pc.hear(0.05, 600);
        assert!(pc.notes().ends_with(&["end of 2 after 600".to_owned(), "Working".to_owned()]));
        pc.state("listening", 2);
        assert_eq!(pc.notes(), ["hush", "nobody spoke", "Listening"]);
        // And now somebody has really said something, to which there is nothing to say.
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear_as(Whose::Unclear, 0.9, 200);
        pc.hear_as(Whose::OverIt, 0.9, 140);
        pc.hear(0.05, 600);
        pc.caption(2, "user", "Never mind.");
        pc.state("listening", 2);
        assert!(!pc.notes().contains(&"nobody spoke".to_owned()));
    }

    #[test]
    fn what_was_only_the_assistants_own_voice_makes_it_wait_for_a_moment() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.hear_as(Whose::Unclear, 0.9, 100);
        pc.hear_as(Whose::OverIt, 0.9, 40);
        pc.hear_as(Whose::Unclear, 0.05, 280);
        assert_eq!(pc.notes(), ["pause", "Listening"]);
        // Meanwhile more of the reply comes.
        pc.sound(1, false);
        pc.state("listening", 1);
        pc.hear(0.05, 40);
        assert_eq!(
            pc.notes(),
            ["speak 4800", "finish", "nobody spoke", "go on", "Speaking"],
            "and the ears learn from it"
        );
        assert_eq!(pc.talk.session.as_ref().unwrap().turn, 1);
        pc.on(Event::Spoken);
        pc.hear(0.9, 40);
        pc.hear(0.05, 8_000);
        assert_eq!(pc.notes().last().unwrap(), "Idle", "a click is no beginning either");
        assert_eq!(pc.talk.session.as_ref().map(|s| s.turn), None);
    }

    #[test]
    fn going_on_before_the_reply_has_begun_takes_the_turn_back() {
        let mut pc = Pc::new();
        pc.tap();
        pc.say();
        pc.notes();
        pc.hear(0.9, 300);
        assert_eq!(pc.notes(), ["pause", "Listening", "hush", "interrupt 1 at 0"]);
        pc.hear(0.05, 600);
        assert_eq!(pc.notes(), ["end of 2 after 600", "Working"]);
    }

    #[test]
    fn a_held_key_asks_for_something_as_soon_as_the_microphone_gives_a_sound() {
        // The microphone of a Bluetooth headset has not begun yet.
        let mut pc = Pc::new();
        pc.on(Event::KeyDown);
        pc.pass(600);
        pc.notes();
        pc.on(Event::KeyUp);
        assert_eq!(
            pc.notes(),
            [
                "stop listening",
                "interrupt 1 at 0",
                "leave",
                "tell Your microphone wasn't ready yet. Please say it again.",
                "Idle"
            ]
        );
        // One that never gives anything does not work.
        pc.on(Event::KeyDown);
        pc.on(Event::KeyUp);
        pc.pass(9_000);
        assert!(pc.notes().contains(&"deaf Broken".to_owned()));
        // Somebody whispers. The speech detection does not notice it, but the server gets it.
        pc.on(Event::KeyDown);
        pc.hear(0.1, 600);
        pc.notes();
        pc.on(Event::KeyUp);
        assert_eq!(pc.notes(), ["stop listening", "end of 1 after 0", "Working"]);
    }

    #[test]
    fn escape_silences_the_assistant_and_so_does_the_shortcut_for_it() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.talk.body().heard_ms = 500;
        pc.on(Event::Escape);
        assert_eq!(
            pc.notes(),
            ["hush", "heard 1: 1000 None 500", "interrupt 1 at 500", "stop listening", "leave", "Idle"]
        );
        // In the middle of a sentence as well.
        pc.tap();
        pc.hear(0.9, 400);
        pc.notes();
        pc.on(Event::StopEverything);
        assert_eq!(pc.notes(), ["interrupt 1 at 0", "stop listening", "leave", "Idle", "no bar"]);
        // And when nothing is going on, it only closes the bar.
        pc.on(Event::StopEverything);
        assert_eq!(pc.notes(), ["no bar"]);
    }

    #[test]
    fn typing_closes_the_microphone_and_lets_the_assistant_finish() {
        let mut pc = Pc::new();
        pc.tap();
        pc.notes();
        pc.on(Event::Typing);
        assert_eq!(pc.notes(), ["stop listening", "leave", "Idle"]);
        pc.on(Event::Typing);
        assert_eq!(pc.notes(), Vec::<String>::new());

        pc.until_the_assistant_speaks();
        pc.on(Event::Typing);
        assert_eq!(pc.notes(), ["stop listening", "Speaking"]);
        pc.hear(0.95, 1_000);
        assert_eq!(pc.notes(), Vec::<String>::new());
        // The server has to know what was heard before it answers what was typed.
        pc.talk.body().heard_ms = 700;
        pc.write("What was his name?");
        assert_eq!(
            pc.notes(),
            ["hush", "heard 1: 1000 None 700", "interrupt 1 at 700", "leave", "Idle", "type What was his name?"]
        );
    }

    #[test]
    fn when_something_typed_fails_on_the_server_the_user_hears_of_it() {
        let mut pc = Pc::new();
        pc.write("Hello");
        pc.notes();
        pc.server(r#""type":"error","code":"server_error","message":"Of something else.","about":"other-0001"}"#);
        assert_eq!(pc.notes(), Vec::<String>::new());
        let failure = r#""type":"error","code":"server_error","message":"Try again.","about":"typed-0001"}"#;
        pc.server(failure);
        pc.server(failure);
        assert_eq!(pc.notes(), ["tell Try again."], "once");
    }

    #[test]
    fn a_pause_that_was_not_needed_is_always_taken_back() {
        let mut pc = Pc::new();
        pc.tap();
        pc.say();
        // The user goes on, and in the same moment the server has nothing to say to the first part.
        pc.hear(0.9, 80);
        assert_eq!(pc.notes().last().unwrap(), "Listening", "it waits until it is clear whether somebody speaks");
        pc.state("listening", 1);
        assert_eq!(pc.notes(), ["hush"]);
        pc.hear(0.9, 400);
        pc.hear(0.05, 600);
        assert_eq!(pc.notes(), ["end of 2 after 600", "Working"], "and not a word is lost");
    }

    #[test]
    fn a_loudspeaker_that_stands_still_does_not_keep_the_microphone_open() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        // A long story: as long as it plays, nothing happens.
        for _ in 0..600 {
            pc.sound(1, false);
        }
        pc.state("listening", 1);
        pc.notes();
        pc.pass(60_000);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.pass(11_000);
        assert_eq!(pc.notes(), ["hush", "heard 1: 1000 None 0", "interrupt 1 at 0", "stop listening", "leave", "Idle"]);
    }

    #[test]
    fn whatever_ends_a_reply_that_is_paused_the_next_one_is_heard() {
        for (what, end) in [
            ("Esc", Event::Escape),
            ("stop everything", Event::StopEverything),
            ("mute", Event::Mute),
            ("typing", Event::Typing),
            ("the lock", Event::Locked(true)),
            ("no connection", Event::Offline),
            ("no microphone", Event::Deaf(Deaf::Missing)),
        ] {
            let mut pc = Pc::new();
            pc.until_the_assistant_speaks();
            // Somebody seems to talk over the assistant, and it is not certain yet.
            pc.hear_as(Whose::OverIt, 0.95, 60);
            assert!(pc.notes().contains(&"pause".to_owned()), "{what}");
            pc.on(end);
            let notes = pc.notes();
            assert!(notes.iter().any(|note| note == "hush" || note == "go on"), "{what}: {notes:?}");
        }
    }

    #[test]
    fn one_can_always_see_whether_the_microphone_is_open() {
        let mut pc = Pc::new();
        assert!(!pc.shown().microphone);
        pc.until_the_assistant_speaks();
        assert_eq!((pc.shown().mode, pc.shown().microphone), (Mode::Speaking, true));
        pc.on(Event::Mute);
        assert_eq!((pc.shown().mode, pc.shown().microphone), (Mode::Speaking, false));
    }

    #[test]
    fn over_music_it_first_has_to_be_clear_who_speaks_and_nothing_is_lost() {
        let hear_while = |over: bool, pc: &mut Pc, room: Room, voice: f32, ms: u64| {
            for _ in 0..ms / PIECE_MS {
                pc.pass(PIECE_MS);
                let piece = Piece { sound: vec![1; 320], voice, new: true, over, room, ..Piece::default() };
                pc.on(Event::Heard { piece, at: pc.now });
            }
        };
        let hear = |pc: &mut Pc, room: Room, voice: f32, ms: u64| hear_while(true, pc, room, voice, ms);
        // Something plays while the user taps, and somebody speaks at once.
        let mut pc = Pc::new();
        pc.tap();
        hear(&mut pc, Room::Unknown, 0.9, 1_200);
        assert!(pc.talk.body().sent.is_empty());
        // It was the user: they wear a headset.
        hear(&mut pc, Room::Silent, 0.9, 200);
        assert!(pc.talk.body().sent.len() >= (1_200 + 200) / 20);
        hear(&mut pc, Room::Silent, 0.05, 600);
        assert_eq!(pc.notes().last().unwrap(), "Working");
        // A short word can be over before it is clear.
        let mut pc = Pc::new();
        pc.tap();
        hear(&mut pc, Room::Unknown, 0.9, 400);
        hear(&mut pc, Room::Unknown, 0.05, 700);
        hear(&mut pc, Room::Silent, 0.05, 20);
        assert_eq!(pc.notes().last().unwrap(), "Working");
        // It was the film, and the user says nothing yet.
        let mut pc = Pc::new();
        pc.tap();
        hear(&mut pc, Room::Unknown, 0.9, 900);
        hear(&mut pc, Room::Echoes, 0.05, 1_000);
        assert!(pc.talk.body().sent.is_empty());
        hear(&mut pc, Room::Echoes, 0.9, 300);
        assert_eq!(pc.shown().mode, Mode::Listening);
        assert!((300 / 20..=700 / 20).contains(&pc.talk.body().sent.len()));
        // A film that makes a pause is still one. It waits two seconds at the most.
        let mut pc = Pc::new();
        pc.tap();
        hear(&mut pc, Room::Unknown, 0.9, 1_000);
        hear_while(false, &mut pc, Room::Unknown, 0.05, 900);
        assert!(pc.talk.body().sent.is_empty());
        hear_while(false, &mut pc, Room::Unknown, 0.9, 300);
        assert!(!pc.talk.body().sent.is_empty());
        // The app's own short sound is none, and whoever speaks at once is heard as soon as it is over.
        let mut pc = Pc::new();
        pc.tap();
        hear(&mut pc, Room::Unknown, 0.05, 200);
        hear(&mut pc, Room::Unknown, 0.9, 500);
        hear_while(false, &mut pc, Room::Unknown, 0.9, 40);
        assert!(pc.talk.body().sent.len() >= 540 / 20);
        // Whoever holds the key says by themselves when they speak.
        let mut pc = Pc::new();
        pc.on(Event::KeyDown);
        hear(&mut pc, Room::Unknown, 0.9, 800);
        assert!(pc.talk.body().sent.len() >= 780 / 20);
        pc.on(Event::KeyUp);
        assert_eq!(pc.notes().last().unwrap(), "Working");
    }

    #[test]
    fn a_muted_microphone_stays_closed_and_the_user_can_see_why() {
        let mut pc = Pc::new();
        pc.on(Event::Mute);
        assert!(pc.shown().muted);
        pc.notes();
        pc.tap();
        assert_eq!(pc.notes(), ["bar", "tell Your microphone is muted."]);
        pc.on(Event::Mute);
        pc.tap();
        assert!(pc.notes().contains(&"listen".to_owned()));
        // In the middle of a sentence, nothing of it is used.
        pc.hear(0.9, 400);
        pc.on(Event::Mute);
        assert_eq!(pc.notes(), ["interrupt 1 at 0", "stop listening", "leave", "Idle"]);
        // While the assistant speaks, only the microphone closes.
        pc.on(Event::Mute);
        pc.until_the_assistant_speaks();
        pc.on(Event::Mute);
        assert_eq!(pc.notes(), ["stop listening", "Speaking"]);
    }

    #[test]
    fn nothing_listens_while_windows_is_locked_or_without_a_connection() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        pc.on(Event::Locked(true));
        assert!(!pc.shown().live && pc.notes().contains(&"stop listening".to_owned()));
        pc.tap();
        assert_eq!(pc.notes(), ["bar"]);
        pc.on(Event::Locked(false));

        pc.until_the_assistant_speaks();
        pc.on(Event::Offline);
        assert_eq!(
            pc.notes(),
            ["stop listening", "hush", "tell I'm offline. I'll be back when the connection returns.", "Idle"]
        );
        pc.tap();
        assert_eq!(pc.notes(), ["bar", "tell I'm offline. I'll be back when the connection returns."]);
        // A server without a voice: the bar is only for typing.
        pc.online(false);
        pc.tap();
        assert_eq!(pc.notes(), ["bar"]);
    }

    #[test]
    fn in_the_main_window_one_talks_without_the_bar_and_the_first_greeting_of_all_says_so() {
        let mut pc = Pc::new();
        pc.on(Event::SetUp);
        assert!(pc.notes().contains(&"start FirstRun".to_owned()));
        pc.on(Event::Escape);
        pc.notes();
        pc.on(Event::TalkHere);
        let notes = pc.notes();
        assert!(notes.contains(&"listen".to_owned()) && !notes.contains(&"bar".to_owned()), "{notes:?}");
        pc.on(Event::Escape);
        pc.on(Event::Started);
        assert!(pc.notes().contains(&"start AppStart".to_owned()), "the next start is one like all others");
    }

    #[test]
    fn the_greeting_is_heard_without_opening_the_microphone() {
        let mut pc = Pc::new();
        pc.on(Event::Offline);
        pc.on(Event::Started);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.pass(50_000);
        pc.online(true);
        assert_eq!(pc.notes(), ["may greet?", "stop listening", "start AppStart", "Idle"], "nobody waits for it");
        pc.caption(0, "assistant", "Good evening, sir.");
        pc.sound(0, false);
        pc.on(Event::Audible { ready: false });
        pc.state("idle", 0);
        assert_eq!(pc.notes(), ["greet Good evening, sir.", "speak 4800", "Speaking", "finish"]);
        pc.on(Event::Spoken);
        assert_eq!(pc.notes(), ["hush", "leave", "Idle"]);
        // Once is enough, also when the connection comes back.
        pc.on(Event::Offline);
        pc.online(true);
        assert_eq!(pc.notes(), Vec::<String>::new());
        // Nobody is greeted while it would disturb, nor long after the start.
        pc.talk.body().disturbs = true;
        pc.on(Event::Started);
        assert_eq!(pc.notes(), ["may greet?"]);
        pc.talk.body().disturbs = false;
        pc.on(Event::Offline);
        pc.on(Event::Started);
        pc.pass(3 * 3_600_000);
        pc.online(true);
        assert_eq!(pc.notes(), Vec::<String>::new());
    }

    #[test]
    fn what_the_assistant_says_by_itself_waits_until_nobody_speaks() {
        let mut pc = Pc::new();
        // Nobody is talking, so it begins at once, and the microphone stays closed afterwards.
        pc.on(Event::Announce("ann-1".to_owned()));
        assert_eq!(pc.notes(), ["may greet?", "stop listening", "start Announcement of ann-1", "Idle"]);
        pc.caption(0, "assistant", "Two files moved.");
        pc.sound(0, false);
        pc.on(Event::Audible { ready: false });
        pc.state("idle", 0);
        pc.on(Event::Spoken);
        assert_eq!(pc.notes(), ["greet Two files moved.", "speak 4800", "Speaking", "finish", "hush", "leave", "Idle"]);

        // Somebody is in the middle of a sentence, and then the assistant answers it. In the pause after that, it has its turn, and
        // the conversation goes on without the key.
        pc.tap();
        pc.hear(0.95, 500);
        pc.notes();
        pc.on(Event::Announce("ann-2".to_owned()));
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.hear(0.95, 500);
        pc.hear(0.05, 600);
        assert_eq!(pc.talk.body().last_word, Some(pc.now - Duration::from_millis(600)));
        pc.sound(1, false);
        pc.on(Event::Audible { ready: false });
        pc.state("listening", 1);
        pc.notes();
        pc.on(Event::Spoken);
        let notes = pc.notes();
        assert_eq!(notes[notes.len() - 2..], ["start Announcement of ann-2", "Idle"], "{notes:?}");
        pc.caption(0, "assistant", "Shutting down.");
        assert_eq!(pc.shown().says, "Shutting down.", "the bar is open, so it is shown there");
        pc.sound(0, false);
        pc.on(Event::Audible { ready: false });
        pc.state("listening", 0);
        pc.on(Event::Spoken);
        assert_eq!(pc.shown().mode, Mode::Listening);
        pc.notes();
        pc.say();
        assert_eq!(pc.notes(), ["Listening", "end of 1 after 600", "Working"], "the words from before go first");
    }

    #[test]
    fn nobody_is_told_later_what_was_not_worth_an_interruption() {
        // A game is on, the PC is locked, there is no connection: it is on the screen, and that is enough.
        let mut pc = Pc::new();
        pc.talk.body().disturbs = true;
        pc.on(Event::Announce("ann-1".to_owned()));
        assert_eq!(pc.notes(), ["may greet?"]);
        pc.talk.body().disturbs = false;
        pc.on(Event::Locked(true));
        pc.on(Event::Announce("ann-2".to_owned()));
        pc.on(Event::Locked(false));
        pc.on(Event::Offline);
        pc.on(Event::Announce("ann-3".to_owned()));
        pc.online(true);
        assert_eq!(pc.notes(), Vec::<String>::new());
        // A long story is on. After it, the news is old.
        pc.until_the_assistant_speaks();
        pc.on(Event::Announce("ann-4".to_owned()));
        for _ in 0..5 {
            pc.pass(10_000);
            pc.sound(1, false);
        }
        pc.state("listening", 1);
        pc.notes();
        pc.on(Event::Spoken);
        assert!(!pc.notes().iter().any(|note| note.starts_with("start")));
    }

    #[test]
    fn whoever_presses_the_key_during_the_greeting_wants_to_talk() {
        let mut pc = Pc::new();
        pc.on(Event::Started);
        pc.sound(0, false);
        pc.on(Event::Audible { ready: false });
        pc.notes();
        pc.tap();
        assert_eq!(
            pc.notes(),
            [
                "bar",
                "hush",
                "interrupt 0 at 0",
                "leave",
                "start Hotkey",
                "listen",
                "Idle",
                "Listening",
                "chime Listening"
            ]
        );
        // And if the key comes first, there is no greeting any more.
        let mut pc = Pc::new();
        pc.on(Event::Offline);
        pc.on(Event::Started);
        pc.on(Event::KeyDown);
        pc.on(Event::KeyUp);
        pc.online(true);
        assert_eq!(pc.notes(), ["bar", "tell I'm offline. I'll be back when the connection returns."]);
    }

    #[test]
    fn when_the_time_is_used_up_the_assistant_says_so_and_the_microphone_closes() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        // The last sentence belongs to the same reply, and comes while the user still hears the answer.
        pc.server(r#""type":"notice","kind":"minutes_used_up","text":"Used up."}"#);
        pc.caption(1, "assistant", "It is four. That was the last minute.");
        pc.sound(1, false);
        pc.state("idle", 1);
        assert_eq!(pc.notes(), ["tell Used up.", "Speaking", "speak 4800", "finish"]);
        assert_eq!(pc.shown().says, "It is four. That was the last minute.");
        pc.on(Event::Spoken);
        assert_eq!(pc.notes(), ["hush", "heard 1: 1000 None 0", "stop listening", "leave", "Idle"]);
        // A conversation that is refused ends at once.
        pc.tap();
        pc.notes();
        pc.server(r#""type":"notice","kind":"minutes_used_up","text":"Used up."}"#);
        pc.server(r#""type":"state","session_id":"$","state":"idle"}"#);
        assert_eq!(pc.notes(), ["tell Used up.", "stop listening", "leave", "Idle"]);
    }

    #[test]
    fn a_turn_without_words_goes_back_to_listening_and_one_without_any_reply_is_given_up() {
        let mut pc = Pc::new();
        pc.tap();
        pc.say();
        pc.notes();
        pc.state("listening", 1);
        assert_eq!(pc.notes(), ["hush", "Listening"]);
        pc.say();
        pc.notes();
        pc.pass(39_000);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.pass(2_000);
        assert_eq!(
            pc.notes(),
            ["hush", "interrupt 2 at 0", "stop listening", "leave", "tell I got no answer. Please try again.", "Idle"]
        );
    }

    #[test]
    fn a_pause_in_a_long_story_is_not_its_end() {
        let mut pc = Pc::new();
        pc.until_the_assistant_speaks();
        for _ in 0..600 {
            pc.sound(1, false);
        }
        pc.notes();
        pc.pass(60_000);
        pc.on(Event::Waiting);
        pc.pass(3_000);
        assert_eq!(pc.notes(), ["Working"]);
        pc.sound(1, false);
        pc.on(Event::Audible { ready: false });
        assert_eq!(pc.notes(), ["speak 4800", "Speaking"]);
        // But if nothing ever follows, the user does not wait for ever.
        pc.on(Event::Waiting);
        pc.pass(41_000);
        assert!(pc.notes().contains(&"tell I got no answer. Please try again.".to_owned()));
    }

    #[test]
    fn what_was_said_the_last_time_is_not_shown_again() {
        let reply = |pc: &mut Pc| {
            pc.until_the_assistant_speaks();
            pc.caption(1, "assistant", "It is four.");
            pc.on(Event::FollowUp(false));
            pc.state("listening", 1);
            pc.on(Event::Spoken);
            assert_eq!((pc.shown().says.as_str(), pc.shown().live), ("It is four.", false), "one can still read it");
        };
        // Not above the answer to something typed, not when the bar opens without a conversation, and not to anybody else.
        for write in [true, false] {
            let mut pc = Pc::new();
            reply(&mut pc);
            if write {
                pc.write("Hello")
            } else {
                pc.on(Event::StopEverything)
            }
            assert_eq!(pc.shown().says, "");
        }
        let mut pc = Pc::new();
        reply(&mut pc);
        pc.on(Event::Mute);
        pc.notes();
        pc.tap();
        assert_eq!(
            pc.notes(),
            ["Idle", "bar", "tell Your microphone is muted."],
            "the windows hear it before the bar opens"
        );
        assert_eq!(pc.shown().says, "");
    }

    #[test]
    fn whoever_never_stops_speaking_is_answered_after_a_while() {
        let mut pc = Pc::new();
        pc.tap();
        pc.hear(0.9, 54_000);
        pc.notes();
        pc.hear(0.9, 2_000);
        assert_eq!(pc.notes()[0], "end of 1 after 20");
    }

    #[test]
    fn a_microphone_that_does_not_work_ends_the_listening_and_not_the_reply() {
        let mut pc = Pc::new();
        pc.tap();
        pc.notes();
        pc.on(Event::Deaf(Deaf::Blocked));
        assert_eq!(pc.notes(), ["stop listening", "leave", "deaf Blocked", "Idle"]);
        pc.until_the_assistant_speaks();
        pc.on(Event::Deaf(Deaf::Missing));
        assert_eq!(pc.notes(), ["stop listening", "deaf Missing", "Speaking"]);
        assert_eq!(pc.shown().mode, Mode::Speaking);
    }

    /// Or it would open by itself days later, as soon as somebody plugs one in.
    #[test]
    fn a_microphone_that_was_only_tried_is_let_go_if_it_does_not_work() {
        let mut pc = Pc::new();
        pc.on(Event::Deaf(Deaf::Missing));
        assert_eq!(pc.notes(), ["stop listening", "deaf Missing"]);
    }

    #[test]
    fn a_microphone_that_gives_perfect_silence_is_switched_off() {
        let silence = |pc: &mut Pc, ms: u64| {
            for _ in 0..ms / PIECE_MS {
                pc.pass(PIECE_MS);
                let piece = Piece { sound: vec![0; 320], dead: true, ..Piece::default() };
                pc.on(Event::Heard { piece, at: pc.now });
            }
        };
        let mut pc = Pc::new();
        pc.on(Event::OrbClicked);
        silence(&mut pc, 8_100);
        assert_eq!(
            pc.notes()[4..],
            ["chime Listening", "Listening", "stop listening", "leave", "deaf SwitchedOff", "Idle"]
        );
        pc.on(Event::KeyDown);
        silence(&mut pc, 1_000);
        pc.notes();
        pc.on(Event::KeyUp);
        assert_eq!(pc.notes(), ["stop listening", "interrupt 1 at 0", "leave", "deaf SwitchedOff", "Idle"]);
        // Once there was a little noise, the silence was only the user's.
        pc.on(Event::OrbClicked);
        pc.hear(0.0, 20);
        silence(&mut pc, 8_100);
        assert_eq!(pc.notes().last_chunk::<2>().unwrap(), &["chime Done", "Idle"]);
    }

    #[test]
    fn a_click_on_the_orb_is_a_tap_and_the_user_is_told_when_the_microphone_really_listens() {
        let mut pc = Pc::new();
        pc.on(Event::OrbClicked);
        assert_eq!(pc.notes(), ["bar", "start Hotkey", "listen", "Idle"]);
        assert!(pc.shown().live);
        // A Bluetooth headset takes its time.
        pc.pass(3_000);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.hear(0.1, 20);
        assert_eq!(pc.notes(), ["chime Listening", "Listening"]);
        // From then on the user has the whole time.
        pc.hear(0.1, 7_900);
        assert_eq!(pc.notes(), Vec::<String>::new());
        pc.hear(0.1, 200);
        assert_eq!(pc.notes(), ["stop listening", "leave", "chime Done", "Idle"]);
    }
}
