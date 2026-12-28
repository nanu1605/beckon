//! What can be said about a path before anybody asks the disk. That comes first, because already the question whether
//! `\\stranger\share\x` exists sends the user's name and the proof of the password to that computer.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    Empty,
    /// Not a whole path: `..`, `C:x`, `\x`.
    NotWhole,
    /// `\\?\`, `\\.\` and `\??\`
    Device,
    /// A colon in a name is a second, hidden content of the file.
    Stream,
    /// A letter that no name may have.
    Letter,
    /// Windows drops a dot or a blank at the end, so the name would mean another file.
    Ending,
    /// CON, NUL, COM1 and so on
    Reserved,
    TooLong,
}

/// The shell can do nothing with a path of 260 and more, and asks whether it shall delete such a file for good.
pub const LONGEST_FOR_THE_SHELL: usize = 259;
const LONGEST_NAME: usize = 255;

/// The path in its plain form, without a backslash at the end: `C:\Users\x\Documents` or `\\server\share\x`.
pub fn clean(path: &str) -> Result<String, Refused> {
    let path = path.trim().replace('/', r"\");
    if path.is_empty() {
        return Err(Refused::Empty);
    }
    let (start, rest) = if let Some(share) = path.strip_prefix(r"\\") {
        if share.starts_with(['?', '.']) {
            return Err(Refused::Device);
        }
        (r"\\".to_owned(), share)
    } else {
        if path.starts_with(r"\??\") {
            return Err(Refused::Device);
        }
        let drive = path.get(..2).filter(|drive| drive.ends_with(':')).ok_or(Refused::NotWhole)?;
        let letter = drive.chars().next().filter(char::is_ascii_alphabetic).ok_or(Refused::NotWhole)?;
        let rest = path.get(2..).filter(|rest| rest.starts_with('\\')).ok_or(Refused::NotWhole)?;
        (format!(r"{}:\", letter.to_ascii_uppercase()), rest)
    };
    let names: Vec<&str> = rest.split('\\').filter(|name| !name.is_empty()).collect();
    if start == r"\\" && names.len() < 2 {
        return Err(Refused::NotWhole);
    }
    for name in &names {
        if matches!(*name, "." | "..") {
            return Err(Refused::NotWhole);
        }
        check_name(name)?;
    }
    Ok(start + &names.join(r"\"))
}

/// Whether Windows takes this as the name of a file or a folder and does not turn it into another one.
pub fn check_name(name: &str) -> Result<(), Refused> {
    if name.trim().is_empty() {
        return Err(Refused::Empty);
    }
    if name.contains(':') {
        return Err(Refused::Stream);
    }
    if name.chars().any(|letter| letter < ' ' || r#"<>"/\|?*"#.contains(letter)) {
        return Err(Refused::Letter);
    }
    if name.ends_with(['.', ' ']) {
        return Err(Refused::Ending);
    }
    if name.encode_utf16().count() > LONGEST_NAME {
        return Err(Refused::TooLong);
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_uppercase();
    let numbered = |device: &str| {
        let digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "\u{B9}", "\u{B2}", "\u{B3}"];
        stem.strip_prefix(device).is_some_and(|number| digits.contains(&number))
    };
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$");
    if device || numbered("COM") || numbered("LPT") { Err(Refused::Reserved) } else { Ok(()) }
}

/// For a name that is new. Letters that turn the direction of the text can make "gpj.exe" look like "exe.jpg".
pub fn check_new_name(name: &str) -> Result<(), Refused> {
    let turns = |letter| matches!(letter, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}');
    if name.chars().any(turns) { Err(Refused::Letter) } else { check_name(name) }
}

/// Whether two names are the same for Windows: letter by letter, small or capital. It never makes two letters of one.
pub fn same(a: &str, b: &str) -> bool {
    let one = |letter: char| {
        let mut capital = letter.to_uppercase();
        capital.next().filter(|_| capital.next().is_none()).unwrap_or(letter)
    };
    a == b || a.chars().map(one).eq(b.chars().map(one))
}

/// Whether a path is a folder or lies in it. `C:\Docs` does not hold `C:\Docs2`.
pub fn holds(folder: &str, path: &str) -> bool {
    let mut inner = path.split('\\');
    folder.trim_end_matches('\\').split('\\').all(|name| inner.next().is_some_and(|other| same(name, other)))
}

/// The folder and the last name. A drive has none.
pub fn split(path: &str) -> Option<(&str, &str)> {
    let at = path.rfind('\\')?;
    let name = path.get(at + 1..).filter(|name| !name.is_empty())?;
    let folder = if at == 2 && path.get(1..2) == Some(":") { path.get(..3)? } else { path.get(..at)? };
    Some((folder, name))
}

/// The last part of a path: the name of a file or a folder.
pub fn name_of(path: &str) -> &str {
    split(path).map_or(path, |(_, name)| name)
}

/// The folder in which something lies.
pub fn folder_of(path: &str) -> &str {
    split(path).map_or(path, |(folder, _)| folder)
}

pub fn join(folder: &str, name: &str) -> String {
    format!(r"{}\{name}", folder.trim_end_matches('\\'))
}

/// The name before the last dot, and the ending with its dot. A folder has no ending.
pub fn stem_and_ending(name: &str, folder: bool) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && !folder => name.split_at(at),
        _ => (name, ""),
    }
}

/// The first free name: "report.txt", "report (2).txt", "report (3).txt". A name that already counts is counted on.
pub fn free_name(name: &str, folder: bool, mut taken: impl FnMut(&str) -> bool) -> Option<String> {
    if !taken(name) {
        return Some(name.to_owned());
    }
    let (stem, ending) = stem_and_ending(name, folder);
    let counted = stem
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
        .and_then(|(plain, number)| Some((plain, number.parse::<u32>().ok().filter(|number| *number > 1)?)));
    let (plain, first) = counted.map_or((stem, 2), |(plain, number)| (plain, number + 1));
    (first..first + 1000)
        .map(|number| format!("{plain} ({number}){ending}"))
        .find(|name| name.encode_utf16().count() <= LONGEST_NAME && !taken(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_whole_and_plain_paths() {
        assert_eq!(clean(r"c:/Users/x\\Documents\").as_deref(), Ok(r"C:\Users\x\Documents"));
        assert_eq!(clean(r"\\server\share\a").as_deref(), Ok(r"\\server\share\a"));
        assert_eq!(clean(r"D:\").as_deref(), Ok(r"D:\"));
        for (path, why) in [
            ("", Refused::Empty),
            (r"C:\a\..\b", Refused::NotWhole),
            (r"C:a", Refused::NotWhole),
            (r"\Windows", Refused::NotWhole),
            (r"notes.txt", Refused::NotWhole),
            (r"\\server", Refused::NotWhole),
            (r"\\?\C:\a", Refused::Device),
            (r"\\.\PhysicalDrive0", Refused::Device),
            (r"//?/C:/a", Refused::Device),
            (r"\??\C:\a", Refused::Device),
            (r"C:\a.txt:b", Refused::Stream),
            (r"C:\a::$INDEX_ALLOCATION\b", Refused::Stream),
            (r"C:\a.txt.", Refused::Ending),
            (r"C:\a \b", Refused::Ending),
            (r"C:\NUL", Refused::Reserved),
            (r"C:\a\com¹.txt", Refused::Reserved),
            (r"C:\a\aux .txt", Refused::Reserved),
            (r"C:\a\b*", Refused::Letter),
        ] {
            assert_eq!(clean(path), Err(why), "{path}");
        }
        assert!(clean(r"C:\a\com10.txt").is_ok() && clean(r"C:\a\.gitignore").is_ok());
        assert_eq!(check_new_name("photo\u{202E}gpj.exe"), Err(Refused::Letter));
    }

    #[test]
    fn a_folder_holds_only_what_is_in_it() {
        assert!(holds(r"C:\Users\x\Documents", r"c:\users\X\documents\a.txt"));
        assert!(holds(r"C:\Users\x\Documents", r"C:\Users\x\Documents"));
        assert!(holds(r"D:\", r"D:\a"));
        assert!(!holds(r"C:\Docs", r"C:\Docs2\a"));
        assert!(!holds(r"C:\Docs\a", r"C:\Docs"));
        assert!(!same("straße", "strasse"));
    }

    #[test]
    fn counts_on() {
        let taken = |all: &'static [&str]| move |name: &str| all.iter().any(|other| same(other, name));
        assert_eq!(free_name("a.txt", false, taken(&[])).as_deref(), Some("a.txt"));
        assert_eq!(free_name("a.txt", false, taken(&["A.TXT"])).as_deref(), Some("a (2).txt"));
        assert_eq!(free_name("a (2).txt", false, taken(&["a (2).txt"])).as_deref(), Some("a (3).txt"));
        assert_eq!(free_name("v1.2", true, taken(&["v1.2"])).as_deref(), Some("v1.2 (2)"));
        assert_eq!(free_name(".env", false, taken(&[".env"])).as_deref(), Some(".env (2)"));
    }
}
