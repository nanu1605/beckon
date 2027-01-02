//! What a conversation does with this PC: it opens the bar, listens, speaks, and shows what is said. When it does what is
//! decided in [`beckon_core::talk`].

use std::time::Duration;

use beckon_core::{
    act::hands::Order,
    link::LinkCommand,
    talk::{Body, Chime, Deaf, View},
};
use beckon_protocol::{protocol::AppToServer, sound::SoundFrame};
use beckon_sound::Sound;
use tauri::{AppHandle, Manager};

use crate::{
    app::{App, Help, OFFLINE},
    surfaces::Surfaces,
    win,
};

const NO_MICROPHONE: &str = "I can't hear you. This PC has no microphone, or it is not connected.";
pub const BLOCKED: &str = "I can't hear you. Windows does not let me use the microphone.";
const BROKEN: &str = "I can't hear you. The microphone doesn't work, or another app uses it.";
const SWITCHED_OFF: &str =
    "I can't hear you. The microphone is switched off, perhaps with a key or a switch on your PC.";

pub struct Talker {
    app: AppHandle,
    sound: Sound,
}

impl Talker {
    pub fn new(app: &AppHandle, sound: Sound) -> Self {
        Self { app: app.clone(), sound }
    }

    fn app(&self) -> tauri::State<'_, App> {
        self.app.state::<App>()
    }
}

impl Body for Talker {
    fn listen(&mut self) {
        // Over a game, the sound needs all the power it can get.
        win::hold_back(false);
        self.sound.listen();
    }

    fn stop_listening(&mut self) {
        self.sound.stop_listening();
    }

    fn speak(&mut self, sound: &[u8], ready: bool) {
        win::hold_back(false);
        self.sound.speak(sound, ready);
    }

    fn finish(&mut self) {
        self.sound.finish();
    }

    fn pause(&mut self) {
        self.sound.pause();
    }

    fn go_on(&mut self) {
        self.sound.go_on();
    }

    fn somebody_spoke(&mut self) {
        self.sound.somebody_spoke();
    }

    fn nobody_spoke(&mut self) {
        self.sound.nobody_spoke();
    }

    fn hush(&mut self) -> u32 {
        self.sound.hush()
    }

    fn send(&mut self, message: AppToServer) {
        let typed = matches!(message, AppToServer::TextInput(_));
        // The bar waits for the answer to what was typed.
        if !self.app().send(LinkCommand::Send(Box::new(message))) && typed {
            self.tell(OFFLINE);
        }
    }

    fn send_sound(&mut self, frame: SoundFrame) {
        self.app().send(LinkCommand::Sound(frame));
    }

    fn asked(&mut self, last_word: Duration) {
        // They may have clicked on another window since they began to talk.
        self.app().order(Order::Front);
        self.app().order(Order::Asked(last_word));
    }

    fn show(&mut self, view: &View) {
        self.app().show_talking(view);
    }

    fn open_bar(&mut self) {
        self.app().order(Order::Front);
        self.app().surfaces.on_main_thread(Surfaces::open_quick_bar);
    }

    fn close_bar(&mut self) {
        self.app().surfaces.on_main_thread(|surfaces| surfaces.close_quick_bar("stop"));
    }

    fn chime(&mut self, chime: Chime) {
        if self.app().wants_sounds() {
            self.sound.chime(chime);
        }
    }

    fn tell(&mut self, text: &str) {
        self.app().inform_next(text, None);
    }

    fn may_greet(&mut self) -> bool {
        self.app().may_greet()
    }

    fn greet(&mut self, text: &str) {
        self.app().greet(text);
    }

    fn deaf(&mut self, why: Deaf) {
        let (text, help) = match why {
            Deaf::Missing => (NO_MICROPHONE, Help::Microphone),
            Deaf::Blocked => (BLOCKED, Help::Privacy),
            Deaf::Broken => (BROKEN, Help::Microphone),
            Deaf::SwitchedOff => (SWITCHED_OFF, Help::Microphone),
        };
        self.app().log.event_with("microphone.deaf", &format!("{why:?}"));
        if why == Deaf::Blocked {
            self.app().wait_for_the_microphone();
        }
        self.app().deaf(text, help);
    }
}
