//! The longer tasks that the server works on, as this PC shows them (spec 11.4, 13.2, 16.5). The server sends the whole state of a task every
//! time. Here it is decided which of them one sees, how long one that has ended stays, and what is left of it in the bubble beside the orb.

use std::{collections::VecDeque, mem, time::Duration};

use beckon_protocol::protocol::{
    ActionResult, Created, TaskStep, TaskStepState, TaskUpdateMessage, TaskUpdateState as State,
};
use serde::Serialize;
use serde_json::Value;

use crate::act::results::{PUT_BACK, lines, plain};

/// So long the card of a task that has ended stays (16.5).
const STAYS: Duration = Duration::from_secs(5);
/// And at least so long after the mouse has left it.
const A_MOMENT: Duration = Duration::from_secs(2);
/// After a new connection, the server says how every task is. One of which it has said nothing by then is over, or nobody could end it here.
const CONFIRMED: Duration = Duration::from_secs(15);

/// So long a bubble stays. If two tasks have ended, the second one is told after the first.
const TELLS: Duration = Duration::from_secs(20);

/// A task, as the pages show it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub steps: Vec<TaskStep>,
    /// The step that it is at, counted from 1. 0 as long as there is no plan.
    pub current: usize,
    pub state: State,
    /// What the user is asked, why it waits, or what has come of it.
    pub text: Option<String>,
    pub created: Vec<Created>,
    pub can_undo: bool,
    /// The user has closed its card beside the orb. The main window shows it all the same.
    pub closed: bool,
}

/// What stays in the bubble when the card has gone.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Outcome {
    pub id: String,
    pub text: String,
    /// The first thing that it has made.
    pub open: Option<Created>,
    pub can_undo: bool,
}

impl Task {
    pub fn is_over(&self) -> bool {
        is_over(self.state)
    }

    /// Whether it waits for a word or a click of the user.
    pub fn needs_the_user(&self) -> bool {
        matches!(self.state, State::NeedsApproval | State::WaitingForAnswer)
    }

    /// What the server says of it, as it may stand on the screen, and what of it can be undone.
    fn read(update: TaskUpdateMessage) -> (Self, Vec<String>) {
        let TaskUpdateMessage { task_id: id, title, steps, current_step, state, text, created, undo_ids, .. } = update;
        let steps: Vec<TaskStep> = steps
            .into_iter()
            .map(|step| TaskStep {
                label: plain(&step.label),
                state: if step.state == TaskStepState::Unknown { TaskStepState::Waiting } else { step.state },
                ..step
            })
            .collect();
        let named = current_step.and_then(|at| usize::try_from(at).ok()).filter(|at| (1..=steps.len()).contains(at));
        let is_open = |step: &TaskStep| !matches!(step.state, TaskStepState::Done | TaskStepState::Skipped);
        let current = named.unwrap_or_else(|| steps.iter().position(is_open).map_or(steps.len(), |before| before + 1));
        let created = created.unwrap_or_default();
        let created = created.into_iter().map(|one| Created { name: plain(&one.name), ..one }).collect();
        let undo = undo_ids.unwrap_or_default();
        let task = Self {
            id,
            title: plain(&title),
            steps,
            current,
            state,
            text: text.map(|text| lines(text.trim())).filter(|text| !text.is_empty()),
            created,
            can_undo: !undo.is_empty(),
            closed: false,
        };
        (task, undo)
    }
}

struct One {
    task: Task,
    /// The last change first.
    undo: Vec<String>,
    /// How it was when the user closed its card. It stays closed while this is so, and while the task runs.
    hidden: Option<(State, Option<String>)>,
    /// Since when it is in this state.
    since: Duration,
    /// One that has ended goes at this time.
    until: Option<Duration>,
    /// There is a new connection, and the server has to speak of it before this.
    silent: Option<Duration>,
}

impl One {
    fn is_over(&self) -> bool {
        self.task.is_over()
    }

    fn seen(&self) -> Task {
        let Task { state, text, .. } = &self.task;
        let is_as_before = |hidden: &(State, Option<String>)| hidden.0 == *state && hidden.1 == *text;
        let closed = self.hidden.as_ref().is_some_and(|hidden| *state == State::Running || is_as_before(hidden));
        Task { closed, ..self.task.clone() }
    }

    fn outcome(&self) -> Outcome {
        let Task { id, title, state, text, created, can_undo, .. } = &self.task;
        let text = text.clone().unwrap_or_else(|| match state {
            State::Done => format!("{title}: done."),
            State::Stopped => format!("{title}: stopped."),
            _ => format!("{title}: this did not work."),
        });
        Outcome { id: id.clone(), text, open: created.first().cloned(), can_undo: *can_undo }
    }
}

fn is_over(state: State) -> bool {
    matches!(state, State::Done | State::Stopped | State::Failed)
}

/// What is shown first: whatever needs the user, then what runs, then what is paused.
fn rank(state: State) -> u8 {
    match state {
        State::NeedsApproval | State::WaitingForAnswer => 3,
        State::Running => 2,
        State::Paused => 1,
        _ => 0,
    }
}

/// All times are those since the app has started.
#[derive(Default)]
pub struct Tasks {
    all: Vec<One>,
    /// The one that is seen.
    shown: Option<String>,
    /// Those that have ended and whose card has gone, or that nobody could see. They wait for the bubble.
    over: VecDeque<One>,
    /// The one in the bubble. It can still be undone.
    told: Option<One>,
    /// Until when the bubble has this one for itself, and whether there is something new to say about it.
    free: Duration,
    again: bool,
    /// The mouse is on the card, or the keyboard.
    used: bool,
    /// Windows is locked or a game is on, so nobody sees anything.
    unseen: bool,
}

impl Tasks {
    /// The server says how a task is.
    pub fn hear(&mut self, update: TaskUpdateMessage, now: Duration) {
        // What a later server calls by another name can't be shown.
        if update.state == State::Unknown {
            return;
        }
        let (task, undo) = Task::read(update);
        let before = self.all.iter().position(|one| one.task.id == task.id);
        if task.is_over() && before.is_none_or(|at| self.all[at].is_over()) {
            return self.hear_more(task, undo);
        }
        let before = before.map(|at| self.all.remove(at));
        let same = before.as_ref().filter(|one| one.task.state == task.state).map(|one| one.since);
        self.all.push(One {
            undo,
            hidden: before.and_then(|one| one.hidden),
            since: same.unwrap_or(now),
            until: task.is_over().then_some(now + STAYS),
            silent: None,
            task,
        });
    }

    /// One that is over already. Whoever stops a task in the middle of a move hears at once that it is stopped, and what the move has changed
    /// comes when it is done. One that has ended before this app knew of it is no news any more.
    fn hear_more(&mut self, task: Task, undo: Vec<String>) {
        if let Some(one) = self.all.iter_mut().chain(&mut self.over).find(|one| one.task.id == task.id) {
            (one.task, one.undo) = (task, undo);
        } else if let Some(told) = self.told.as_mut().filter(|told| told.task.id == task.id) {
            let is_new = told.undo != undo || told.task.text != task.text || told.task.created != task.created;
            self.again |= is_new;
            (told.task, told.undo) = (task, undo);
        }
    }

    /// There is a new connection. What ended while there was none is not shown any more.
    pub fn online(&mut self, now: Duration) {
        for one in self.all.iter_mut().filter(|one| !one.is_over()) {
            one.silent = Some(now + CONFIRMED);
        }
    }

    pub fn offline(&mut self) {
        self.all.iter_mut().for_each(|one| one.silent = None);
    }

    /// The mouse or the keyboard is on the card, or not any more.
    pub fn using(&mut self, used: bool, now: Duration) {
        if self.used && !used {
            self.stay_until(now + A_MOMENT);
        }
        self.used = used;
    }

    /// Nobody sees how a task ends while Windows is locked or a game is on. So that waits until the user is back.
    pub fn unseen(&mut self, unseen: bool, now: Duration) {
        if self.unseen && !unseen {
            self.stay_until(now + STAYS);
        }
        self.unseen = unseen;
    }

    fn stay_until(&mut self, until: Duration) {
        for one in &mut self.all {
            one.until = one.until.map(|before| before.max(until));
        }
    }

    /// The user has closed the card. The task goes on.
    pub fn close(&mut self) {
        let Some(one) = self.all.iter_mut().find(|one| Some(&one.task.id) == self.shown.as_ref()) else { return };
        if one.is_over() {
            one.until = Some(Duration::ZERO);
        } else {
            one.hidden = Some((one.task.state, one.task.text.clone()));
        }
    }

    /// Whether the user can still pause it, carry it on or stop it.
    pub fn is_open(&self, id: &str) -> bool {
        self.all.iter().any(|one| one.task.id == id && !one.is_over())
    }

    /// The one that works now. "Stop everything" pauses it (7.9).
    pub fn running(&self) -> Option<&str> {
        let works = |one: &&One| matches!(one.task.state, State::Running | State::NeedsApproval);
        self.all.iter().find(works).map(|one| one.task.id.as_str())
    }

    /// The user wants it undone: the changes, the last one first, and whether it has made something that stays. Only once, so its card goes.
    pub fn undo(&mut self, id: &str) -> Option<(Vec<String>, bool)> {
        let on_card = self.all.iter().position(|one| one.task.id == id && one.is_over());
        let one = match on_card {
            Some(at) => self.all.remove(at),
            None => self.told.take_if(|one| one.task.id == id)?,
        };
        (!one.undo.is_empty()).then_some((one.undo, !one.task.created.is_empty()))
    }

    /// Nobody is signed in any more.
    pub fn forget(&mut self) {
        *self = Self { unseen: self.unseen, ..Self::default() };
    }

    /// What is seen now. Whatever was told or has happened, this comes after it. Also says what came of a task whose card goes, or that nobody
    /// could see because another one is at work.
    pub fn look(&mut self, now: Duration) -> (Option<Task>, Option<Outcome>) {
        self.all.retain(|one| one.silent.is_none_or(|until| now < until));
        // Nothing takes its place under the mouse: whoever wants to press "Undo" would press "Stop" of the next one.
        let used = self.all.iter().find(|one| self.used && one.is_over() && Some(&one.task.id) == self.shown.as_ref());
        let first = used.or_else(|| self.all.iter().max_by_key(|one| (rank(one.task.state), one.since)));
        let stays = self.used || self.unseen;
        self.shown = first
            .filter(|one| one.until.is_none_or(|until| until > Duration::ZERO && (stays || now < until)))
            .map(|one| one.task.id.clone());
        let is_shown = |one: &One| Some(&one.task.id) == self.shown.as_ref();
        // Nobody would see the bubble now. So they wait until the user is back, also if another task is open.
        if !self.unseen {
            let (mut gone, rest): (Vec<One>, Vec<One>) =
                self.all.drain(..).partition(|one| one.is_over() && !is_shown(one));
            gone.sort_by_key(|one| one.since);
            (self.all, _) = (rest, self.over.extend(gone));
        }
        let shown = self.all.iter().find(|one| is_shown(one)).map(One::seen);
        (shown, self.tell(now))
    }

    /// What the bubble says next. Each one has its time in it.
    fn tell(&mut self, now: Duration) -> Option<Outcome> {
        if self.unseen {
            return None;
        }
        if !mem::take(&mut self.again) {
            if now < self.free {
                return None;
            }
            self.told = Some(self.over.pop_front()?);
        }
        self.free = now + TELLS;
        self.told.as_ref().map(One::outcome)
    }

    /// When something changes here by itself.
    pub fn next(&self) -> Option<Duration> {
        let stays = self.used || self.unseen;
        let ends = self.all.iter().filter_map(|one| one.until).filter(|_| !stays);
        let tells = (!self.over.is_empty() && !self.unseen).then_some(self.free);
        self.all.iter().filter_map(|one| one.silent).chain(ends).chain(tells).min()
    }
}

/// What has come of undoing a task, for the bubble. `results` are those of its changes, and `made` is whether it has also made something.
pub fn undone(results: &[ActionResult], made: bool) -> String {
    let failed: Vec<&str> = results.iter().filter(|one| !one.ok).map(|one| one.summary.as_str()).collect();
    let worked = results.len() - failed.len();
    // A batch has failed as soon as one of its files is open in a program. The others are back all the same.
    let some = results.iter().any(|one| one.data.get(PUT_BACK).and_then(Value::as_u64).is_some_and(|files| files > 0));
    let mut said = match (worked, failed.as_slice()) {
        // One sentence says more than a number.
        (1, []) => vec![results[0].summary.clone()],
        (2, []) => vec!["Both changes are undone.".to_owned()],
        (_, []) => vec![format!("All {worked} changes are undone.")],
        (0, [only]) => return (*only).to_owned(),
        (0, [first, ..]) => {
            let all = if some { "Not everything could be undone." } else { "Nothing could be undone." };
            vec![all.to_owned(), (*first).to_owned()]
        }
        (_, [first, ..]) => vec![format!("{worked} of {} changes are undone.", results.len()), (*first).to_owned()],
    };
    if failed.len() > 1 {
        said.push("Everything else stands in Activity.".to_owned());
    }
    if made {
        said.push("What I have made is still there.".to_owned());
    }
    said.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::act::results::{With, done, not};
    use beckon_protocol::protocol::ResultCode;
    use serde_json::json;

    fn at(seconds: u64) -> Duration {
        Duration::from_secs(seconds)
    }

    /// Three steps, and the second one runs.
    fn update(id: &str, state: &str, more: Value) -> TaskUpdateMessage {
        let mut message = json!({
            "id": "m", "v": 1, "ts": "2027-01-01T10:00:00.000Z", "task_id": id, "title": "December invoices", "state": state, "current_step": 2,
            "steps": [
                { "number": 1, "label": "Found 6 invoices in Downloads", "state": "done" },
                { "number": 2, "label": "Building the Excel sheet", "state": "running" },
                { "number": 3, "label": "Drafting the email", "state": "waiting" },
            ],
        });
        for (key, value) in more.as_object().unwrap() {
            message[key] = value.clone();
        }
        serde_json::from_value(message).unwrap()
    }

    fn sheet() -> Value {
        json!({ "text": "Done. 6 invoices filed, sheet saved.", "created": [{ "ref": "f_7", "name": "December.xlsx", "is_folder": false }], "undo_ids": ["u_2_x", "u_1_x"] })
    }

    /// Which one is seen, and how it is.
    fn seen(tasks: &mut Tasks, now: u64) -> Option<(String, State)> {
        tasks.look(at(now)).0.map(|task| (task.id, task.state))
    }

    fn is(id: &str, state: State) -> Option<(String, State)> {
        Some((id.to_owned(), state))
    }

    #[test]
    fn one_sees_what_needs_the_user_then_what_runs_then_what_is_paused() {
        let mut tasks = Tasks::default();
        assert_eq!((tasks.look(at(0)), tasks.next()), ((None, None), None));
        tasks.hear(update("a", "paused", json!({})), at(1));
        tasks.hear(update("b", "paused", json!({})), at(2));
        assert_eq!(seen(&mut tasks, 2), is("b", State::Paused), "the last one");
        // The server says again how the first one is. That makes it no newer.
        tasks.hear(update("a", "paused", json!({})), at(3));
        assert_eq!(seen(&mut tasks, 3), is("b", State::Paused));
        for state in ["running", "needs_approval", "waiting_for_answer"] {
            tasks.hear(update("c", state, json!({})), at(4));
            assert_eq!(seen(&mut tasks, 4).unwrap().0, "c", "{state}");
        }
        tasks.hear(update("d", "running", json!({})), at(5));
        assert_eq!(seen(&mut tasks, 5).unwrap().0, "c", "a question does not vanish behind one that runs");
        tasks.hear(update("c", "running", json!({})), at(6));
        assert_eq!(seen(&mut tasks, 6), is("c", State::Running));
        assert_eq!(tasks.next(), None, "nothing happens by itself");
    }

    #[test]
    fn one_that_has_ended_stays_for_five_seconds_and_leaves_a_bubble() {
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.look(at(0));
        tasks.hear(update("a", "done", sheet()), at(10));
        let (task, outcome) = tasks.look(at(10));
        let task = task.unwrap();
        assert_eq!((task.state, task.can_undo, task.created.len(), outcome), (State::Done, true, 1, None));
        assert_eq!(tasks.next(), Some(at(15)));
        // The server says it once more, for example after a short break of the connection.
        tasks.hear(update("a", "done", sheet()), at(14));
        assert_eq!(seen(&mut tasks, 14), is("a", State::Done));
        let (task, outcome) = tasks.look(at(15));
        assert_eq!((task, tasks.next()), (None, None));
        let outcome = outcome.unwrap();
        assert_eq!(outcome.text, "Done. 6 invoices filed, sheet saved.");
        assert_eq!((outcome.open.unwrap().r#ref.as_str(), outcome.can_undo), ("f_7", true));
        tasks.hear(update("a", "done", sheet()), at(16));
        assert_eq!(tasks.look(at(16)), (None, None), "and it does not come back");
        assert_eq!(tasks.undo("other"), None);
        assert_eq!(tasks.undo("a"), Some((vec!["u_2_x".to_owned(), "u_1_x".to_owned()], true)));
        assert_eq!(tasks.undo("a"), None, "once is enough");
    }

    #[test]
    fn without_a_word_of_the_server_the_bubble_still_says_how_it_ended() {
        for (state, text) in [
            ("done", "December invoices: done."),
            ("stopped", "December invoices: stopped."),
            ("failed", "December invoices: this did not work."),
        ] {
            let mut tasks = Tasks::default();
            tasks.hear(update("a", "running", json!({})), at(0));
            tasks.hear(update("a", state, json!({ "text": "  " })), at(1));
            let outcome = tasks.look(at(6)).1.unwrap();
            assert_eq!((outcome.text.as_str(), outcome.open, outcome.can_undo), (text, None, false));
            assert_eq!(tasks.undo("a"), None, "there is nothing to undo");
        }
    }

    #[test]
    fn it_stays_while_the_mouse_is_on_it_or_windows_is_locked() {
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.look(at(0));
        tasks.hear(update("a", "done", sheet()), at(1));
        tasks.look(at(1));
        tasks.using(true, at(2));
        assert_eq!((seen(&mut tasks, 60), tasks.next()), (is("a", State::Done), None));
        // Another one begins. Its buttons may not come under the mouse.
        tasks.hear(update("b", "running", json!({})), at(61));
        assert_eq!(seen(&mut tasks, 61), is("a", State::Done));
        tasks.using(false, at(62));
        let (task, outcome) = tasks.look(at(62));
        assert_eq!((task.unwrap().id.as_str(), outcome.unwrap().id.as_str()), ("b", "a"));

        tasks.unseen(true, at(70));
        tasks.hear(update("b", "done", sheet()), at(71));
        assert_eq!((seen(&mut tasks, 900), tasks.next()), (is("b", State::Done), None), "nobody is there");
        tasks.unseen(false, at(1_000));
        assert_eq!((seen(&mut tasks, 1_004), tasks.next()), (is("b", State::Done), Some(at(1_005))));
        tasks.using(true, at(1_004));
        tasks.using(false, at(1_004));
        assert_eq!(seen(&mut tasks, 1_005), is("b", State::Done), "a moment after the mouse has left");
        assert!(tasks.look(at(1_006)).1.is_some());
    }

    #[test]
    fn one_that_ends_behind_another_one_goes_into_the_bubble_at_once() {
        let mut tasks = Tasks::default();
        tasks.hear(update("old", "paused", json!({})), at(0));
        tasks.hear(update("a", "running", json!({})), at(1));
        tasks.look(at(1));
        tasks.hear(update("a", "failed", json!({ "text": "The file is open in Excel." })), at(2));
        let (task, outcome) = tasks.look(at(2));
        assert_eq!((task.unwrap().id.as_str(), outcome.unwrap().text.as_str()), ("old", "The file is open in Excel."));
    }

    /// Whoever presses Stop in the middle of a move hears "stopped" at once, and once more when the move is over.
    #[test]
    fn what_still_came_to_its_end_after_a_stop_can_be_undone_too() {
        let stopped = || update("a", "stopped", json!({ "text": "Stopped." }));
        let late = || update("a", "stopped", json!({ "text": "Stopped. 6 files were moved.", "undo_ids": ["u_3_x"] }));
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.hear(stopped(), at(1));
        assert!(!tasks.look(at(1)).0.unwrap().can_undo);
        tasks.hear(late(), at(3));
        let task = tasks.look(at(3)).0.unwrap();
        assert_eq!((task.can_undo, task.text.as_deref()), (true, Some("Stopped. 6 files were moved.")));
        assert_eq!(tasks.next(), Some(at(6)), "it does not stay longer for that");
        assert!(tasks.look(at(6)).1.unwrap().can_undo);

        // A large move takes longer than the card stays. Then the bubble has to say it.
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.hear(stopped(), at(1));
        assert!(!tasks.look(at(6)).1.unwrap().can_undo);
        tasks.hear(late(), at(60));
        let (task, outcome) = tasks.look(at(60));
        let outcome = outcome.unwrap();
        assert_eq!((task, outcome.can_undo, outcome.text.as_str()), (None, true, "Stopped. 6 files were moved."));
        // What says nothing new brings no bubble back.
        tasks.hear(late(), at(61));
        assert_eq!(tasks.look(at(61)), (None, None));
        assert_eq!(tasks.undo("a"), Some((vec!["u_3_x".to_owned()], false)));
        tasks.hear(late(), at(62));
        assert_eq!(tasks.look(at(62)), (None, None), "it is undone");
    }

    #[test]
    fn while_windows_is_locked_nothing_that_ends_is_told_to_nobody() {
        let mut tasks = Tasks::default();
        tasks.hear(update("waits", "waiting_for_answer", json!({})), at(0));
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.look(at(0));
        tasks.unseen(true, at(1));
        tasks.hear(update("a", "done", json!({ "text": "The first one." })), at(2));
        assert_eq!(tasks.look(at(2)).1, None, "another one is open, and still nobody is there");
        tasks.hear(update("b", "running", json!({})), at(3));
        tasks.hear(update("b", "done", json!({ "text": "The second one." })), at(4));
        assert_eq!((tasks.look(at(900)).1, tasks.next()), (None, None));
        tasks.unseen(false, at(1_000));
        // Both are told, one after the other, and each has its time.
        let (task, first) = tasks.look(at(1_000));
        assert_eq!((task.unwrap().id.as_str(), first.unwrap().text.as_str()), ("waits", "The first one."));
        assert_eq!(tasks.look(at(1_010)).1, None);
        let next = tasks.next().unwrap();
        assert!(next > at(1_010) && next <= at(1_020), "{next:?}");
        assert_eq!(tasks.look(next).1.unwrap().text, "The second one.");
        assert_eq!((tasks.look(at(2_000)).1, tasks.next()), (None, None));
    }

    #[test]
    fn what_ended_before_this_app_knew_of_it_is_not_shown() {
        let mut tasks = Tasks::default();
        for state in ["done", "stopped", "failed", "of_a_later_version"] {
            tasks.hear(update("a", state, sheet()), at(1));
            assert_eq!(tasks.look(at(1)), (None, None), "{state}");
        }
        tasks.hear(update("a", "running", json!({})), at(2));
        tasks.hear(update("a", "of_a_later_version", json!({})), at(3));
        assert_eq!(seen(&mut tasks, 3), is("a", State::Running));
    }

    #[test]
    fn after_a_new_connection_only_what_the_server_still_knows_stays() {
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.hear(update("b", "paused", json!({})), at(0));
        tasks.offline();
        assert_eq!((seen(&mut tasks, 500), tasks.next()), (is("a", State::Running), None), "it waits");
        tasks.online(at(500));
        assert_eq!(tasks.next(), Some(at(515)));
        tasks.hear(update("b", "paused", json!({})), at(501));
        assert_eq!(seen(&mut tasks, 502), is("a", State::Running));
        assert_eq!(seen(&mut tasks, 515), is("b", State::Paused));
        assert_eq!(tasks.next(), None);
    }

    #[test]
    fn a_closed_card_comes_back_when_the_user_is_needed_or_the_task_ends() {
        let mut tasks = Tasks::default();
        let closed = |tasks: &mut Tasks, now| tasks.look(at(now)).0.unwrap().closed;
        tasks.close();
        tasks.hear(update("a", "running", json!({})), at(0));
        assert!(!closed(&mut tasks, 0));
        tasks.close();
        tasks.hear(update("a", "running", json!({ "current_step": 3 })), at(1));
        assert!(closed(&mut tasks, 1), "the task goes on, and the main window shows it");
        for state in ["needs_approval", "paused"] {
            tasks.hear(update("a", state, json!({ "text": "Why" })), at(2));
            assert!(!closed(&mut tasks, 2), "{state}");
            tasks.hear(update("a", "running", json!({})), at(3));
            assert!(closed(&mut tasks, 3), "and after it, the card is as the user has left it");
        }
        tasks.hear(update("a", "waiting_for_answer", json!({ "text": "Which folder?" })), at(4));
        assert!(!closed(&mut tasks, 4));
        tasks.close();
        tasks.hear(update("a", "waiting_for_answer", json!({ "text": "Which folder?" })), at(5));
        assert!(closed(&mut tasks, 5));
        tasks.hear(update("a", "waiting_for_answer", json!({ "text": "Which year?" })), at(6));
        assert!(!closed(&mut tasks, 6), "this is another question");
        tasks.close();
        tasks.hear(update("a", "done", sheet()), at(7));
        assert!(!closed(&mut tasks, 7));
        // Whoever closes the card of one that has ended has read it. The bubble stays for what can be done with it.
        tasks.close();
        let (task, outcome) = tasks.look(at(7));
        assert!(task.is_none() && outcome.is_some());
    }

    #[test]
    fn stop_everything_finds_the_one_that_works_and_buttons_only_what_is_open() {
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "paused", json!({})), at(0));
        tasks.hear(update("b", "waiting_for_answer", json!({})), at(0));
        assert_eq!(tasks.running(), None);
        for state in ["running", "needs_approval"] {
            tasks.hear(update("c", state, json!({})), at(1));
            assert_eq!(tasks.running(), Some("c"));
        }
        assert!(tasks.is_open("a") && tasks.is_open("c") && !tasks.is_open("d"));
        tasks.hear(update("c", "stopped", json!({})), at(2));
        assert!(tasks.running().is_none() && !tasks.is_open("c"));
        assert_eq!(tasks.undo("a"), None, "only what has ended can be undone");
        tasks.hear(update("e", "running", json!({})), at(3));
        tasks.unseen(true, at(3));
        tasks.forget();
        assert_eq!((tasks.look(at(3)), tasks.next(), tasks.running()), ((None, None), None, None));
        assert!(tasks.unseen, "that is not the user's");
    }

    #[test]
    fn undo_takes_the_card_away() {
        let mut tasks = Tasks::default();
        tasks.hear(update("a", "running", json!({})), at(0));
        tasks.hear(update("a", "stopped", sheet()), at(1));
        tasks.look(at(1));
        assert!(tasks.undo("a").is_some());
        assert_eq!(tasks.look(at(1)), (None, None), "what came of it is said by whoever does it");
    }

    #[test]
    fn the_step_is_known_also_if_nobody_names_it_and_nothing_strange_gets_onto_the_card() {
        let step = |more: Value| {
            let mut tasks = Tasks::default();
            tasks.hear(update("a", "running", more), at(0));
            tasks.look(at(0)).0.unwrap()
        };
        assert_eq!(step(json!({})).current, 2);
        for nothing in [json!(null), json!(0), json!(9), json!(-1)] {
            assert_eq!(step(json!({ "current_step": nothing })).current, 2, "{nothing}");
        }
        assert_eq!(step(json!({ "steps": [], "current_step": 1 })).current, 0, "there is no plan yet");
        let all = json!([{ "number": 1, "label": "Read it", "state": "done" }, { "number": 2, "label": "x", "state": "skipped" }]);
        assert_eq!(step(json!({ "steps": all, "current_step": null })).current, 2);
        let strange = step(
            json!({ "title": "bill \u{202e}fdp.exe", "text": "One\r\ntwo\u{7}", "steps": [{ "number": 1, "label": "a\u{202e}b", "state": "of_a_later_version" }] }),
        );
        assert_eq!((strange.title.as_str(), strange.text.as_deref()), ("bill fdp.exe", Some("One\ntwo")));
        assert_eq!((strange.steps[0].label.as_str(), strange.steps[0].state), ("ab", TaskStepState::Waiting));
        // What can't be written for the pages would keep everything else from them too.
        assert!(serde_json::to_value(&strange).is_ok());
    }

    /// The same names as in `bridge.ts`.
    #[test]
    fn the_pages_get_what_they_know() {
        let mut tasks = Tasks::default();
        let sheet = json!([{ "ref": "f_7", "name": "December.xlsx", "is_folder": false }]);
        let steps = json!([{ "number": 1, "label": "Reading the totals", "state": "running" }]);
        let more = json!({ "text": "Which year?", "created": sheet, "steps": steps, "current_step": 1 });
        tasks.hear(update("a", "waiting_for_answer", more), at(1));
        assert_eq!(
            serde_json::to_value(tasks.look(at(1)).0).unwrap(),
            json!({
                "id": "a", "title": "December invoices", "steps": steps, "current": 1,
                "state": "waiting_for_answer", "text": "Which year?", "created": sheet, "can_undo": false, "closed": false,
            })
        );
        tasks.hear(update("a", "done", json!({ "text": "Done.", "created": sheet })), at(2));
        assert_eq!(
            serde_json::to_value(tasks.look(at(7)).1).unwrap(),
            json!({ "id": "a", "text": "Done.", "open": sheet[0], "can_undo": false })
        );
    }

    #[test]
    fn the_bubble_says_what_was_undone_and_what_was_not() {
        let back = |name: &str| done(format!("{name} is back in Downloads."));
        let fails = |name: &str| not(ResultCode::Failed, format!("{name} could not be put back now."));
        // One file of a batch is open in Excel, and the others went back.
        let partly = |name: &str| fails(name).with(PUT_BACK, 2);
        for (results, made, said) in [
            (vec![back("a.pdf")], false, "a.pdf is back in Downloads."),
            (vec![back("a.pdf"), back("b.pdf")], false, "Both changes are undone."),
            (
                vec![back("a.pdf"), back("b.pdf"), back("c.pdf")],
                true,
                "All 3 changes are undone. What I have made is still there.",
            ),
            (vec![fails("a.pdf")], true, "a.pdf could not be put back now."),
            (
                vec![back("a.pdf"), fails("b.pdf"), back("c.pdf")],
                false,
                "2 of 3 changes are undone. b.pdf could not be put back now.",
            ),
            (
                vec![fails("a.pdf"), fails("b.pdf")],
                false,
                "Nothing could be undone. a.pdf could not be put back now. Everything else stands in Activity.",
            ),
            (
                vec![fails("a.pdf"), partly("b.pdf")],
                true,
                "Not everything could be undone. a.pdf could not be put back now. Everything else stands in Activity. What I have made is still there.",
            ),
        ] {
            assert_eq!(undone(&results, made), said);
        }
    }
}
