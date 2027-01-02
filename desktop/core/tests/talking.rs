//! A whole conversation: the app with a made-up microphone and speaker, the real connection, the real server, and a stand-in
//! for the voice models. Time is real here, so the sentences are short.

mod common;

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
    },
    time::Duration,
};

use beckon_core::{
    api::Api,
    ears::Piece,
    echo,
    link::{Link, LinkCommand, LinkEvent, envelope},
    mouth::{Mouth, Ticks},
    session::Session,
    talk::{Body, Chime, Deaf, Event, Mode, Talk, View, run},
};
use beckon_protocol::{
    protocol::{AppToServer, ServerToApp, TextInputMessage},
    sound::SoundFrame,
};
use common::{Memory, TestServer, pc, sign_in, signed_in};
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, interval, sleep},
};

/// What the user can see and hear.
#[derive(Default)]
struct Seen {
    view: View,
    online: bool,
    greetings: Vec<String>,
    told: Vec<String>,
    answers: Vec<String>,
    /// How much sound has gone to the loudspeaker.
    spoken_ms: usize,
}

#[derive(Clone)]
struct Room {
    link: mpsc::Sender<LinkCommand>,
    events: mpsc::UnboundedSender<Event>,
    mouth: Arc<Mouth>,
    microphone: Arc<AtomicBool>,
    /// How probable a voice is in what the microphone hears now.
    voice: Arc<AtomicU32>,
    seen: Arc<Mutex<Seen>>,
    start: Instant,
}

/// The clock of the sound card.
fn position_of(time: &Duration) -> Ticks {
    u64::try_from(time.as_nanos() / 100).unwrap()
}

impl Body for Room {
    fn listen(&mut self) {
        self.microphone.store(true, SeqCst);
    }
    fn stop_listening(&mut self) {
        self.microphone.store(false, SeqCst);
    }
    fn speak(&mut self, sound: &[u8], ready: bool) {
        self.seen.lock().unwrap().spoken_ms += sound.len() / 48;
        self.mouth.add(sound, ready);
    }
    fn finish(&mut self) {
        self.mouth.finish();
    }
    fn pause(&mut self) {
        self.mouth.pause();
    }
    fn go_on(&mut self) {
        self.mouth.go_on();
    }
    fn hush(&mut self) -> u32 {
        self.mouth.hush(position_of(&self.start.elapsed()))
    }
    fn send(&mut self, message: AppToServer) {
        self.link.try_send(LinkCommand::Send(Box::new(message))).unwrap();
    }
    fn send_sound(&mut self, frame: SoundFrame) {
        self.link.try_send(LinkCommand::Sound(frame)).unwrap();
    }
    fn show(&mut self, view: &View) {
        self.seen.lock().unwrap().view = view.clone();
    }
    fn open_bar(&mut self) {}
    fn close_bar(&mut self) {}
    fn chime(&mut self, _chime: Chime) {}
    fn tell(&mut self, text: &str) {
        self.seen.lock().unwrap().told.push(text.to_owned());
    }
    fn may_greet(&mut self) -> bool {
        true
    }
    fn greet(&mut self, text: &str) {
        self.seen.lock().unwrap().greetings.push(text.to_owned());
    }
    fn deaf(&mut self, why: Deaf) {
        panic!("{why:?}");
    }
}

impl Room {
    /// Puts a PC together that is signed in, with everything running.
    async fn new(server: &TestServer, email: &str) -> Self {
        let api = Api::new(&server.url);
        let session = Session::open(api.clone(), Arc::new(Memory::default()));
        session.begin(signed_in(sign_in(server, &api, email, pc("TALKING-PC")).await)).await.unwrap();
        let (link, tell, mut heard) = Link::new(session, "0.1.0");
        let (events, incoming) = mpsc::unbounded_channel();
        let start = Instant::now();
        let room = Self {
            link: tell,
            events,
            mouth: Arc::new(Mouth::new(24_000)),
            microphone: Arc::default(),
            voice: Arc::default(),
            seen: Arc::default(),
            start,
        };
        tokio::spawn(run(Talk::new(room.clone(), true, false), incoming, start));
        tokio::spawn(link.run());

        let from_server = room.clone();
        tokio::spawn(async move {
            while let Some(event) = heard.recv().await {
                let event = match event {
                    LinkEvent::Online(welcome) => {
                        let can_talk = welcome.features.get("voice") == Some(&true);
                        Event::Online {
                            listening: welcome.listening,
                            can_talk,
                            adds_up_breaks: welcome.features.get("breaks") == Some(&true),
                        }
                    }
                    LinkEvent::Offline => Event::Offline,
                    LinkEvent::Sound(frame) => Event::Sound(frame),
                    LinkEvent::Message(message) => match *message {
                        ServerToApp::AnswerPanel(answer) => {
                            from_server.seen.lock().unwrap().answers.push(answer.text);
                            continue;
                        }
                        other => Event::Server(Box::new(other)),
                    },
                    LinkEvent::SignedOut => panic!("signed out"),
                };
                let online = matches!(event, Event::Online { .. });
                let _ = from_server.events.send(event);
                from_server.seen.lock().unwrap().online |= online;
            }
        });
        // A sound card that takes 50 ms in advance, and that counts what it has played.
        let speaker = room.clone();
        tokio::spawn(async move {
            let mut clock = interval(Duration::from_millis(10));
            let (mut begun, mut given) = (start, 0);
            loop {
                clock.tick().await;
                let position = given.min(begun.elapsed().as_micros() * 24 / 1_000);
                let at = position_of(&start.elapsed());
                let mut news = Vec::new();
                if speaker.mouth.wants_silence() {
                    news = speaker.mouth.cut(u64::try_from(position).unwrap(), at);
                    (begun, given) = (Instant::now(), 0);
                } else {
                    news.extend(speaker.mouth.played(u64::try_from(position).unwrap(), at));
                    let mut more = vec![0; usize::try_from((position + 1_200).saturating_sub(given)).unwrap()];
                    speaker.mouth.fill(&mut more);
                    given += more.len() as u128;
                }
                news.into_iter().for_each(|one| speaker.on(one.into()));
            }
        });
        let microphone = room.clone();
        tokio::spawn(async move {
            let mut clock = interval(Duration::from_millis(20));
            loop {
                clock.tick().await;
                if microphone.microphone.load(SeqCst) {
                    let voice = f32::from_bits(microphone.voice.load(SeqCst));
                    let over = microphone.mouth.speaks();
                    let piece = Piece {
                        sound: vec![0; 320],
                        voice,
                        new: true,
                        over,
                        room: echo::Room::Echoes,
                        ..Piece::default()
                    };
                    let _ = microphone.events.send(Event::Heard { piece, at: start.elapsed() });
                }
            }
        });
        room.until("connection", |seen| seen.online).await;
        room
    }

    fn on(&self, event: Event) {
        self.events.send(event).unwrap();
    }

    async fn speak(&self, ms: u64) {
        self.voice.store(0.95_f32.to_bits(), SeqCst);
        sleep(Duration::from_millis(ms)).await;
        self.voice.store(0, SeqCst);
    }

    async fn until(&self, what: &str, fits: impl Fn(&Seen) -> bool) {
        for _ in 0..600 {
            if fits(&self.seen.lock().unwrap()) {
                return;
            }
            sleep(Duration::from_millis(10)).await;
        }
        let seen = self.seen.lock().unwrap();
        panic!("no {what}: {:?} {:?} {:?} {:?}", seen.view, seen.greetings, seen.told, seen.answers);
    }
}

/// What is written down comes a moment after what is said, and on a busy machine later. So this waits until it `fits`.
async fn rows(server: &TestServer, sql: &str, fits: impl Fn(&[Value]) -> bool) -> Vec<Value> {
    let mut all = Vec::new();
    for _ in 0..100 {
        all = server.control("/sql", json!({ "text": sql })).await.as_array().unwrap().clone();
        if fits(&all) {
            break;
        }
        sleep(Duration::from_millis(50)).await;
    }
    all
}

fn has(row: Option<&Value>, key: &str) -> bool {
    row.is_some_and(|row| row[key].is_number())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_conversation_with_the_real_server() {
    let server = TestServer::start(true);
    let room = Room::new(&server, "talks@example.com").await;

    // The greeting, without anybody asking for it.
    room.on(Event::Started);
    room.until("greeting", |seen| seen.greetings.last().is_some_and(|text| text == "Good evening, sir.")).await;
    room.until("end of the greeting", |seen| !seen.view.live).await;
    assert!(!room.microphone.load(SeqCst), "it stays closed after a greeting");

    // A question and its answer.
    room.on(Event::KeyDown);
    sleep(Duration::from_millis(60)).await;
    room.on(Event::KeyUp);
    sleep(Duration::from_millis(100)).await;
    room.speak(600).await;
    room.until("answer", |seen| seen.view.says == "One moment, sir. This is the answer.").await;
    room.until("sound", |seen| seen.view.mode == Mode::Speaking).await;
    room.until("end of the answer", |seen| seen.view.mode == Mode::Listening).await;
    let heard = room.seen.lock().unwrap().view.hears.clone();
    let spoken: u32 = heard.split(' ').nth(3).unwrap().parse().unwrap();
    assert!((1_300..=1_750).contains(&spoken), "0.34 s before it, 0.6 s, and 0.6 s of silence: {heard}");
    let was_heard = |turns: &[Value]| has(turns.first(), "heard_answer_ms");
    let turns = rows(&server, "SELECT * FROM turns WHERE how = 'voice' ORDER BY at", was_heard).await;
    let number = |turn: &Value, key: &str| turn[key].as_i64().unwrap_or_else(|| panic!("no {key} in {turn}"));
    let (first, answer) = (number(&turns[0], "heard_first_ms"), number(&turns[0], "heard_answer_ms"));
    assert!((600..1_200).contains(&first) && answer > first + 250, "{first} {answer}");
    assert!((first - number(&turns[0], "first_sound_ms")).abs() < 200, "the PC and the server agree: {}", turns[0]);

    // The next question needs no key, and the user talks over the answer.
    room.speak(500).await;
    room.until("second answer", |seen| seen.view.mode == Mode::Speaking).await;
    // A part of the answer has been heard by then, and not only the first words.
    sleep(Duration::from_millis(250)).await;
    room.speak(500).await;
    room.until("silence", |seen| seen.view.says.is_empty()).await;
    room.until("third answer", |seen| seen.view.says == "One moment, sir. This is the answer.").await;
    room.until("end of the third answer", |seen| seen.view.mode == Mode::Listening).await;
    let voice = server.control("/voice", json!({})).await;
    assert_eq!(voice["problems"], json!([]));
    let cancelled = voice["cancelled"].as_array().unwrap();
    assert_eq!(cancelled.len(), 1);
    // The assistant speaks for about 220 ms more, until it is certain that somebody talks over it.
    assert!((400..720).contains(&cancelled[0].as_u64().unwrap()), "{cancelled:?}");
    let replies = "SELECT text FROM messages WHERE role = 'assistant' AND how = 'voice' ORDER BY id";
    let said = rows(&server, replies, |said| said.len() >= 3).await;
    assert_eq!(said.len(), 3);
    assert!(said[1]["text"].as_str().unwrap().ends_with('—'), "only what was heard: {}", said[1]);

    // And something typed, which closes the microphone.
    room.on(Event::Typing);
    room.until("closed microphone", |seen| !seen.view.live).await;
    room.on(typed("Hello"));
    room.until("written answer", |seen| seen.answers == ["You wrote: Hello"]).await;
    assert_eq!(room.seen.lock().unwrap().told, Vec::<String>::new());
}

fn typed(text: &str) -> Event {
    let (id, v, ts) = envelope();
    Event::Sent(Box::new(TextInputMessage { id, v, ts, session_id: None, text: text.to_owned() }))
}

/// "What was his name?" is about the story that was just being told.
#[tokio::test(flavor = "multi_thread")]
async fn whoever_types_during_a_reply_is_still_understood() {
    let server = TestServer::start(true);
    let room = Room::new(&server, "types-over@example.com").await;
    room.on(Event::KeyDown);
    sleep(Duration::from_millis(60)).await;
    room.on(Event::KeyUp);
    sleep(Duration::from_millis(100)).await;
    room.speak(600).await;
    room.until("answer", |seen| seen.view.mode == Mode::Speaking && seen.view.says.ends_with("answer.")).await;
    sleep(Duration::from_millis(400)).await;
    room.on(typed("What was his name?"));
    room.until("written answer", |seen| seen.answers == ["You wrote: What was his name?"]).await;
    let said = rows(&server, "SELECT how, text FROM messages ORDER BY id", |said| said.len() >= 4).await;
    let how: Vec<_> = said.iter().map(|row| row["how"].as_str().unwrap()).collect();
    assert_eq!(how, ["voice", "voice", "typed", "typed"]);
    let reply = said[1]["text"].as_str().unwrap();
    assert!(reply.starts_with("One moment, sir. This") && reply.ends_with('—'), "only what was heard: {reply}");
    let was_heard = |turns: &[Value]| has(turns.first(), "heard_first_ms");
    let turns = rows(&server, "SELECT heard_first_ms FROM turns WHERE how = 'voice'", was_heard).await;
    assert!(turns[0]["heard_first_ms"].is_number(), "{}", turns[0]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_minute_of_the_day_is_heard_to_its_end() {
    let server = TestServer::start(true);
    let room = Room::new(&server, "last-minute@example.com").await;
    let almost_all = "INSERT INTO usage_daily (user_id, day, voice_ms) SELECT id, (now() AT TIME ZONE time_zone)::date, 599000 FROM users";
    server.control("/sql", json!({ "text": almost_all })).await;
    room.on(Event::KeyDown);
    sleep(Duration::from_millis(60)).await;
    room.on(Event::KeyUp);
    sleep(Duration::from_millis(100)).await;
    room.speak(600).await;
    // The answer, and behind it that this was all for today. Both are heard, and then the microphone closes.
    room.until("last words", |seen| seen.view.says == "One moment, sir. This is the answer. Good evening, sir.").await;
    room.until("end", |seen| !seen.view.live).await;
    assert!(!room.microphone.load(SeqCst));
    let seen = room.seen.lock().unwrap();
    assert_eq!(seen.told.len(), 1, "{:?}", seen.told);
    assert!(seen.told[0].contains("used up"));
    let letters = "One moment, sir.This is the answer.Good evening, sir.".len();
    assert_eq!(seen.spoken_ms, letters * 20, "nothing of it was thrown away");
}
