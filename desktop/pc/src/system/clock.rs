//! What time it is, and how far the clock of the user is ahead of UTC.

use beckon_core::act::when::FileTime;
use windows::{
    Globalization::Calendar,
    Win32::{
        Foundation::{FILETIME, SYSTEMTIME},
        System::{
            SystemInformation::GetSystemTimeAsFileTime,
            Time::{FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTimeEx},
        },
    },
    core::Result,
};

use crate::readings::{halves, whole};

const SECOND: i64 = 10_000_000;

fn from_windows(time: FILETIME) -> FileTime {
    whole(time.dwLowDateTime, time.dwHighDateTime).cast_signed()
}

pub fn now() -> FileTime {
    // SAFETY: the call takes nothing and returns a value.
    from_windows(unsafe { GetSystemTimeAsFileTime() })
}

/// The time zone of this PC as the rest of the world calls it, such as Asia/Calcutta. Windows itself says "India Standard Time".
pub fn time_zone() -> Option<String> {
    Some(Calendar::new().ok()?.GetTimeZone().ok()?.to_string())
}

/// In seconds, and as it is at that time: with summer time or without, by the rules of that year.
pub fn offset(at: FileTime) -> i64 {
    ahead(at).unwrap_or(0)
}

fn ahead(at: FileTime) -> Result<i64> {
    let (low, high) = halves(at);
    let at = FILETIME { dwLowDateTime: low, dwHighDateTime: high };
    let (mut utc, mut here) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    let (mut before, mut after) = (FILETIME::default(), FILETIME::default());
    // SAFETY: each call reads one value and writes another one, and all of them live until the end.
    unsafe {
        FileTimeToSystemTime(&raw const at, &raw mut utc)?;
        SystemTimeToTzSpecificLocalTimeEx(None, &raw const utc, &raw mut here)?;
        // Both go the same way back, because on this way everything below a thousandth of a second is lost.
        SystemTimeToFileTime(&raw const utc, &raw mut before)?;
        SystemTimeToFileTime(&raw const here, &raw mut after)?;
    }
    Ok((from_windows(after) - from_windows(before)) / SECOND)
}

#[cfg(test)]
mod tests {
    use std::time::SystemTime;

    use beckon_core::act::when::to_unix;

    use super::*;

    #[test]
    fn the_clock_of_the_user_is_a_few_hours_away() {
        let since = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_secs();
        assert!(to_unix(now()).abs_diff(since.cast_signed()) <= 1);
        let ahead = offset(now());
        assert!((-12 * 3_600..=14 * 3_600).contains(&ahead) && ahead % 900 == 0, "{ahead}");
        // No time that Windows knows.
        assert_eq!(offset(-1), 0);
    }
}
