//! The connection to the server (spec 12.4). It comes back by itself, and picks up where it broke off.

use std::{collections::VecDeque, time::Duration};

use beckon_protocol::{
    actions::CATALOGUE_VERSION,
    protocol::{
        AppToServer, Codec, HelloMessage, PROTOCOL_VERSION, PingMessage, Platform, ServerToApp, WelcomeMessage,
    },
    sound::SoundFrame,
};
use futures_util::{SinkExt, StreamExt};
use tokio::{
    net::TcpStream,
    sync::mpsc,
    time::{Instant, MissedTickBehavior, interval, timeout},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async_with_config,
    tungstenite::{self, Message, client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig},
};

use crate::{api::USER_AGENT, secret::new_id, session::Session};

const HEARTBEAT: Duration = Duration::from_secs(20);
/// Without any sign of the server for this long, the connection is dead, even if Windows has not noticed.
const SILENCE: Duration = Duration::from_secs(50);
const LONGEST_WAIT: Duration = Duration::from_secs(30);
const LONGEST_MESSAGE: usize = 1024 * 1024;
/// What can wait for a slow connection: 20 seconds of speech.
const MOST_WAITING: usize = 1_024;
/// So many messages are kept until the connection is back. All of them go out at once then, and the server closes a connection that sends a
/// hundred within ten seconds.
const MOST_KEPT: usize = 60;

/// What the rest of the app hears from the connection.
#[derive(Debug, Clone, PartialEq)]
pub enum LinkEvent {
    Online(Box<WelcomeMessage>),
    Offline,
    /// This PC is signed out, and the user has to sign in again. The connection has ended for good.
    SignedOut,
    Message(Box<ServerToApp>),
    /// A piece of what the assistant says.
    Sound(SoundFrame),
}

/// What the rest of the app tells the connection.
#[derive(Debug)]
pub enum LinkCommand {
    Send(Box<AppToServer>),
    /// A piece of what the user says.
    Sound(SoundFrame),
    /// The PC has woken up, or the network has changed: do not wait any longer.
    TryNow,
}

/// The envelope that every message needs.
pub fn envelope() -> (String, i64, String) {
    (new_id(), PROTOCOL_VERSION, now())
}

/// The time in UTC, as the messages want it. Worked out here, because nothing else in the app needs a calendar.
pub(crate) fn now() -> String {
    written(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default())
}

/// Whether the clock of this PC agrees with the server's, apart from a few minutes. All messages write a time in the same way, so its letters
/// can be compared.
pub fn clock_is_right(server_says: &str) -> bool {
    agrees(server_says, std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default())
}

fn agrees(server_says: &str, now: Duration) -> bool {
    const APART: Duration = Duration::from_secs(300);
    written(now.saturating_sub(APART)).as_str() <= server_says && server_says <= written(now + APART).as_str()
}

/// The same for a moment that is still to come.
pub(crate) fn in_a_while(wait: Duration) -> String {
    written(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default() + wait)
}

pub(crate) fn written(since: Duration) -> String {
    let (days, seconds) = (since.as_secs() / 86_400, since.as_secs() % 86_400);
    // From days to a date, after Howard Hinnant's "chrono-compatible low-level date algorithms".
    let z = days + 719_468;
    let (era, day_of_era) = (z / 146_097, z % 146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let (day, month) =
        (day_of_year - (153 * shifted + 2) / 5 + 1, if shifted < 10 { shifted + 3 } else { shifted - 9 });
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    let (hour, minute, second) = (seconds / 3_600, seconds / 60 % 60, seconds % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", since.subsec_millis())
}

/// Whether the server still has to hear this when the connection is back: what was done on the PC, which reminders it has shown, and that the
/// user has stopped a task, which would go on otherwise. Everything else belongs to a conversation, and that is over by then.
fn stays_true(message: &AppToServer) -> bool {
    matches!(
        message,
        AppToServer::ActionResult(_)
            | AppToServer::ActivityReport(_)
            | AppToServer::ApprovalResolved(_)
            | AppToServer::ReminderShown(_)
            | AppToServer::ReminderAnswer(_)
            | AppToServer::TaskControl(_)
    )
}

/// The task that the user has pressed a button for.
fn task_of(message: &AppToServer) -> Option<&str> {
    if let AppToServer::TaskControl(control) = message { Some(&control.task_id) } else { None }
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

enum Ended {
    /// It worked for a while, so the next try can come soon.
    AfterWelcome,
    BeforeWelcome,
    SignedOut,
    /// Nobody needs the connection any more.
    Dropped,
}

pub struct Link {
    session: Session,
    app_version: String,
    events: mpsc::UnboundedSender<LinkEvent>,
    commands: mpsc::Receiver<LinkCommand>,
    last_message_id: Option<String>,
    kept: Kept,
}

/// What the server has to hear for sure. A connection can be dead for most of a minute before anybody notices it, and everything that is
/// sent meanwhile is lost. The server works on one message after the other. So as soon as it answers a ping, it also has what was sent
/// before that ping. Everything else is sent once more with the next connection, and the server knows what it has already.
#[derive(Default)]
struct Kept {
    messages: VecDeque<(u64, Box<AppToServer>)>,
    /// How many there have been. Each has its number.
    count: u64,
    /// The pings of this connection, and how many messages were sent before each.
    pings: VecDeque<(String, u64)>,
}

impl Kept {
    fn add(&mut self, message: Box<AppToServer>) {
        self.count += 1;
        // Whoever has pressed Pause and then Stop means Stop.
        if let Some(task) = task_of(&message) {
            self.messages.retain(|(_, one)| task_of(one) != Some(task));
        }
        self.messages.push_back((self.count, message));
        if self.messages.len() > MOST_KEPT {
            self.messages.pop_front();
        }
    }

    fn asked(&mut self, ping: String) {
        self.pings.push_back((ping, self.count));
        if self.pings.len() > 10 {
            self.pings.pop_front();
        }
    }

    fn answered(&mut self, ping: &str) {
        let Some(at) = self.pings.iter().position(|(id, _)| id == ping) else { return };
        let there = self.pings[at].1;
        self.pings.drain(..=at);
        self.messages.retain(|(number, _)| *number > there);
    }
}

impl Link {
    pub fn new(
        session: Session,
        app_version: &str,
    ) -> (Self, mpsc::Sender<LinkCommand>, mpsc::UnboundedReceiver<LinkEvent>) {
        let (events, heard) = mpsc::unbounded_channel();
        let (tell, commands) = mpsc::channel(MOST_WAITING);
        let link = Self {
            session,
            app_version: app_version.to_owned(),
            events,
            commands,
            last_message_id: None,
            kept: Kept::default(),
        };
        (link, tell, heard)
    }

    fn keep(&mut self, message: Box<AppToServer>) {
        if stays_true(&message) {
            self.kept.add(message);
        }
    }

    /// Runs until this PC is signed out or nobody listens any more.
    pub async fn run(mut self) {
        let mut tries = 0;
        loop {
            match self.once().await {
                Ended::SignedOut => {
                    let _ = self.events.send(LinkEvent::SignedOut);
                    return;
                }
                Ended::Dropped => return,
                Ended::AfterWelcome => tries = 0,
                Ended::BeforeWelcome => tries += 1,
            }
            if self.events.send(LinkEvent::Offline).is_err() || !self.pause(wait_before(tries)).await {
                return;
            }
        }
    }

    /// Waits before the next try. Most messages that come meanwhile are dropped, because the windows know that the app is
    /// offline and say so.
    async fn pause(&mut self, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        loop {
            tokio::select! {
                () = tokio::time::sleep_until(until) => return true,
                command = self.commands.recv() => match command {
                    Some(LinkCommand::TryNow) => return true,
                    Some(LinkCommand::Send(message)) => self.keep(message),
                    Some(LinkCommand::Sound(_)) => {}
                    None => return false,
                },
            }
        }
    }

    async fn connect(&self) -> Result<Socket, Ended> {
        // A token that the server does not know any more is tried once again with a new one.
        for _ in 0..2 {
            let access = self
                .session
                .access()
                .await
                .map_err(|error| if error.is_signed_out() { Ended::SignedOut } else { Ended::BeforeWelcome })?;
            let address = format!("{}/v1/connect", self.session.server().replacen("http", "ws", 1));
            let mut request = address.into_client_request().map_err(|_| Ended::BeforeWelcome)?;
            let bearer = HeaderValue::from_str(&format!("Bearer {access}")).map_err(|_| Ended::BeforeWelcome)?;
            request.headers_mut().insert("authorization", bearer);
            // Cloudflare stands in front of the server, and may turn away a caller that does not say what it is.
            request.headers_mut().insert("user-agent", HeaderValue::from_static(USER_AGENT));
            let config = WebSocketConfig::default()
                .max_message_size(Some(LONGEST_MESSAGE))
                .max_frame_size(Some(LONGEST_MESSAGE));
            match timeout(Duration::from_secs(15), connect_async_with_config(request, Some(config), true)).await {
                Ok(Ok((socket, _))) => return Ok(socket),
                Ok(Err(tungstenite::Error::Http(answer))) if answer.status() == 401 => {
                    self.session.distrust(&access).await
                }
                _ => return Err(Ended::BeforeWelcome),
            }
        }
        Err(Ended::BeforeWelcome)
    }

    async fn once(&mut self) -> Ended {
        let Some(account) = self.session.account().await else { return Ended::SignedOut };
        let mut socket = match self.connect().await {
            Ok(socket) => socket,
            Err(ended) => return ended,
        };
        let (id, v, ts) = envelope();
        let hello = AppToServer::Hello(HelloMessage {
            id,
            v,
            ts,
            device_id: account.device_id,
            app_version: self.app_version.clone(),
            platform: Platform::Windows,
            codecs: vec![Codec::Pcm16],
            catalogue_version: CATALOGUE_VERSION,
            last_message_id: self.last_message_id.clone(),
        });
        if send(&mut socket, &hello).await.is_err() {
            return Ended::BeforeWelcome;
        }

        let mut welcomed = false;
        let mut heard = Instant::now();
        let mut heartbeat = interval(HEARTBEAT);
        heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let ended = loop {
            let ended = if welcomed { Ended::AfterWelcome } else { Ended::BeforeWelcome };
            tokio::select! {
                incoming = socket.next() => match incoming {
                    Some(Ok(Message::Text(text))) => {
                        heard = Instant::now();
                        // A message that this version cannot read is skipped, and never shown or logged (5.5).
                        let Ok(message) = serde_json::from_str::<ServerToApp>(text.as_str()) else { continue };
                        if let Some(id) = message.id() {
                            self.last_message_id = Some(id.to_owned());
                        }
                        let event = match message {
                            ServerToApp::Welcome(welcome) => {
                                welcomed = true;
                                self.kept.pings.clear();
                                for (_, message) in &self.kept.messages {
                                    if send(&mut socket, message).await.is_err() {
                                        break;
                                    }
                                }
                                LinkEvent::Online(Box::new(welcome))
                            }
                            ServerToApp::Pong(pong) => {
                                self.kept.answered(&pong.about);
                                continue;
                            }
                            ServerToApp::Unknown => continue,
                            other => LinkEvent::Message(Box::new(other)),
                        };
                        if self.events.send(event).is_err() { break Ended::Dropped; }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        // 4401: this PC was signed out somewhere else. The next request for a token will confirm it.
                        if frame.is_some_and(|f| u16::from(f.code) == 4401) && let Ok(access) = self.session.access().await {
                            self.session.distrust(&access).await;
                        }
                        break ended;
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        heard = Instant::now();
                        // A kind of sound that this version does not know is skipped, like a message.
                        let Some(frame) = SoundFrame::read(&bytes) else { continue };
                        if self.events.send(LinkEvent::Sound(frame)).is_err() { break Ended::Dropped; }
                    }
                    Some(Ok(_)) => heard = Instant::now(),
                    Some(Err(_)) | None => break ended,
                },
                command = self.commands.recv() => match command {
                    // Before the welcome, the server takes nothing.
                    Some(LinkCommand::Send(message)) if !welcomed => self.keep(message),
                    Some(LinkCommand::Send(message)) => {
                        let sent = send(&mut socket, &message).await;
                        self.keep(message);
                        if sent.is_err() { break ended }
                    }
                    Some(LinkCommand::Sound(frame)) => {
                        let Some(bytes) = frame.pack() else { continue };
                        if hand_over(&mut socket, Message::binary(bytes)).await.is_err() { break ended }
                    }
                    // The connection may look alive although the network under it has changed, so it is made anew.
                    Some(LinkCommand::TryNow) => break ended,
                    None => break Ended::Dropped,
                },
                _ = heartbeat.tick() => {
                    if heard.elapsed() > SILENCE { break ended; }
                    if welcomed {
                        let (id, v, ts) = envelope();
                        self.kept.asked(id.clone());
                        if send(&mut socket, &AppToServer::Ping(PingMessage { id, v, ts })).await.is_err() { break ended }
                    }
                },
            }
        };
        let _ = timeout(Duration::from_secs(1), socket.close(None)).await;
        ended
    }
}

async fn send(socket: &mut Socket, message: &AppToServer) -> Result<(), ()> {
    hand_over(socket, Message::text(serde_json::to_string(message).map_err(|_| ())?)).await
}

async fn hand_over(socket: &mut Socket, message: Message) -> Result<(), ()> {
    match timeout(Duration::from_secs(10), socket.send(message)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

/// 0.5, 1, 2, 4 and so on up to 30 seconds, and a little of chance, so that not all PCs come back at the same moment.
fn wait_before(tries: u32) -> Duration {
    let wait = Duration::from_millis(500 << tries.min(6)).min(LONGEST_WAIT);
    let mut chance = [0];
    let _ = getrandom::fill(&mut chance);
    wait.mul_f64(0.75 + f64::from(chance[0]) / 510.0)
}

#[cfg(test)]
mod tests {
    use beckon_protocol::protocol::{ReminderShownMessage, TaskControlCommand as Command, TaskControlMessage};

    use super::*;

    #[test]
    fn a_clock_that_was_set_by_hand_is_noticed() {
        let now = Duration::from_secs(1_798_460_000);
        for (apart, is_right) in [(0, true), (240, true), (301, false), (19_800, false), (48_600, false)] {
            let by = Duration::from_secs(apart);
            assert_eq!(
                (agrees(&written(now + by), now), agrees(&written(now - by), now)),
                (is_right, is_right),
                "{apart}"
            );
        }
        assert!(!agrees("", now) && clock_is_right(&super::now()));
    }

    #[test]
    fn what_was_done_is_kept_until_the_server_has_it() {
        let report = || {
            let (id, v, ts) = envelope();
            let message = ReminderShownMessage { id: id.clone(), v, ts, reminder_id: "r".to_owned(), due_at: now() };
            (id, Box::new(AppToServer::ReminderShown(message)))
        };
        let mut kept = Kept::default();
        let left =
            |kept: &Kept| kept.messages.iter().filter_map(|(_, one)| one.id().map(str::to_owned)).collect::<Vec<_>>();
        let ((one, first), (two, second), (three, third)) = (report(), report(), report());
        kept.add(first);
        kept.asked("a".to_owned());
        kept.add(second);
        kept.asked("b".to_owned());
        kept.add(third);
        kept.answered("unknown");
        assert_eq!(left(&kept).len(), 3);
        // An answer to the second ping also means everything before the first one.
        kept.answered("b");
        assert_eq!(left(&kept), [three]);
        kept.answered("a");
        assert_eq!((kept.messages.len(), kept.pings.len()), (1, 0));
        assert_ne!(one, two);
        (0..200).for_each(|_| kept.add(report().1));
        assert_eq!(kept.messages.len(), MOST_KEPT);
    }

    /// A connection can be dead for most of a minute before anybody notices. Without this, the task would go on all the same.
    #[test]
    fn a_stop_for_a_task_is_kept_and_only_the_last_word_counts() {
        let press = |task: &str, command| {
            let (id, v, ts) = envelope();
            Box::new(AppToServer::TaskControl(TaskControlMessage { id, v, ts, task_id: task.to_owned(), command }))
        };
        let mut kept = Kept::default();
        for (task, command) in
            [("a", Command::Pause), ("b", Command::Pause), ("a", Command::Resume), ("a", Command::Stop)]
        {
            let message = press(task, command);
            assert!(stays_true(&message));
            kept.add(message);
        }
        let left = kept.messages.iter().map(|(_, message)| match &**message {
            AppToServer::TaskControl(control) => (control.task_id.as_str(), control.command),
            other => panic!("{other:?}"),
        });
        assert_eq!(left.collect::<Vec<_>>(), [("b", Command::Pause), ("a", Command::Stop)]);
        kept.asked("p".to_owned());
        kept.answered("p");
        assert!(kept.messages.is_empty(), "the server has them");
    }

    #[test]
    fn the_waits_grow_up_to_half_a_minute() {
        for (tries, seconds) in [(0, 0.5), (1, 1.0), (2, 2.0), (5, 16.0), (6, 30.0), (40, 30.0)] {
            let wait = wait_before(tries).as_secs_f64();
            assert!((seconds * 0.74..=seconds * 1.26).contains(&wait), "{tries}: {wait}");
        }
    }

    #[test]
    fn the_time_is_written_as_the_messages_want_it() {
        for (seconds, millis, expected) in [
            (0, 0, "1970-01-01T00:00:00.000Z"),
            (951_782_399, 999, "2000-02-28T23:59:59.999Z"),
            (951_782_400, 5, "2000-02-29T00:00:00.005Z"),
            (1_798_277_400, 120, "2026-12-26T09:30:00.120Z"),
            (4_107_542_400, 0, "2100-03-01T00:00:00.000Z"),
        ] {
            assert_eq!(written(Duration::from_millis(seconds * 1000 + millis)), expected);
        }
        assert_eq!(now().len(), 24);
    }
}
