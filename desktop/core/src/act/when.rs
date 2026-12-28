//! Days and times as the user means them: "yesterday", "last week", "2026-12-01..2026-12-07" (spec 10.3, action 13). Everything
//! is counted on the user's own calendar, and only the PC knows how far that is from UTC.

/// 100 nanoseconds since 1601, as Windows keeps the times of files.
pub type FileTime = i64;

const SECOND: i64 = 10_000_000;
const DAY: i64 = 86_400;
/// From 1601 to 1970, in seconds.
const UNTIL_1970: i64 = 11_644_473_600;

pub fn from_unix(seconds: i64) -> FileTime {
    (seconds + UNTIL_1970) * SECOND
}

pub fn to_unix(time: FileTime) -> i64 {
    time.div_euclid(SECOND) - UNTIL_1970
}

/// A day of the calendar.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Date {
    pub year: i64,
    pub month: i64,
    pub day: i64,
}

impl Date {
    /// The clock of Windows begins here, so nothing is older.
    const FIRST: Self = Self { year: 1601, month: 1, day: 1 };

    /// Days since 1970, after Howard Hinnant's "chrono-compatible low-level date algorithms".
    fn number(self) -> i64 {
        let year = self.year - i64::from(self.month <= 2);
        let era = year.div_euclid(400);
        let of_era = year - era * 400;
        let of_year = (153 * (self.month + if self.month > 2 { -3 } else { 9 }) + 2) / 5 + self.day - 1;
        era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
    }

    fn from_number(days: i64) -> Self {
        let shifted = days + 719_468;
        let era = shifted.div_euclid(146_097);
        let of_era = shifted - era * 146_097;
        let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
        let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
        let month = (5 * of_year + 2) / 153;
        let day = of_year - (153 * month + 2) / 5 + 1;
        let month = if month < 10 { month + 3 } else { month - 9 };
        Self { year: year_of_era + era * 400 + i64::from(month <= 2), month, day }
    }

    fn plus(self, days: i64) -> Self {
        Self::from_number(self.number() + days)
    }

    /// 0 is Monday.
    fn weekday(self) -> i64 {
        (self.number() + 3).rem_euclid(7)
    }

    /// `2026-12-24`. A day that does not exist is none.
    fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split('-');
        let mut next = |digits: usize| {
            parts.next().filter(|part| part.len() == digits && part.bytes().all(|b| b.is_ascii_digit()))?.parse().ok()
        };
        let date = Self { year: next(4)?, month: next(2)?, day: next(2)? };
        (parts.next().is_none() && date.year >= 1601 && Self::from_number(date.number()) == date).then_some(date)
    }
}

/// What the PC's clock says to its user.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Local {
    pub date: Date,
    /// Since midnight.
    pub seconds: i64,
}

impl Local {
    /// `offset` is how far the user's clock is ahead of UTC at that time, in seconds.
    pub fn at(time: FileTime, offset: i64) -> Self {
        let seconds = to_unix(time) + offset;
        Self { date: Date::from_number(seconds.div_euclid(DAY)), seconds: seconds.rem_euclid(DAY) }
    }

    /// For the model and the user: `2026-12-24 17:05`.
    pub fn written(self) -> String {
        let Date { year, month, day } = self.date;
        format!("{year:04}-{month:02}-{day:02} {:02}:{:02}", self.seconds / 3_600, self.seconds / 60 % 60)
    }

    /// As people say it: `9:30 PM`.
    pub fn clock(self) -> String {
        let (hours, minutes) = (self.seconds / 3_600, self.seconds / 60 % 60);
        let twelve = if hours % 12 == 0 { 12 } else { hours % 12 };
        format!("{twelve}:{minutes:02} {}", if hours < 12 { "AM" } else { "PM" })
    }

    /// For an email: `Mon, 28 Dec 2026 12:00:00 +0530`. `offset` is the same as in `at`.
    pub fn for_mail(self, offset: i64) -> String {
        const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
        const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        let named = |names: &[&'static str], at: i64| {
            usize::try_from(at).ok().and_then(|at| names.get(at).copied()).unwrap_or_default()
        };
        let Date { year, month, day } = self.date;
        let (hours, minutes, seconds) = (self.seconds / 3_600, self.seconds / 60 % 60, self.seconds % 60);
        let sign = if offset < 0 { '-' } else { '+' };
        let (ahead, minutes_ahead) = (offset.abs() / 3_600, offset.abs() / 60 % 60);
        format!(
            "{}, {day:02} {} {year:04} {hours:02}:{minutes:02}:{seconds:02} {sign}{ahead:02}{minutes_ahead:02}",
            named(&DAYS, self.date.weekday()),
            named(&MONTHS, month - 1)
        )
    }

    /// For the name of a file: `2026-12-24 at 17.05.09`.
    pub fn for_a_name(self) -> String {
        let Date { year, month, day } = self.date;
        let (hours, minutes, seconds) = (self.seconds / 3_600, self.seconds / 60 % 60, self.seconds % 60);
        format!("{year:04}-{month:02}-{day:02} at {hours:02}.{minutes:02}.{seconds:02}")
    }
}

/// From the first day to the last one, both of them whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Days {
    pub first: Date,
    pub last: Date,
}

impl Days {
    /// What the user can say, as the model passes it on. Nothing if it is no time that this can read.
    pub fn parse(said: &str, today: Date) -> Option<Self> {
        let said = said.trim().to_lowercase().replace('_', " ");
        // "2026-12-01 to 2026-12-07" is written as often as the form that the action list asks for.
        let said = [" to ", " till ", " until ", " - "].iter().fold(said, |said, word| said.replacen(word, "..", 1));
        if let Some((from, to)) = said.split_once("..") {
            let (from, to) = (from.trim(), to.trim());
            // An open end is as far as it goes.
            let first = if from.is_empty() { Date::FIRST } else { Self::one(from, today)?.first };
            let last = if to.is_empty() { today } else { Self::one(to, today)?.last };
            return (first <= last).then_some(Self { first, last });
        }
        Self::one(&said, today)
    }

    fn one(said: &str, today: Date) -> Option<Self> {
        let day = |date: Date| Self { first: date, last: date };
        let monday = today.plus(-today.weekday());
        let month = |year: i64, month: i64| {
            let next = if month == 12 {
                Date { year: year + 1, month: 1, day: 1 }
            } else {
                Date { year, month: month + 1, day: 1 }
            };
            Self { first: Date { year, month, day: 1 }, last: next.plus(-1) }
        };
        let year = |year: i64| Self { first: Date { year, month: 1, day: 1 }, last: Date { year, month: 12, day: 31 } };
        Some(match said {
            "today" => day(today),
            "yesterday" => day(today.plus(-1)),
            "day before yesterday" => day(today.plus(-2)),
            "this week" => Self { first: monday, last: monday.plus(6) },
            "last week" => Self { first: monday.plus(-7), last: monday.plus(-1) },
            "this month" => month(today.year, today.month),
            "last month" if today.month == 1 => month(today.year - 1, 12),
            "last month" => month(today.year, today.month - 1),
            "this year" => year(today.year),
            "last year" => year(today.year - 1),
            _ => {
                if let Some(date) = Date::parse(said.split(['t', ' ']).next().unwrap_or(said)) {
                    return Some(day(date));
                }
                let number = |text: &str| text.parse::<i64>().ok().filter(|_| text.bytes().all(|b| b.is_ascii_digit()));
                if let Some((y, m)) = said.split_once('-') {
                    let (y, m) =
                        (number(y).filter(|y| (1601..3000).contains(y))?, number(m).filter(|m| (1..=12).contains(m))?);
                    return Some(month(y, m));
                }
                if let Some(y) = number(said).filter(|y| (1601..3000).contains(y)) {
                    return Some(year(y));
                }
                // "last 7 days", "last 3 months"
                let mut words = said.strip_prefix("last ").or_else(|| said.strip_prefix("past "))?.split(' ');
                let count = words.next().and_then(number).filter(|count| (1..=1_000).contains(count))?;
                let days = match words.next()? {
                    "day" | "days" => count,
                    "week" | "weeks" => count * 7,
                    "month" | "months" => count * 30,
                    "year" | "years" => count * 365,
                    _ => return None,
                };
                Self { first: today.plus(1 - days), last: today }
            }
        })
    }

    /// The first moment, and the first one after it. `offset` says how far the user's clock is ahead of UTC at a time.
    pub fn moments(self, offset: impl Fn(FileTime) -> i64) -> (FileTime, FileTime) {
        let midnight = |date: Date| {
            let local = date.number() * DAY;
            // When the clocks change, the first guess is an hour off, and the second one is right.
            let guess = from_unix(local - offset(from_unix(local)));
            from_unix(local - offset(guess))
        };
        (midnight(self.first), midnight(self.last.plus(1)))
    }

    /// For a sentence: "today", or "from 1 December to 7 December 2026".
    pub fn spoken(self, today: Date) -> String {
        let said = |date: Date| match today.number() - date.number() {
            0 => "today".to_owned(),
            1 => "yesterday".to_owned(),
            _ => {
                const MONTHS: [&str; 12] = [
                    "January",
                    "February",
                    "March",
                    "April",
                    "May",
                    "June",
                    "July",
                    "August",
                    "September",
                    "October",
                    "November",
                    "December",
                ];
                let month = usize::try_from(date.month - 1).ok().and_then(|month| MONTHS.get(month)).unwrap_or(&"");
                if date.year == today.year {
                    format!("{} {month}", date.day)
                } else {
                    format!("{} {month} {}", date.day, date.year)
                }
            }
        };
        if self.first == self.last {
            said(self.first)
        } else if self.first == Date::FIRST {
            format!("until {}", said(self.last))
        } else {
            format!("from {} to {}", said(self.first), said(self.last))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Monday, 28 December 2026
    const TODAY: Date = Date { year: 2026, month: 12, day: 28 };
    const INDIA: i64 = 19_800;

    fn days(said: &str) -> String {
        let show = |Date { year, month, day }: Date| format!("{year}-{month:02}-{day:02}");
        Days::parse(said, TODAY)
            .map_or("?".to_owned(), |Days { first, last }| format!("{}..{}", show(first), show(last)))
    }

    #[test]
    fn a_day_is_what_the_user_calls_it() {
        for (said, expected) in [
            ("today", "2026-12-28..2026-12-28"),
            (" Yesterday ", "2026-12-27..2026-12-27"),
            ("this week", "2026-12-28..2027-01-03"),
            ("last_week", "2026-12-21..2026-12-27"),
            ("this month", "2026-12-01..2026-12-31"),
            ("last month", "2026-11-01..2026-11-30"),
            ("last year", "2025-01-01..2025-12-31"),
            ("2026-12-01..2026-12-07", "2026-12-01..2026-12-07"),
            ("2026-12-01 .. today", "2026-12-01..2026-12-28"),
            ("2026-12-01..", "2026-12-01..2026-12-28"),
            ("..2026-01-31", "1601-01-01..2026-01-31"),
            ("2026-12-24", "2026-12-24..2026-12-24"),
            ("2026-12-24T09:00", "2026-12-24..2026-12-24"),
            ("2026-02", "2026-02-01..2026-02-28"),
            ("2024-02", "2024-02-01..2024-02-29"),
            ("2025", "2025-01-01..2025-12-31"),
            ("last 7 days", "2026-12-22..2026-12-28"),
            ("past 2 weeks", "2026-12-15..2026-12-28"),
        ] {
            assert_eq!(days(said), expected, "{said}");
        }
        for wrong in [
            "",
            "soon",
            "2026-02-30",
            "2026-13",
            "2026-12-07..2026-12-01",
            "last 0 days",
            "last few days",
            "26-12-01",
            "-5",
        ] {
            assert_eq!(days(wrong), "?", "{wrong}");
        }
        let january = Date { year: 2027, month: 1, day: 3 };
        assert_eq!(Days::parse("last month", january).unwrap().first, Date { year: 2026, month: 12, day: 1 });
        assert_eq!(january.weekday(), 6, "a Sunday");
    }

    #[test]
    fn midnight_is_where_the_user_lives() {
        let (from, to) = Days::parse("today", TODAY).unwrap().moments(|_| INDIA);
        // 2026-12-27T18:30:00Z
        assert_eq!((to_unix(from), to - from), (1_798_396_200, 86_400 * SECOND));
        assert_eq!(Local::at(from, INDIA), Local { date: TODAY, seconds: 0 });
        assert_eq!(Local::at(from - 1, INDIA).written(), "2026-12-27 23:59");
        assert_eq!(
            [0, 5, 12 * 60, 21 * 60 + 30].map(|minutes| Local::at(from + minutes * 60 * SECOND, INDIA).clock()),
            ["12:00 AM", "12:05 AM", "12:00 PM", "9:30 PM"]
        );
        assert_eq!(Local::at(from + 61_509 * SECOND, INDIA).for_a_name(), "2026-12-28 at 17.05.09");
        assert_eq!(Local::at(from + 61_509 * SECOND, INDIA).for_mail(INDIA), "Mon, 28 Dec 2026 17:05:09 +0530");
        assert_eq!(Local::at(from, -12_600).for_mail(-12_600), "Sun, 27 Dec 2026 15:00:00 -0330");

        // In Berlin, the clocks go back on 25 October 2026 at 01:00 UTC, so that day has 25 hours.
        let change = 1_792_890_000;
        let berlin = |time: FileTime| if to_unix(time) < change { 7_200 } else { 3_600 };
        let (from, to) = Days::parse("2026-10-25", TODAY).unwrap().moments(berlin);
        assert_eq!((to_unix(from), to_unix(to) - to_unix(from)), (change - 3 * 3_600, 25 * 3_600));
    }

    #[test]
    fn a_time_can_be_said() {
        let spoken = |said: &str| Days::parse(said, TODAY).unwrap().spoken(TODAY);
        assert_eq!(spoken("today"), "today");
        assert_eq!(spoken("2026-12-01..2026-12-07"), "from 1 December to 7 December");
        assert_eq!(spoken("2025-03-02"), "2 March 2025");
        assert_eq!(spoken("last 2 days"), "from yesterday to today");
    }
}
