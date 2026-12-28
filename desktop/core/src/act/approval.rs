//! What the user has to approve, and what they have allowed for good (spec 10.4).
//!
//! The rules are few, and nothing gets around them: an everyday action simply happens. A risky one asks, unless the user has always
//! allowed its kind and no text from outside is in play. A dangerous one asks every time.

use std::time::Duration;

use beckon_protocol::actions::ActionTier;
use serde::{Deserialize, Serialize};

/// So long a question waits for an answer. No answer is a no.
pub const WAITS: Duration = Duration::from_secs(120);

/// A kind of action that the user can always allow.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Move,
    Recycle,
    Power,
}

impl Kind {
    pub const ALL: [Self; 3] = [Self::Move, Self::Recycle, Self::Power];

    /// How it is saved.
    pub fn key(self) -> &'static str {
        match self {
            Self::Move => "move",
            Self::Recycle => "recycle",
            Self::Power => "power",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.key() == key)
    }

    /// What it covers, for the card and the settings.
    pub fn covers(self) -> &'static str {
        match self {
            Self::Move => "Moving and renaming files",
            Self::Recycle => "Sending files to the Recycle Bin",
            Self::Power => "Shutting down and restarting the PC",
        }
    }
}

/// What has to happen before an action.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Needs {
    Nothing,
    /// `may_always`: the kind that "Always allow" would cover, if it may be offered.
    Approval {
        may_always: Option<Kind>,
    },
}

/// Why the user is asked although they have always allowed it, or although the action is harmless by itself.
pub const OUTSIDE: &str = "Text from outside was read in this conversation, so this is asked every time.";

/// Decides whether the user is asked. `allowed` is what they have always allowed, `outside` whether text from a page, a file, the
/// screen or the clipboard is in play, and `must_ask` whether something else demands it.
pub fn needs(tier: ActionTier, kind: Option<Kind>, allowed: &[Kind], outside: bool, must_ask: bool) -> Needs {
    match tier {
        ActionTier::Dangerous => Needs::Approval { may_always: None },
        ActionTier::Risky if outside || must_ask => Needs::Approval { may_always: None },
        ActionTier::Risky => match kind {
            Some(kind) if allowed.contains(&kind) => Needs::Nothing,
            kind => Needs::Approval { may_always: kind },
        },
        ActionTier::Everyday if must_ask => Needs::Approval { may_always: None },
        ActionTier::Everyday => Needs::Nothing,
    }
}

/// The card that the user sees (16.2, 16.5).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Question {
    pub id: String,
    /// One line in plain words: "Move 6 invoices from Downloads into Documents\Invoices?"
    pub text: String,
    /// Everything that it is about.
    pub details: Vec<String>,
    /// What "Always allow" would cover. Missing if it is not offered.
    pub always: Option<&'static str>,
    /// Why it is asked in any case, or what to know about it.
    pub note: Option<String>,
    /// Opening a program is more than moving a file.
    pub dangerous: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Answer {
    Once,
    Always,
    Cancel,
}

#[cfg(test)]
mod tests {
    use super::*;
    use ActionTier::{Dangerous, Everyday, Risky};

    #[test]
    fn who_is_asked_and_whether_it_may_be_allowed_for_good() {
        let asks = |may_always| Needs::Approval { may_always };
        let always = [Kind::Move];
        for (what, tier, kind, allowed, outside, must_ask, expected) in [
            ("an everyday action", Everyday, None, &[][..], false, false, Needs::Nothing),
            ("the same after a page was read", Everyday, None, &[], true, false, Needs::Nothing),
            ("an address that a page has named", Everyday, None, &[], true, true, asks(None)),
            ("moving files", Risky, Some(Kind::Move), &[], false, false, asks(Some(Kind::Move))),
            ("always allowed", Risky, Some(Kind::Move), &always, false, false, Needs::Nothing),
            ("another kind was allowed", Risky, Some(Kind::Recycle), &always, false, false, asks(Some(Kind::Recycle))),
            ("allowed, but a page was read", Risky, Some(Kind::Move), &always, true, false, asks(None)),
            ("a program", Dangerous, None, &always, false, false, asks(None)),
            (
                "a program is never of a kind that was allowed",
                Dangerous,
                Some(Kind::Move),
                &always,
                false,
                false,
                asks(None),
            ),
        ] {
            assert_eq!(needs(tier, kind, allowed, outside, must_ask), expected, "{what}");
        }
    }

    #[test]
    fn every_kind_is_saved_under_a_name_of_its_own() {
        for kind in Kind::ALL {
            assert_eq!(Kind::from_key(kind.key()), Some(kind));
        }
        assert_eq!(Kind::from_key("open_programs"), None);
    }
}
