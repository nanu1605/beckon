//! Reads settings of Windows, and only those that every user may read. Nothing is written here. Only `system::with_windows` and `toast`
//! write, and only the entries of this app.

use windows::{
    Win32::{
        Foundation::ERROR_SUCCESS,
        System::Registry::{
            HKEY, KEY_READ, REG_ROUTINE_FLAGS, REG_SAM_FLAGS, RRF_RT_REG_BINARY, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
            RegEnumKeyExW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
        },
    },
    core::{HSTRING, Owned, PWSTR},
};

use crate::shell::until_zero;

/// No key has a longer name, and no value either.
const LONGEST_KEY: usize = 256;
const LONGEST_VALUE: usize = 16_384;

/// Reads a value of this kind, and says how many bytes it has. Only for plain numbers.
fn read<T>(root: HKEY, path: &str, name: &str, kind: REG_ROUTINE_FLAGS, into: &mut [T]) -> Option<usize> {
    let mut bytes = u32::try_from(size_of_val(into)).ok()?;
    let place = Some(into.as_mut_ptr().cast());
    // SAFETY: Windows writes at most `bytes` bytes into `into`, and both texts live until the call returns.
    let result = unsafe {
        RegGetValueW(root, &HSTRING::from(path), &HSTRING::from(name), kind, None, place, Some(&raw mut bytes))
    };
    result.is_ok().then_some(bytes as usize)
}

pub fn number(root: HKEY, path: &str, name: &str) -> Option<u32> {
    let mut number = [0_u32];
    read(root, path, name, RRF_RT_REG_DWORD, &mut number)?;
    Some(number[0])
}

/// A text, in which Windows has filled in what stands between percent signs. Without a name, it is that of the key itself.
pub fn text(root: HKEY, path: &str, name: &str) -> Option<String> {
    let mut text = [0_u16; 1024];
    read(root, path, name, RRF_RT_REG_SZ, &mut text)?;
    Some(until_zero(&text))
}

pub fn first_byte(root: HKEY, path: &str, name: &str) -> Option<u8> {
    let mut bytes = [0_u8; 64];
    read(root, path, name, RRF_RT_REG_BINARY, &mut bytes).filter(|length| *length > 0)?;
    Some(bytes[0])
}

/// `view` says whether programs of 32 or of 64 bits have written it.
fn open(root: HKEY, path: &str, view: REG_SAM_FLAGS) -> Option<Owned<HKEY>> {
    let mut key = HKEY::default();
    // SAFETY: Windows writes only the handle, which its owner closes. The text lives until the call returns.
    unsafe {
        let result = RegOpenKeyExW(root, &HSTRING::from(path), None, KEY_READ | view, &raw mut key);
        result.is_ok().then(|| Owned::new(key))
    }
}

/// The names of all keys below a key.
pub fn keys(root: HKEY, path: &str, view: REG_SAM_FLAGS) -> Vec<String> {
    let Some(key) = open(root, path, view) else { return Vec::new() };
    let name_of = |number| {
        let (mut name, mut length) = ([0; LONGEST_KEY], u32::try_from(LONGEST_KEY).unwrap_or_default());
        let place = Some(PWSTR(name.as_mut_ptr()));
        // SAFETY: Windows writes no more than there is room for, and ends the name with a zero.
        let result = unsafe { RegEnumKeyExW(*key, number, place, &raw mut length, None, None, None, None) };
        (result == ERROR_SUCCESS).then(|| until_zero(&name))
    };
    (0..).map_while(name_of).collect()
}

/// The names of all values in a key.
pub fn values(root: HKEY, path: &str, view: REG_SAM_FLAGS) -> Vec<String> {
    let Some(key) = open(root, path, view) else { return Vec::new() };
    let mut name = vec![0; LONGEST_VALUE];
    let name_of = |number| {
        let mut length = u32::try_from(LONGEST_VALUE).unwrap_or_default();
        let place = Some(PWSTR(name.as_mut_ptr()));
        // SAFETY: as above.
        let result = unsafe { RegEnumValueW(*key, number, place, &raw mut length, None, None, None, None) };
        (result == ERROR_SUCCESS).then(|| until_zero(&name))
    };
    (0..).map_while(name_of).collect()
}

#[cfg(test)]
mod tests {
    use windows::Win32::System::Registry::{HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY};

    use super::*;

    #[test]
    fn reads_what_every_windows_has() {
        let (root, version) = (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        assert_eq!(number(root, version, "CurrentMajorVersionNumber"), Some(10));
        assert!(text(root, version, "CurrentBuildNumber").is_some_and(|build| build.parse::<u32>().is_ok()));
        assert!(values(root, version, KEY_WOW64_64KEY).iter().any(|name| name == "CurrentBuildNumber"));
        assert!(keys(root, r"SOFTWARE\Microsoft", KEY_WOW64_64KEY).iter().any(|name| name == "Windows NT"));
        assert_eq!((number(root, version, "No such name"), text(root, "No such key", "")), (None, None));
    }
}
