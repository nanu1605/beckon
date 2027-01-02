//! How the windows look, and when they hold back: the glass and its fallbacks (spec 13.3), a game in front (13.7), the quiet hours (13.6),
//! what may move (13.12), and whether the floating orb is there (13.2).

use std::{sync::atomic::Ordering::SeqCst, time::Duration};

use beckon_core::{
    act::when::Local,
    glass::Behind,
    preferences::{Game, OrbShown},
};
use beckon_pc::system;
use tauri::{Manager, async_runtime::spawn};
use tokio::time::{Instant, sleep};

use crate::{
    app::{App, locked},
    surfaces::{MAIN, Surfaces},
    win,
};

/// So often the app looks for a game. Nobody tells it, and it is only a question for a number.
const LOOKS: Duration = Duration::from_secs(2);
/// A window that is changed from one size to another can look like a game for a moment.
const SURE_AFTER: Duration = Duration::from_millis(1_500);
/// With "Only while active", the orb goes so long after the last thing has happened (13.2).
const ORB_STAYS: Duration = Duration::from_secs(10);
/// The page needs a moment to draw itself, and Windows to draw what is behind it.
const GLASS_COMES: Duration = Duration::from_millis(900);
const LOOKS_FOR_GLASS: u32 = 6;
/// A machine for tests has no graphics card, and tries the glass all the same. Only such a machine has this setting.
const GLASS_ANYWAY: &str = "glass_anyway";

impl App {
    /// Looks anew at what Windows and the user want: glass or none, and whether anything may move.
    pub fn look_at_the_windows(&self) {
        let anyway = self.settings.get(GLASS_ANYWAY).is_some();
        let has_glass = !win::no_glass(anyway) && !self.glass_fails.load(SeqCst);
        let (mut before, mut glass) = (false, false);
        self.change(|view| {
            before = view.glass;
            view.glass = view.preferences.glass && has_glass;
            view.calm = win::wants_calm() || view.preferences.reduce_motion || view.game;
            glass = view.glass;
        });
        self.surfaces.on_main_thread(Surfaces::dress_main);
        // It comes to a window that is open already.
        if glass && !before && self.surfaces.main_is_open() {
            self.look_for_the_glass();
        }
    }

    /// Whether nothing may move now, also what this app draws without a page.
    pub fn is_calm(&self) -> bool {
        locked(&self.view).calm
    }

    /// The main window has just come with its glass. If that is not there, as on a PC where plain white lay behind the page, the window is
    /// solid from then on. One look can come too early, and another window can lie over it.
    pub fn look_for_the_glass(&self) {
        let number = self.glass_looks.fetch_add(1, SeqCst) + 1;
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            let (mut missing, mut second_way) = (0, app.glass_reaches.load(SeqCst));
            for _ in 0..LOOKS_FOR_GLASS {
                sleep(GLASS_COMES).await;
                if !locked(&app.view).glass || app.glass_looks.load(SeqCst) != number {
                    return;
                }
                match app.surfaces.behind_main() {
                    Some(Behind::Glass) => {
                        app.glass_reaches.store(second_way, SeqCst);
                        return app.log.event_with("glass.is_there", if second_way { "second" } else { "first" });
                    }
                    Some(Behind::Something(light)) => {
                        missing += 1;
                        app.log.event_with("glass.missing", &light.to_string());
                        if missing == 2 && !second_way {
                            (missing, second_way) = (0, true);
                            app.surfaces.on_main_thread(Surfaces::reach_into_main);
                        } else if missing == 2 {
                            app.glass_fails.store(true, SeqCst);
                            return app.look_at_the_windows();
                        }
                    }
                    Some(Behind::Covered) => {}
                    // It was closed.
                    None => return,
                }
            }
        });
    }

    /// Why nothing should speak by itself now: Windows says so, a game is on, or the user wants it quiet until they say otherwise.
    pub fn wants_quiet(&self) -> Option<String> {
        {
            let view = locked(&self.view);
            if view.preferences.quiet_mode {
                return Some("quiet mode".to_owned());
            }
            if view.game {
                return Some("game mode".to_owned());
            }
        }
        win::wants_quiet()
    }

    /// Whether it is night for the user: then a reminder is shown and not spoken, and nothing is offered (13.8).
    pub fn is_night(&self) -> bool {
        let now = system::now();
        let local = Local::at(now, system::offset(now));
        let minutes = u16::try_from(local.seconds / 60).unwrap_or(0);
        locked(&self.view).preferences.night().is_some_and(|night| night.hold(minutes))
    }

    /// Something has happened that the orb belongs to.
    pub fn something_happens(&self) {
        *locked(&self.happened_at) = Instant::now();
        self.look_changes.notify_one();
    }

    /// Looks for a game every two seconds, and lets the orb come and go.
    pub async fn watch_the_look(&self) {
        let (mut other_since, mut busy_since): (Option<Instant>, Option<Instant>) = (None, None);
        loop {
            let (setting, now) = {
                let view = locked(&self.view);
                (view.preferences.game, view.game)
            };
            let is_on = match setting {
                Game::On => true,
                Game::Off => false,
                Game::Automatic => win::a_game_is_on().unwrap_or(now),
            };
            if is_on == now {
                other_since = None;
            } else if setting != Game::Automatic || other_since.is_some_and(|since| since.elapsed() >= SURE_AFTER) {
                other_since = None;
                self.change_game(is_on);
            } else {
                other_since.get_or_insert_with(Instant::now);
            }
            busy_since = (self.busy.load(SeqCst) > 0).then(|| busy_since.unwrap_or_else(Instant::now));
            let covered = self.surfaces.main_is_covered();
            if locked(&self.view).covered != covered {
                self.change(|view| view.covered = covered);
            }
            self.show_or_hide_the_orb(busy_since.is_some_and(|since| since.elapsed() >= LOOKS));
            tokio::select! {
                () = sleep(LOOKS) => {}
                () = self.look_changes.notified() => {}
            }
        }
    }

    fn change_game(&self, is_on: bool) {
        self.log.event_with("game", if is_on { "on" } else { "off" });
        self.change(|view| view.game = is_on);
        self.look_at_the_windows();
        // The card of a task goes, or comes back.
        self.look_whether_somebody_looks();
        let is_busy = locked(&self.view).talking.live || self.busy.load(SeqCst) > 0;
        win::hold_back(is_on && !is_busy);
        // A hint over a game is the last thing that somebody wants to see.
        if is_on && locked(&self.view).hint.is_some() {
            self.end_nudge();
        }
    }

    /// The orb is there from the end of the first run on. In a game it is not, and the user can have it only while there is something to hear
    /// or to see. `busy_for_long`: something like a move to another disk is being done. Windows waits with a shutdown only for an app of which
    /// one sees something (`win::end`), so then the orb is there in a game too, or half of the files would be here and half of them there.
    fn show_or_hide_the_orb(&self, busy_for_long: bool) {
        let is_wanted = {
            let view = locked(&self.view);
            let works = self.busy.load(SeqCst) > 0 || self.surfaces.bar_is_open();
            let happens = works || view.talking.live || view.has_a_card() || view.nudge.is_some();
            if happens {
                *locked(&self.happened_at) = Instant::now();
            }
            let is_active = happens || locked(&self.happened_at).elapsed() < ORB_STAYS;
            busy_for_long || (view.set_up && !view.game && (view.preferences.orb == OrbShown::Always || is_active))
        };
        self.surfaces.show_orb(is_wanted);
    }

    /// The page of the main window is there.
    pub fn main_has_come(&self, page: &str) {
        if page != MAIN {
            return;
        }
        self.change(|view| view.covered = false);
        // The user can have changed it in Windows since the last time.
        self.look_at_the_start_with_windows();
        if locked(&self.view).glass {
            self.look_for_the_glass();
        }
    }
}
