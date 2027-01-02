//! When nothing comes by itself (spec 13.6, 13.8): the quiet hours of every day.

/// Minutes in a day.
const DAY: u16 = 24 * 60;

/// A time of the day, in minutes since midnight. The user types it, or a field for times does.
fn minutes(text: &str) -> Option<u16> {
    let (hour, minute) = text.trim().split_once(':')?;
    let (hour, minute) = (hour.parse::<u16>().ok()?, minute.parse::<u16>().ok()?);
    (hour < 24 && minute < 60).then_some(hour * 60 + minute)
}

/// The same time, as it is written everywhere: "09:30".
pub fn clock(text: &str) -> Option<String> {
    minutes(text).map(|at| format!("{:02}:{:02}", at / 60, at % 60))
}

/// From one time of the day until another one, mostly over midnight.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hours {
    from: u16,
    to: u16,
}

impl Hours {
    /// Nothing if one of them is no time. If both are the same, nobody means the whole day.
    pub fn new(from: &str, to: &str) -> Option<Self> {
        let (from, to) = (minutes(from)?, minutes(to)?);
        (from != to).then_some(Self { from, to })
    }

    /// `at` is how many minutes have passed since midnight by the clock of the user.
    pub fn hold(self, at: u16) -> bool {
        let at = at % DAY;
        if self.from < self.to { (self.from..self.to).contains(&at) } else { at >= self.from || at < self.to }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn they_go_over_midnight_and_end_in_time() {
        let night = Hours::new("22:00", "08:00").unwrap();
        for (at, is_quiet) in [(21 * 60 + 59, false), (22 * 60, true), (0, true), (7 * 60 + 59, true), (8 * 60, false)]
        {
            assert_eq!(night.hold(at), is_quiet, "{at}");
        }
        let lunch = Hours::new("13:00", "14:30").unwrap();
        assert!(lunch.hold(13 * 60) && !lunch.hold(14 * 60 + 30) && !lunch.hold(0));
    }

    #[test]
    fn what_is_no_time_is_none() {
        assert_eq!(clock("7:05").as_deref(), Some("07:05"));
        for text in ["", "7", "24:00", "12:60", "-1:00", "noon", "12:00:00"] {
            assert_eq!(clock(text), None, "{text}");
        }
        assert_eq!(Hours::new("22:00", "22:00"), None);
        assert_eq!(Hours::new("22:00", ""), None);
    }
}
