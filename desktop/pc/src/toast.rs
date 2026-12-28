//! Notifications of Windows, for reminders and timers (action 30).

/// A notification with two buttons, "Done" and "Snooze".
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    /// The id of the reminder. A second one with the same id takes the place of the first.
    pub id: String,
    pub title: String,
    pub text: String,
    /// Without a sound, because the assistant speaks at the same moment.
    pub silent: bool,
}

/// What the user has clicked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Click {
    Done,
    Snooze,
    /// The notification itself.
    Open,
}
