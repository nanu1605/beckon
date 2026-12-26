//! Tells a tap on the Talk shortcut from a hold (spec 7.9). A tap opens the quick bar, and a hold is push-to-talk.

use std::time::{Duration, Instant};

/// From this long on, a press is a hold.
pub const HOLD: Duration = Duration::from_millis(300);

/// What the user did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Press {
    Tap,
    /// Push-to-talk begins.
    HoldBegins,
    HoldEnds,
}

/// Follows one shortcut. Windows reports only "down" and "up", and the up can come a little late when the app is busy.
#[derive(Debug, Default)]
pub struct Presses {
    down_since: Option<Instant>,
    holding: bool,
}

impl Presses {
    pub fn down(&mut self, now: Instant) {
        if self.down_since.is_none() {
            self.down_since = Some(now);
        }
    }

    /// To be called [`HOLD`] after the key went down, with what the keyboard says at that moment. So a late "up" cannot
    /// turn a tap into a hold.
    pub fn check(&mut self, now: Instant, still_down: bool) -> Option<Press> {
        let since = self.down_since?;
        if self.holding || !still_down || now.duration_since(since) < HOLD {
            return None;
        }
        self.holding = true;
        Some(Press::HoldBegins)
    }

    pub fn up(&mut self) -> Option<Press> {
        self.down_since.take()?;
        Some(if std::mem::take(&mut self.holding) { Press::HoldEnds } else { Press::Tap })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    #[test]
    fn a_short_press_is_a_tap() {
        let (mut presses, start) = (Presses::default(), Instant::now());
        presses.down(start);
        assert_eq!(presses.up(), Some(Press::Tap));
        assert_eq!(presses.check(start + ms(300), false), None);
    }

    #[test]
    fn a_long_press_is_push_to_talk_from_beginning_to_end() {
        let (mut presses, start) = (Presses::default(), Instant::now());
        presses.down(start);
        assert_eq!(presses.check(start + ms(300), true), Some(Press::HoldBegins));
        assert_eq!(presses.check(start + ms(400), true), None, "it begins only once");
        assert_eq!(presses.up(), Some(Press::HoldEnds));
        assert_eq!(presses.up(), None);
    }

    #[test]
    fn an_up_that_comes_late_is_still_a_tap() {
        let (mut presses, start) = (Presses::default(), Instant::now());
        presses.down(start);
        assert_eq!(
            presses.check(start + ms(300), false),
            None,
            "the key was already up, although Windows has not said so"
        );
        assert_eq!(presses.up(), Some(Press::Tap));
    }

    #[test]
    fn a_second_down_without_an_up_changes_nothing() {
        let (mut presses, start) = (Presses::default(), Instant::now());
        presses.down(start);
        presses.down(start + ms(250));
        assert_eq!(presses.check(start + ms(300), true), Some(Press::HoldBegins));
    }
}
