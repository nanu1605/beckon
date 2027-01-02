//! What the assistant offers by itself (spec 13.8). What comes, and when, is decided in [`beckon_core::nudges`]. Here it learns how things
//! are on this PC, and here a click on it is followed.

use std::{sync::mpsc, time::Duration};

use beckon_core::{
    act::{
        hands::Order,
        when::{FileTime, Local},
    },
    nudges::{At, Does, Facts},
};
use beckon_pc::{clipboard, system};
use beckon_protocol::protocol::PlanId;
use tauri::{Manager, async_runtime::spawn, async_runtime::spawn_blocking};
use tokio::time::{Instant, sleep};

use crate::{
    app::{App, Page, locked},
    surfaces::Surfaces,
};

/// So often the app looks whether there is something to say.
const LOOKS: Duration = Duration::from_secs(60);
/// Nobody wants to hear of a full disk together with "good morning".
const AFTER_THE_START: Duration = Duration::from_secs(3 * 60);
/// A folder with thousands of files takes a moment to look through.
const COUNTS_DOWNLOADS: Duration = Duration::from_secs(60 * 60);
/// The bar needs a moment to open, and only then it takes an answer.
const BAR_OPENS: Duration = Duration::from_millis(350);

impl App {
    /// Once a minute, for as long as the app runs.
    pub async fn watch_for_hints(&self) {
        sleep(AFTER_THE_START).await;
        let mut downloads: (Option<usize>, Option<Instant>) = (None, None);
        loop {
            // In two steps, because nobody can hold the same lock twice.
            let is_wanted = {
                let view = locked(&self.view);
                view.set_up && view.preferences.nudges
            };
            if is_wanted {
                if downloads.1.is_none_or(|at| at.elapsed() > COUNTS_DOWNLOADS) {
                    downloads = (self.files_in_downloads().await, Some(Instant::now()));
                }
                self.offer_something(downloads.0);
            }
            sleep(LOOKS).await;
        }
    }

    fn offer_something(&self, downloads: Option<usize>) {
        let now = system::now();
        let offset = system::offset(now);
        let may = self.may_offer();
        let facts = Facts {
            disk: system::meters().disk().map(|disk| (disk.name.clone(), disk.percent)),
            downloads,
            reminders: locked(&self.reminders).soon(now, offset),
            trial: self.trial_ends(now, offset),
        };
        let most = locked(&self.view).preferences.nudges_a_day;
        let hint = locked(&self.nudges).look(&facts, most, may, now, offset);
        if let Some(hint) = hint {
            self.log.event_with("hint.shown", &format!("{:?}", hint.kind));
            self.show_bubble(hint.text.clone(), None, Some(hint));
        }
    }

    /// Nothing is offered while somebody talks, plays, sleeps or has something else to read.
    fn may_offer(&self) -> bool {
        let is_free = {
            let view = locked(&self.view);
            let busy = view.talking.live || view.card.is_some() || view.nudge.is_some() || view.task.is_some();
            view.account.is_some() && view.online && !busy && !view.game
        };
        let locked_up = self.locked.load(std::sync::atomic::Ordering::SeqCst);
        is_free && !locked_up && !self.surfaces.bar_is_open() && !self.is_night() && self.wants_quiet().is_none()
    }

    /// In how many days the trial ends, and on which day of the week.
    fn trial_ends(&self, now: FileTime, offset: i64) -> Option<(i64, String)> {
        let ends = {
            let view = locked(&self.view);
            let plan = view.plan.as_ref().filter(|plan| plan.id == PlanId::Trial)?;
            beckon_core::act::when::read(plan.ends_at.as_ref()?)?
        };
        let (today, last) = (Local::at(now, offset), Local::at(ends, offset));
        (ends > now).then(|| (today.days_until(last), last.weekday().to_owned()))
    }

    async fn files_in_downloads(&self) -> Option<usize> {
        let (tell, hear) = mpsc::channel();
        self.order(Order::Downloads(tell));
        // While a film goes to another disk, this waits for its turn.
        spawn_blocking(move || hear.recv_timeout(Duration::from_secs(20)).ok().flatten()).await.ok().flatten()
    }

    /// The user has pressed a button under it.
    pub fn answer_hint(&self, id: u32, answer: &str) {
        let (is_it, in_main) = {
            let view = locked(&self.view);
            (view.hint.as_ref().is_some_and(|hint| hint.id == id), self.surfaces.main_is_in_front())
        };
        if !is_it {
            return;
        }
        let now = system::now();
        let does = {
            let mut nudges = locked(&self.nudges);
            match answer {
                "yes" => nudges.yes(id, now),
                "never" => {
                    nudges.never(id);
                    None
                }
                _ => {
                    nudges.later(id, now);
                    None
                }
            }
        };
        let off = locked(&self.nudges).switched_off();
        self.change(|view| (view.hint, view.hints_off) = (None, off));
        self.end_nudge();
        match does {
            None => {}
            Some(Does::Open(at)) => {
                let page = match at {
                    At::Memory => Page::Memory,
                    At::Routines => Page::Routines,
                    At::Reminders => Page::Reminders,
                    At::Research => Page::Research,
                };
                self.go_to(page, None);
                self.open_main();
            }
            Some(Does::Say(words)) if in_main => {
                self.go_to(Page::Talk, None);
                let _ = self.ask(&words, true);
            }
            // The answer needs a place.
            Some(Does::Say(words)) => {
                self.surfaces.on_main_thread(Surfaces::open_quick_bar);
                let handle = self.handle.clone();
                spawn(async move {
                    sleep(BAR_OPENS).await;
                    let _ = handle.state::<Self>().ask(&words, false);
                });
            }
        }
    }

    pub fn all_hints(&self) {
        locked(&self.nudges).all_again();
        self.change(|view| view.hints_off = 0);
    }

    pub fn phrases(&self) -> Vec<&'static str> {
        locked(&self.nudges).phrases()
    }

    /// Puts an answer on the clipboard.
    pub fn copy_text(text: &str) -> Result<(), String> {
        clipboard::write(text).map_err(|why| why.summary)
    }
}
