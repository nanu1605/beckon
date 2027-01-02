//! The first run on a PC (spec 13.5): who, how they address the user, and how one calls them. The page leads through it, and here is what
//! it needs: a sample of each voice, a try of the microphone, and the start with Windows.

use std::{sync::atomic::Ordering::SeqCst, time::Duration};

use beckon_core::{act::rules, samples, talk::Event};
use beckon_pc::system::with_windows::{self, Changed};
use beckon_protocol::{identity::SHORT_NAME, protocol::Character, short_name};
use tauri::{Manager, async_runtime::spawn};
use tokio::time::sleep;

use crate::{
    app::{App, Help, Trouble, VERSION, Wrong, locked},
    talker::BLOCKED,
    win,
};

/// The version that last saw that Windows starts the app, and not that the user has taken it out.
const STARTS_WITH_WINDOWS: &str = "starts_with_windows";
/// Whoever has gone away in the middle of a try does not want a microphone that stays open.
const A_TRY: Duration = Duration::from_secs(40);
const MUTED: &str = "Your microphone is muted. Switch it on again with its shortcut, and then try it.";
const SWITCHED_OFF: &str = concat!(
    "You have switched this off in Windows. I have opened the page where you can switch it on again. ",
    short_name!(),
    " is in the list there."
);

impl App {
    pub fn is_set_up_for(&self, email: &str) -> bool {
        rules::is_through(&self.settings, email)
    }

    /// Somebody has signed in. Whoever has not been through the first run here goes through it now, with what they have chosen before. It
    /// says by itself that the app is to start with Windows, and nothing of that counts before they are done.
    pub fn begin_the_first_run(&self) {
        let email = self.session_email();
        let is_done = email.is_some_and(|email| self.is_set_up_for(&email));
        self.change(|view| {
            view.set_up = is_done;
            if !is_done {
                view.preferences.start_with_windows = true;
            }
            view.hints_off = locked(&self.nudges).switched_off();
        });
        if !is_done {
            self.surfaces.open_main();
            // Whoever does not try the microphone should hear of it too (13.5). The app begins anew when it is allowed.
            if !win::microphone_is_allowed() {
                let (kind, help) = (Wrong::Microphone, Some(Help::Privacy));
                self.change(|view| view.trouble = Some(Trouble { kind, text: BLOCKED.to_owned(), help }));
                self.wait_for_the_microphone();
            }
        }
        self.look_changes.notify_one();
    }

    fn session_email(&self) -> Option<String> {
        locked(&self.view).account.as_ref().map(|person| person.email().to_owned())
    }

    /// Lets one of them speak, or ends that. Nobody has to be online for it.
    pub fn hear_sample(&self, who: Option<Character>) {
        let number = self.tries.fetch_add(1, SeqCst) + 1;
        let Some(who) = who else {
            if locked(&self.view).sample.is_some() {
                self.sound.hush();
            }
            return self.change(|view| view.sample = None);
        };
        self.end_the_try_of_the_microphone();
        self.change(|view| view.sample = Some(who));
        self.sound.play(samples::of(who));
        let handle = self.handle.clone();
        spawn(async move {
            // The loudspeaker needs a moment to open.
            sleep(samples::lasts(who) + Duration::from_millis(400)).await;
            let app = handle.state::<Self>();
            if app.tries.load(SeqCst) == number {
                app.change(|view| view.sample = None);
            }
        });
    }

    /// Opens the microphone so that the orb moves with the voice. What it hears goes nowhere. It closes by itself after a while.
    pub fn try_microphone(&self, on: bool) -> Result<(), String> {
        if !on {
            self.end_the_try_of_the_microphone();
            return Ok(());
        }
        let (live, tries, muted) = {
            let view = locked(&self.view);
            (view.talking.live, view.tries_microphone, view.talking.muted)
        };
        if live || tries {
            return Ok(());
        }
        if muted {
            return Err(MUTED.to_owned());
        }
        self.sound.hush();
        self.change(|view| (view.sample, view.tries_microphone, view.trouble) = (None, true, None));
        self.sound.listen();
        let number = self.tries.fetch_add(1, SeqCst) + 1;
        let handle = self.handle.clone();
        spawn(async move {
            sleep(A_TRY).await;
            let app = handle.state::<Self>();
            if app.tries.load(SeqCst) == number {
                app.end_the_try_of_the_microphone();
            }
        });
        Ok(())
    }

    pub fn end_the_try_of_the_microphone(&self) {
        let (live, tries) = {
            let view = locked(&self.view);
            (view.talking.live, view.tries_microphone)
        };
        if tries && !live {
            self.change(|view| view.tries_microphone = false);
            self.sound.stop_listening();
        }
    }

    /// The page has gone, the user has signed out, or Windows is locked.
    pub fn end_the_tries(&self) {
        self.end_the_try_of_the_microphone();
        self.hear_sample(None);
    }

    /// The user is through: the window closes, the orb appears, and the assistant says hello for the first time.
    pub fn finish_set_up(&self) {
        let Some(email) = self.session_email() else { return };
        self.end_the_tries();
        rules::goes_through(&self.settings, &email);
        self.change(|view| view.set_up = true);
        let wants = locked(&self.view).preferences.start_with_windows;
        let _ = self.start_with_windows(wants);
        self.log.event("set_up.done");
        self.look_changes.notify_one();
        self.close_main();
        self.talk(Event::SetUp);
    }

    /// Whether Windows starts the app. In the first run, it counts from its end on.
    pub fn start_with_windows(&self, on: bool) -> Result<(), String> {
        let program = std::env::current_exe().map_err(|_| "Windows does not say where the app is.".to_owned())?;
        let in_the_first_run = !locked(&self.view).set_up;
        let changed = if in_the_first_run { Changed::Done } else { with_windows::change(SHORT_NAME, &program, on) };
        let is_on = if in_the_first_run { on } else { self.see_whether_windows_starts_it() };
        self.change(|view| view.preferences.start_with_windows = is_on);
        match changed {
            Changed::Done => Ok(()),
            Changed::OffInWindows => {
                win::open_startup_settings();
                Err(SWITCHED_OFF.to_owned())
            }
            Changed::Failed => Err("Windows did not allow this change.".to_owned()),
        }
    }

    /// The user can have changed it in Windows, and the app can lie somewhere else since the last time.
    pub fn look_at_the_start_with_windows(&self) {
        let Ok(program) = std::env::current_exe() else { return };
        with_windows::keep_up(SHORT_NAME, &program);
        if !locked(&self.view).set_up {
            return;
        }
        // The installer takes the entry away if the older version is uninstalled first, which it suggests. That was not the user's word.
        let was_there = self.settings.get(STARTS_WITH_WINDOWS).is_some_and(|version| version != VERSION);
        if was_there && !with_windows::is_entered(SHORT_NAME) {
            with_windows::change(SHORT_NAME, &program, true);
        }
        let is_on = self.see_whether_windows_starts_it();
        self.change(|view| view.preferences.start_with_windows = is_on);
    }

    fn see_whether_windows_starts_it(&self) -> bool {
        let is_on = with_windows::starts(SHORT_NAME);
        if is_on {
            self.settings.set(STARTS_WITH_WINDOWS, VERSION);
        } else {
            self.settings.remove(STARTS_WITH_WINDOWS);
        }
        is_on
    }
}
