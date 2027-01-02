//! What the page "Activity" shows (spec 10.4, 13.4). The server keeps the list, and only this PC knows what can still be undone. The
//! newest lines are kept here too, for when there is no connection (13.9).

use beckon_protocol::protocol::{ActivityItem, ActivityPage};
use serde::Serialize;

use super::{undo::UndoLog, when::FileTime};
use crate::settings::Settings;

pub(crate) const KEY: &str = "activity";

#[derive(Clone, Serialize)]
pub struct Line {
    #[serde(flatten)]
    pub item: ActivityItem,
    pub can_undo: bool,
}

#[derive(Clone, Serialize)]
pub struct Lines {
    pub items: Vec<Line>,
    /// There are older ones.
    pub more: bool,
    /// There is no connection, so this is what was there the last time.
    pub old: bool,
}

pub fn line(settings: &Settings, item: ActivityItem, now: FileTime) -> Line {
    let can_undo = item.undo_id.as_ref().is_some_and(|id| UndoLog::new(settings.clone()).open(now).contains(id));
    Line { item, can_undo }
}

/// What the server has sent. The newest ones are kept.
pub fn lines(settings: &Settings, page: ActivityPage, newest: bool, now: FileTime) -> Lines {
    if newest && let Ok(text) = serde_json::to_string(&page) {
        settings.set(KEY, &text);
    }
    with_undo(settings, page, false, now)
}

/// What was kept the last time.
pub fn kept(settings: &Settings, now: FileTime) -> Option<Lines> {
    let page: ActivityPage = serde_json::from_str(&settings.get(KEY)?).ok()?;
    // Older ones than these cannot be fetched now.
    Some(with_undo(settings, ActivityPage { more: false, ..page }, true, now))
}

/// The user has emptied the page. What can be undone is not part of it.
pub fn forget(settings: &Settings) {
    settings.remove(KEY);
}

fn with_undo(settings: &Settings, page: ActivityPage, old: bool, now: FileTime) -> Lines {
    let open = UndoLog::new(settings.clone()).open(now);
    let line = |item: ActivityItem| {
        let can_undo = item.undo_id.as_ref().is_some_and(|id| open.contains(id));
        Line { item, can_undo }
    };
    Lines { items: page.items.into_iter().map(line).collect(), more: page.more, old }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::act::pc::{Item, Moved};

    #[test]
    fn only_what_this_pc_can_still_undo_has_the_button_and_the_newest_stay() {
        let settings = Settings::in_memory();
        assert!(kept(&settings, 1).is_none());
        let now =
            Item { path: "b".into(), folder: false, size: 1, changed: 1, created: 1, identity: None, cloud: false };
        let id = UndoLog::new(settings.clone()).add("", &[Moved { from: "a".into(), now }], 1).unwrap();
        let item = |number: i64, undo: Option<&str>| serde_json::json!({ "activity_id": number, "at": "2026-12-28T10:00:00.000Z", "source": "voice", "action": "files.move_rename", "summary": "Moved.", "code": "done", "undo_id": undo });
        let page = serde_json::json!({ "items": [item(3, Some(&id)), item(2, Some("u_1_elsewhere")), item(1, None)], "more": true });
        let page: ActivityPage = serde_json::from_value(page).unwrap();
        let shown = lines(&settings, page.clone(), true, 2);
        assert_eq!(shown.items.iter().map(|line| line.can_undo).collect::<Vec<_>>(), [true, false, false]);
        assert!(shown.more && !shown.old);
        assert!(line(&settings, page.items[0].clone(), 2).can_undo);
        // An older page does not take the place of the newest one.
        lines(&settings, ActivityPage { items: Vec::new(), more: false }, false, 2);
        let without = kept(&settings, 2).unwrap();
        assert_eq!((without.items.len(), without.more, without.old), (3, false, true));
        assert_eq!(serde_json::to_value(&without.items[0]).unwrap()["summary"], "Moved.");
    }
}
