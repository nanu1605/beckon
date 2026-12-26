//! The global shortcuts (spec 7.9). In this phase there is one, for Talk. All of it lives on the main thread, because Windows
//! sends the key presses to the thread that has asked for them.

use std::cell::RefCell;

use beckon_core::shortcut::Shortcut;
use global_hotkey::{Error, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::HotKey};
use tauri::{AppHandle, Manager};

use crate::app::App;

/// The shortcut for Talk until the user chooses another one (decision 0007).
const TALK: &str = "alt+shift+Space";
/// Windows takes the right Alt key of many keyboards for Ctrl and Alt together. With this one, it opens the bar too.
const TALK_WITH_THE_RIGHT_ALT: &str = "ctrl+alt+shift+Space";
/// With these, Windows opens the menu of the window in front, and its page never hears of them. So the recorder holds them
/// itself: then no menu opens, and the page hears at least that the last key is let go.
const OPEN_THE_WINDOW_MENU: [&str; 2] = ["alt+Space", "alt+shift+Space"];

struct Hotkeys {
    manager: GlobalHotKeyManager,
    talk: Shortcut,
    registered: Vec<HotKey>,
    /// Whether somebody is signed in. Without anybody, the shortcut belongs to the other apps.
    wanted: bool,
    /// While the user records a new shortcut, the present one must not open the bar.
    recording: bool,
    /// What the recorder holds.
    held: Vec<(Shortcut, HotKey)>,
}

thread_local! {
    static HOTKEYS: RefCell<Option<Hotkeys>> = const { RefCell::new(None) };
}

fn with<T>(work: impl FnOnce(&mut Hotkeys) -> Result<T, String>) -> Result<T, String> {
    HOTKEYS.with_borrow_mut(|hotkeys| match hotkeys {
        Some(hotkeys) => work(hotkeys),
        None => Err("Windows does not allow this app to use shortcuts.".to_owned()),
    })
}

pub fn standard() -> Shortcut {
    Shortcut::parse(TALK).expect("the standard shortcut can be read")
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
        let _ = self.manager.unregister_all(&std::mem::take(&mut self.registered));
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

    /// Takes the shortcut anew, so that what this says is always true at this moment.
    fn listen(&mut self) -> Result<(), String> {
        self.release();
        if !self.wanted {
            return Ok(());
        }
        let hotkey = self.take(&self.talk)?;
        self.registered.push(hotkey);
        // If this one is taken, nobody has to know: it was never promised.
        if self.talk == standard()
            && let Some(second) = Shortcut::parse(TALK_WITH_THE_RIGHT_ALT)
            && let Ok(hotkey) = self.take(&second)
        {
            self.registered.push(hotkey);
        }
        Ok(())
    }
}

/// Gets everything ready, but does not take the shortcut yet. Nobody else can use it afterwards, so that has to wait until
/// somebody is signed in.
pub fn prepare(app: &AppHandle, talk: Shortcut) {
    let Ok(manager) = GlobalHotKeyManager::new() else { return };
    HOTKEYS.set(Some(Hotkeys {
        manager,
        talk,
        registered: Vec::new(),
        wanted: false,
        recording: false,
        held: Vec::new(),
    }));
    let app = app.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
        // The bar comes at once, whether this becomes a tap or a hold. Push-to-talk follows in Phase 2.
        let recording = with(|hotkeys| Ok(hotkeys.recording)).unwrap_or(false);
        if event.state == HotKeyState::Pressed && !recording {
            app.state::<App>().surfaces.open_quick_bar();
        }
    }));
}

/// Takes the shortcut. The error is for the user.
pub fn listen() -> Result<(), String> {
    with(|hotkeys| {
        hotkeys.wanted = true;
        // Whoever has just signed in can be recording already. The shortcut comes when that is over.
        if hotkeys.recording { Ok(()) } else { hotkeys.listen() }
    })
}

/// Gives the shortcut back, because nobody is signed in any more.
pub fn rest() {
    let _ = with(|hotkeys| {
        hotkeys.wanted = false;
        hotkeys.release();
        Ok(())
    });
}

/// The error says why the present shortcut does not come back.
pub fn record(on: bool) -> Result<(), String> {
    with(|hotkeys| {
        hotkeys.recording = on;
        hotkeys.let_go();
        if on {
            hotkeys.release();
            hotkeys.hold_what_opens_menus();
            return Ok(());
        }
        hotkeys.listen()
    })
}

/// Finds out whether a shortcut could be used, by taking it for a moment.
pub fn try_out(shortcut: &Shortcut) -> Result<(), String> {
    with(|hotkeys| {
        let ours = !hotkeys.registered.is_empty() && hotkeys.talk == *shortcut;
        if ours || hotkeys.held.iter().any(|(held, _)| held == shortcut) {
            return Ok(());
        }
        let hotkey = hotkeys.take(shortcut)?;
        let _ = hotkeys.manager.unregister(hotkey);
        Ok(())
    })
}

/// Uses a new shortcut from now on. If it does not work, the old one stays.
pub fn change(talk: Shortcut) -> Result<(), String> {
    with(|hotkeys| {
        hotkeys.release();
        hotkeys.let_go();
        let old = std::mem::replace(&mut hotkeys.talk, talk);
        hotkeys.listen().inspect_err(|_| {
            hotkeys.talk = old;
            if hotkeys.recording {
                hotkeys.release();
                hotkeys.hold_what_opens_menus();
            } else {
                let _ = hotkeys.listen();
            }
        })
    })
}
