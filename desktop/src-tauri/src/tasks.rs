//! The longer tasks that the server works on, on the screen of this PC (spec 11.4, 13.2, 16.5): their card, the buttons on it, and the bubble
//! that stays of one. Which one is seen, and for how long, is decided in [`beckon_core::tasks`].

use std::{future::pending, sync::atomic::Ordering::SeqCst, time::Duration};

use beckon_core::{
    act::results::not,
    link::{LinkCommand, envelope},
    tasks::{Tasks, undone},
};
use beckon_protocol::protocol::{AppToServer, ResultCode, TaskControlCommand as Command, TaskControlMessage};
use tauri::{Manager, async_runtime::spawn};
use tokio::time::{sleep, sleep_until, timeout};

use crate::app::{App, locked};

/// So long the page needs to take the card of a task back into the orb. After it, the window goes.
const RETURNS: Duration = Duration::from_millis(300);
/// What is undone by then needs no words in between.
const AT_ONCE: Duration = Duration::from_millis(600);

impl App {
    /// Something is different with the tasks. Everybody sees at once what has come of it.
    pub fn with_tasks(&self, work: impl FnOnce(&mut Tasks, Duration)) {
        let now = self.start.elapsed();
        let outcome = {
            // Until the pages know of it, nobody else changes anything, or the older state could arrive last.
            let mut tasks = locked(&self.tasks);
            work(&mut tasks, now);
            let (task, outcome) = tasks.look(now);
            self.change(|view| view.task = task);
            outcome
        };
        self.task_changes.notify_one();
        // An app that is about to end shows nothing new.
        if self.ends.load(SeqCst) {
            return;
        }
        self.open_or_close_the_card(RETURNS);
        if let Some(outcome) = outcome {
            self.bubble(outcome.text.clone(), Some(outcome));
        }
    }

    /// Takes the card of a task that has ended away when its time has come.
    pub async fn watch_the_tasks(&self) {
        loop {
            let next = locked(&self.tasks).next();
            let wait = async {
                match next {
                    Some(at) => sleep_until(self.start + at).await,
                    None => pending().await,
                }
            };
            tokio::select! {
                () = wait => self.with_tasks(|_, _| {}),
                () = self.task_changes.notified() => {}
            }
        }
    }

    /// The user has pressed a button on the card. What comes of it, the server says with the next state of the task.
    pub fn control_task(&self, id: &str, command: Command) {
        let is_open = locked(&self.tasks).is_open(id);
        if is_open {
            self.tell_the_task(id.to_owned(), command);
        }
    }

    /// "Stop everything" does not end the task that runs. The user can carry it on (7.9).
    pub fn pause_the_task(&self) {
        let running = locked(&self.tasks).running().map(str::to_owned);
        if let Some(id) = running {
            self.tell_the_task(id, Command::Pause);
        }
    }

    fn tell_the_task(&self, task_id: String, command: Command) {
        let what = match command {
            Command::Pause => "pause",
            Command::Resume => "resume",
            Command::Stop => "stop",
            Command::Unknown => return,
        };
        self.log.event_with("task.control", what);
        let (id, v, ts) = envelope();
        let message = TaskControlMessage { id, v, ts, task_id, command };
        self.send(LinkCommand::Send(Box::new(AppToServer::TaskControl(message))));
    }

    /// Takes back everything that a task has moved, renamed or deleted, the last change first. What has come of it stands in the bubble.
    pub async fn undo_task(&self, id: &str) {
        let mut found = None;
        self.with_tasks(|tasks, _| found = tasks.undo(id));
        let Some((changes, made)) = found else { return };
        let all = async {
            let mut results = Vec::new();
            for change in changes {
                // One after the other: the next one can be about the same file.
                let lost = || not(ResultCode::Failed, "It could not be undone now. Try it again in Activity.");
                results.push(self.take_back(change).await.unwrap_or_else(lost));
            }
            results
        };
        tokio::pin!(all);
        let results = match timeout(AT_ONCE, &mut all).await {
            Ok(results) => results,
            Err(_) => {
                self.nudge("Putting everything back. This takes a moment.".to_owned());
                all.await
            }
        };
        self.nudge(undone(&results, made));
    }

    /// The window of the card is there as long as something waits for the user or a task is to be seen (13.2). `after`: so long its page needs
    /// to take leave of what it has shown.
    pub fn open_or_close_the_card(&self, after: Duration) {
        let is_wanted = locked(&self.view).has_a_card();
        if !is_wanted && after.is_zero() {
            return self.surfaces.remove_card();
        }
        let handle = self.handle.clone();
        spawn(async move {
            let app = handle.state::<Self>();
            if is_wanted {
                // The window of the last one may still be on its way out, and this one needs its own.
                for _ in 0..100 {
                    if !app.surfaces.card_goes() {
                        break;
                    }
                    sleep(Duration::from_millis(10)).await;
                }
                if app.surfaces.create_card().is_err() {
                    app.log.event("window.card_failed");
                }
            } else {
                sleep(after).await;
            }
            // It can have been answered before its window was there, and something else can have come while this one was going.
            if !locked(&app.view).has_a_card() {
                app.surfaces.remove_card();
            }
        });
    }
}
