//! Whether this app starts together with Windows (spec 13.5, 13.6). It is an entry of the user alone, so nobody needs to be an
//! administrator. The uninstaller of Tauri takes it away under the same name.

use std::path::Path;

use windows::{
    Win32::{
        Foundation::ERROR_FILE_NOT_FOUND,
        System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW},
    },
    core::HSTRING,
};

use super::startup::{RUN, is_on};
use crate::registry;

/// With this, the app knows that Windows has started it, and opens no window (13.2).
pub const BY_WINDOWS: &str = "--with-windows";

/// What came of changing it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Changed {
    Done,
    /// The user has switched it off in the Task Manager or in the settings of Windows. That is their word, and only there it can be taken
    /// back: no program may write there.
    OffInWindows,
    Failed,
}

fn entry(program: &Path) -> String {
    format!("\"{}\" {BY_WINDOWS}", program.display())
}

/// Whether Windows starts the app that is entered under this name.
pub fn starts(name: &str) -> bool {
    registry::text(HKEY_CURRENT_USER, RUN, name).is_some() && is_on(HKEY_CURRENT_USER, "Run", name)
}

/// Whether it is entered at all. The user can have switched it off all the same.
pub fn is_entered(name: &str) -> bool {
    registry::text(HKEY_CURRENT_USER, RUN, name).is_some()
}

/// Enters the app, or takes it out.
pub fn change(name: &str, program: &Path, on: bool) -> Changed {
    let (key, value) = (HSTRING::from(RUN), HSTRING::from(name));
    if !on {
        // SAFETY: both texts live until the call returns.
        let gone = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &key, &value) };
        return if gone.is_ok() || gone == ERROR_FILE_NOT_FOUND { Changed::Done } else { Changed::Failed };
    }
    let text: Vec<u16> = entry(program).encode_utf16().chain([0]).collect();
    let bytes = u32::try_from(size_of_val(&text[..])).unwrap_or_default();
    // SAFETY: Windows reads exactly these bytes of `text`, which lives until the call returns, like the names.
    let written =
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, &value, REG_SZ.0, Some(text.as_ptr().cast()), bytes) };
    if written.is_err() {
        Changed::Failed
    } else if is_on(HKEY_CURRENT_USER, "Run", name) {
        Changed::Done
    } else {
        Changed::OffInWindows
    }
}

/// The app can lie somewhere else since the last time. To be called at every start.
pub fn keep_up(name: &str, program: &Path) {
    if registry::text(HKEY_CURRENT_USER, RUN, name).is_some_and(|known| known != entry(program)) {
        change(name, program, true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_entered_for_this_user_and_taken_out_again() {
        let (name, program) = ("A test of with_windows", Path::new(r"C:\No such folder\no such program.exe"));
        assert!(!starts(name));
        assert_eq!(change(name, program, true), Changed::Done);
        assert!(starts(name) && is_entered(name));
        let entered = registry::text(HKEY_CURRENT_USER, RUN, name).unwrap();
        assert_eq!(entered, r#""C:\No such folder\no such program.exe" --with-windows"#);
        keep_up(name, Path::new(r"C:\Another folder\x.exe"));
        assert!(registry::text(HKEY_CURRENT_USER, RUN, name).unwrap().starts_with(r#""C:\Another folder"#));
        assert_eq!(change(name, program, false), Changed::Done);
        assert!(!starts(name) && !is_entered(name));
        assert_eq!(change(name, program, false), Changed::Done, "it was out already");
        keep_up(name, program);
        assert!(!starts(name), "nobody has entered it");
    }
}
