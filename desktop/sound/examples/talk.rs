//! Talks with the server through the real microphone and loudspeaker of this PC, but without any window. For trying the sound
//! where the app itself cannot be used, for example in a test.
//!
//!   talk http://127.0.0.1:8080 sign-in.json
//!
//! The file holds what the app keeps to stay signed in. Orders come on the standard input, one in a line: down, up, tap, mute,
//! stop, escape, typing, greet, quit. What happens goes to the standard output as JSON, with the milliseconds since the start.

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    windows::main();
}

#[cfg(windows)]
mod windows {
    use std::{
        fs,
        io::{BufRead, stdin},
        sync::Arc,
        thread,
        time::Duration,
    };

    use beckon_core::{
        api::Api,
        link::{Link, LinkCommand, LinkEvent},
        session::{Session, Vault},
        talk::{Body, Chime, Deaf, Event, Talk, View, run},
    };
    use beckon_protocol::{
        protocol::{AppToServer, ServerToApp},
        sound::SoundFrame,
    };
    use beckon_sound::{Chosen, Sound};
    use serde_json::{Value, json};
    use tokio::{
        sync::mpsc,
        time::{Instant, sleep},
    };

    struct File(String);

    impl Vault for File {
        fn load(&self) -> Option<String> {
            fs::read_to_string(&self.0).ok()
        }
        fn save(&self, secret: &str) -> Result<(), String> {
            fs::write(&self.0, secret).map_err(|error| error.to_string())
        }
        fn clear(&self) {}
    }

    #[derive(Clone)]
    struct Console {
        start: Instant,
        sound: Sound,
        link: mpsc::Sender<LinkCommand>,
    }

    fn say(start: Instant, what: &str, more: Value) {
        println!("{}", json!({ "ms": start.elapsed().as_millis() as u64, "what": what, "more": more }));
    }

    impl Body for Console {
        fn listen(&mut self) {
            say(self.start, "listen", Value::Null);
            self.sound.listen();
        }
        fn stop_listening(&mut self) {
            say(self.start, "stop listening", Value::Null);
            self.sound.stop_listening();
        }
        fn speak(&mut self, sound: &[u8], ready: bool) {
            self.sound.speak(sound, ready);
        }
        fn finish(&mut self) {
            self.sound.finish();
        }
        fn lower(&mut self) {
            say(self.start, "lower", Value::Null);
            self.sound.lower();
        }
        fn pause(&mut self) {
            say(self.start, "pause", Value::Null);
            self.sound.pause();
        }
        fn go_on(&mut self) {
            say(self.start, "go on", Value::Null);
            self.sound.go_on();
        }
        fn hush(&mut self) -> u32 {
            let heard = self.sound.hush();
            say(self.start, "hush", json!(heard));
            heard
        }
        fn send(&mut self, message: AppToServer) {
            say(self.start, "send", serde_json::to_value(&message).unwrap_or_default());
            let _ = self.link.try_send(LinkCommand::Send(Box::new(message)));
        }
        fn send_sound(&mut self, frame: SoundFrame) {
            let _ = self.link.try_send(LinkCommand::Sound(frame));
        }
        fn show(&mut self, view: &View) {
            say(self.start, "show", json!(view));
        }
        fn open_bar(&mut self) {}
        fn close_bar(&mut self) {}
        fn chime(&mut self, chime: Chime) {
            say(self.start, "chime", json!(format!("{chime:?}")));
            self.sound.chime(chime);
        }
        fn tell(&mut self, text: &str) {
            say(self.start, "tell", json!(text));
        }
        fn may_greet(&mut self) -> bool {
            true
        }
        fn greet(&mut self, text: &str) {
            say(self.start, "greet", json!(text));
        }
        fn deaf(&mut self, why: Deaf) {
            say(self.start, "deaf", json!(format!("{why:?}")));
        }
    }

    #[tokio::main]
    pub async fn main() {
        let mut given = std::env::args().skip(1);
        let (server, file) = (given.next().expect("the server"), given.next().expect("the file"));
        let start = Instant::now();
        let session = Session::open(Api::new(&server), Arc::new(File(file)));
        let (link, tell, mut heard) = Link::new(session, env!("CARGO_PKG_VERSION"));
        let (events, incoming) = mpsc::unbounded_channel();
        let note = move |event: &'static str, what: &str| say(start, event, json!(what));
        let sound = Sound::new(Chosen::default(), start, events.clone(), |_, _| (), note);
        tokio::spawn(run(Talk::new(Console { start, sound, link: tell.clone() }, true, false), incoming, start));
        tokio::spawn(link.run());

        let from_server = events.clone();
        tokio::spawn(async move {
            while let Some(event) = heard.recv().await {
                let event = match event {
                    LinkEvent::Online(welcome) => {
                        say(start, "online", json!(welcome.features));
                        let can_talk = welcome.listening.is_some() && welcome.features.get("voice") == Some(&true);
                        Event::Online {
                            listening: welcome.listening,
                            can_talk,
                            adds_up_breaks: welcome.features.get("breaks") == Some(&true),
                        }
                    }
                    LinkEvent::Offline => {
                        say(start, "offline", Value::Null);
                        Event::Offline
                    }
                    LinkEvent::Sound(frame) => Event::Sound(frame),
                    LinkEvent::Message(message) => {
                        if let ServerToApp::AnswerPanel(answer) = *message {
                            say(start, "answer", json!(answer.text));
                            continue;
                        }
                        Event::Server(message)
                    }
                    LinkEvent::SignedOut => {
                        say(start, "signed out", Value::Null);
                        return;
                    }
                };
                let _ = from_server.send(event);
            }
        });

        let (orders, mut ordered) = mpsc::unbounded_channel();
        thread::spawn(move || {
            for line in stdin().lock().lines().map_while(Result::ok) {
                let _ = orders.send(line.trim().to_owned());
            }
        });
        while let Some(order) = ordered.recv().await {
            let now = match order.as_str() {
                "down" => vec![Event::KeyDown],
                "up" => vec![Event::KeyUp],
                "tap" => vec![Event::OrbClicked],
                "mute" => vec![Event::Mute],
                "stop" => vec![Event::StopEverything],
                "escape" => vec![Event::Escape],
                "typing" => vec![Event::Typing],
                "greet" => vec![Event::Started],
                "quit" => break,
                _ => vec![],
            };
            now.into_iter().for_each(|event| drop(events.send(event)));
        }
        let _ = events.send(Event::StopEverything);
        sleep(Duration::from_millis(300)).await;
    }
}
