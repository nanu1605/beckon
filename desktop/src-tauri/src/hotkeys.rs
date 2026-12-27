//! The three global shortcuts (spec 7.9). All of it lives on the main thread, because Windows sends the key presses to the
//! thread that has asked for them.

use std::cell::RefCell;

use beckon_core::{shortcut::Shortcut, talk::Event};
use global_hotkey::{Error, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::HotKey};
use serde::Deserialize;

/// Windows takes the right Alt key of many keyboards for Ctrl and Alt together. With this one, Talk works there too.
const TALK_WITH_THE_RIGHT_ALT: &str = "ctrl+alt+shift+Space";
/// With these, Windows opens the menu of the window in front, and its page never hears of them. So the recorder holds them
/// itself: then no menu opens, and the page hears at least that the last key is let go.
const OPEN_THE_WINDOW_MENU: [&str; 2] = ["alt+Space", "alt+shift+Space"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Name {
    Talk,
    Mute,
    Stop,
}

impl Name {
    pub const ALL: [Self; 3] = [Self::Talk, Self::Mute, Self::Stop];

    /// The name under which it is saved.
    pub fn key(self) -> &'static str {
        match self {
            Self::Talk => "talk",
            Self::Mute => "mute",
            Self::Stop => "stop",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Self::Talk => "Talk",
            Self::Mute => "Mute microphone",
            Self::Stop => "Stop everything",
        }
    }

    /// The one that works until the user chooses another (decision 0007).
    pub fn standard(self) -> Shortcut {
        let text = match self {
            Self::Talk => "alt+shift+Space",
            Self::Mute => "ctrl+alt+shift+KeyM",
            Self::Stop => "ctrl+alt+shift+Backspace",
        };
        Shortcut::parse(text).expect("the standard shortcuts can be read")
    }
}

/// One thing for each of the three shortcuts.
pub type Each<T> = [T; 3];

struct Hotkeys {
    manager: GlobalHotKeyManager,
    chosen: Each<Shortcut>,
    registered: Vec<(HotKey, Name)>,
    /// Whether somebody is signed in. Without anybody, the shortcuts belong to the other apps.
    wanted: bool,
    /// While the user records a new shortcut, the present ones must not do anything.
    recording: bool,
    /// What the recorder holds.
    held: Vec<(Shortcut, HotKey)>,
}

thread_local! {
    static HOTKEYS: RefCell<Option<Hotkeys>> = const { RefCell::new(None) };
}

const NOT_ALLOWED: &str = "Windows does not allow this app to use shortcuts.";

fn with<T>(work: impl FnOnce(&mut Hotkeys) -> T) -> Option<T> {
    HOTKEYS.with_borrow_mut(|hotkeys| hotkeys.as_mut().map(work))
}

impl Hotkeys {
    /// Asks Windows for a shortcut. It says whether the shortcut is free, but never who has it.
    fn take(&self, shortcut: &Shortcut) -> Result<HotKey, String> {
        let not_allowed = || format!("Windows does not allow {shortcut}. Choose a different shortcut.");
        let hotkey: HotKey = shortcut.saved().parse().map_err(|_| not_allowed())?;
        match self.manager.register(hotkey) {
            Ok(()) => Ok(hotkey),
            Err(Error::AlreadyRegistered(_)) => {
                Err(format!("{shortcut} is used by another app. Choose a different shortcut."))
            }
            Err(_) => Err(not_allowed()),
        }
    }

    fn release(&mut self) {
        for (hotkey, _) in std::mem::take(&mut self.registered) {
            let _ = self.manager.unregister(hotkey);
        }
    }

    fn hold_what_opens_menus(&mut self) {
        for shortcut in OPEN_THE_WINDOW_MENU.iter().filter_map(|text| Shortcut::parse(text)) {
            if let Ok(hotkey) = self.take(&shortcut) {
                self.held.push((shortcut, hotkey));
            }
        }
    }

    fn let_go(&mut self) {
        for (_, hotkey) in std::mem::take(&mut self.held) {
            let _ = self.manager.unregister(hotkey);
        }
    }

    /// Takes the shortcuts anew, so that what this says is always true at this moment: why one does not work.
    fn listen(&mut self) -> Each<Option<String>> {
        self.release();
        if !self.wanted {
            return Default::default();
        }
        let problems = Name::ALL.map(|name| {
            let shortcut = &self.chosen[name as usize];
            // Of two that are the same, the first one works.
            let before = &Name::ALL[..name as usize];
            match self.is_free_among(before, shortcut).and_then(|()| self.take(shortcut)) {
                Ok(hotkey) => {
                    self.registered.push((hotkey, name));
                    None
                }
                Err(problem) => Some(problem),
            }
        });
        // If this one is taken, nobody has to know: it was never promised.
        if self.chosen[Name::Talk as usize] == Name::Talk.standard()
            && let Some(second) = Shortcut::parse(TALK_WITH_THE_RIGHT_ALT)
            && let Ok(hotkey) = self.take(&second)
        {
            self.registered.push((hotkey, Name::Talk));
        }
        problems
    }

    /// Whether the user has given this shortcut to one of these already.
    fn is_free_among(&self, others: &[Name], shortcut: &Shortcut) -> Result<(), String> {
        match others.iter().find(|other| self.chosen[**other as usize] == *shortcut) {
            Some(other) => {
                Err(format!("You use {shortcut} for \"{}\" already. Choose a different one.", other.title()))
            }
            None => Ok(()),
        }
    }

    fn is_free_for(&self, name: Name, shortcut: &Shortcut) -> Result<(), String> {
        let others: Vec<Name> = Name::ALL.into_iter().filter(|other| *other != name).collect();
        self.is_free_among(&others, shortcut)
    }
}

/// Gets everything ready, but does not take the shortcuts yet. Nobody else can use them afterwards, so that has to wait until
/// somebody is signed in. `hear` is called when one of them is pressed.
pub fn prepare(chosen: Each<Shortcut>, hear: impl Fn(Event) + Send + Sync + 'static) {
    let Ok(manager) = GlobalHotKeyManager::new() else { return };
    HOTKEYS.set(Some(Hotkeys {
        manager,
        chosen,
        registered: Vec::new(),
        wanted: false,
        recording: false,
        held: Vec::new(),
    }));
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        let name = with(|hotkeys| {
            let ours = hotkeys.registered.iter().find(|(hotkey, _)| hotkey.id() == event.id);
            ours.filter(|_| !hotkeys.recording).map(|(_, name)| *name)
        });
        match (name.flatten(), event.state) {
            (Some(Name::Talk), HotKeyState::Pressed) => hear(Event::KeyDown),
            (Some(Name::Talk), HotKeyState::Released) => hear(Event::KeyUp),
            (Some(Name::Mute), HotKeyState::Pressed) => hear(Event::Mute),
            (Some(Name::Stop), HotKeyState::Pressed) => hear(Event::StopEverything),
            _ => {}
        }
    }));
}

/// Takes the shortcuts. What comes back is for the user: why one does not work.
pub fn listen() -> Each<Option<String>> {
    with(|hotkeys| {
        hotkeys.wanted = true;
        // Whoever has just signed in can be recording already. The shortcuts come when that is over.
        if hotkeys.recording { Default::default() } else { hotkeys.listen() }
    })
    .unwrap_or_else(|| Name::ALL.map(|_| Some(NOT_ALLOWED.to_owned())))
}

/// Gives the shortcuts back, because nobody is signed in any more.
pub fn rest() {
    with(|hotkeys| {
        hotkeys.wanted = false;
        hotkeys.release();
    });
}

/// While a new shortcut is recorded, the present ones sleep. Afterwards, this says why one does not come back.
pub fn record(on: bool) -> Each<Option<String>> {
    with(|hotkeys| {
        hotkeys.recording = on;
        hotkeys.let_go();
        if on {
            hotkeys.release();
            hotkeys.hold_what_opens_menus();
            return Default::default();
        }
        hotkeys.listen()
    })
    .unwrap_or_default()
}

/// Finds out whether a shortcut could be used, by taking it for a moment.
pub fn try_out(name: Name, shortcut: &Shortcut) -> Result<(), String> {
    with(|hotkeys| {
        hotkeys.is_free_for(name, shortcut)?;
        let id = shortcut.saved().parse::<HotKey>().map(|hotkey| hotkey.id()).ok();
        let ours = hotkeys.registered.iter().any(|(hotkey, _)| Some(hotkey.id()) == id);
        if ours || hotkeys.held.iter().any(|(held, _)| held == shortcut) {
            return Ok(());
        }
        let hotkey = hotkeys.take(shortcut)?;
        let _ = hotkeys.manager.unregister(hotkey);
        Ok(())
    })
    .unwrap_or_else(|| Err(NOT_ALLOWED.to_owned()))
}

/// Uses a new shortcut from now on. If it does not work, the old one stays.
pub fn change(name: Name, shortcut: Shortcut) -> Result<Each<Option<String>>, String> {
    with(|hotkeys| {
        hotkeys.is_free_for(name, &shortcut)?;
        hotkeys.let_go();
        let old = std::mem::replace(&mut hotkeys.chosen[name as usize], shortcut);
        let problems = hotkeys.listen();
        let Some(problem) = problems[name as usize].clone() else { return Ok(problems) };
        hotkeys.chosen[name as usize] = old;
        if hotkeys.recording {
            hotkeys.release();
            hotkeys.hold_what_opens_menus();
        } else {
            hotkeys.listen();
        }
        Err(problem)
    })
    .unwrap_or_else(|| Err(NOT_ALLOWED.to_owned()))
}
