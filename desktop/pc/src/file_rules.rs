//! What can be decided about files, folders and addresses without asking Windows.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use beckon_core::{
    act::{
        paths::{holds, join, same, split},
        pc::{Back, Item},
    },
    secret::random_text,
};

/// Whether two looks saw the same thing. Its number on the disk stays when it is renamed or moved there.
pub fn is_same(one: &Item, other: &Item) -> bool {
    one.identity.is_some() && one.identity == other.identity
}

/// Whether this may be what was moved from another place. If it was copied to get there, it has a new number, and some disks round
/// the times. So this counts only for a name that was free before.
pub fn arrived(before: &Item, now: &Item) -> bool {
    is_same(before, now) || (before.folder && now.folder) || is_same_content(before, now)
}

/// Whether two files are the same by their size and the time of the last change. FAT counts in steps of two seconds.
pub fn is_same_content(one: &Item, other: &Item) -> bool {
    const TWO_SECONDS: u64 = 20_000_000;
    !one.folder && !other.folder && one.size == other.size && one.changed.abs_diff(other.changed) <= TWO_SECONDS
}

/// How something is found days after it was `left` in its place: as it was, worked on, or another file.
pub fn found(left: &Item, now: &Item) -> Back {
    let facts = |item: &Item| (item.folder, item.size, item.changed, item.created);
    if facts(left) == facts(now) || (is_same(left, now) && now.folder) {
        Back::Done
    } else if is_same(left, now) || (left.folder, left.created) == (now.folder, now.created) {
        // Word and others write a new file and give it the old name. For 15 seconds, Windows then hands on the time of creation.
        Back::Changed
    } else {
        Back::Another
    }
}

/// Whether this is the place of something that lies in the Recycle Bin: `C:\$Recycle.Bin\S-1-5-…\$RAB12CD.pdf`.
pub fn in_the_bin(path: &str) -> bool {
    let mut names = path.rsplit('\\');
    names.next().is_some_and(|name| name.starts_with("$R"))
        && names.take(2).any(|folder| folder.eq_ignore_ascii_case("$Recycle.Bin"))
}

/// The note in which the Recycle Bin keeps where something came from. It lies beside it and has the same name, but for one letter.
pub fn note_of(path: &str) -> Option<String> {
    let (folder, name) = split(path).filter(|_| in_the_bin(path))?;
    Some(join(folder, &format!("$I{}", name.strip_prefix("$R")?)))
}

/// Puts folders together that lie in each other, the outermost first, so that nobody looks at anything twice.
pub fn trees(folders: &[String]) -> Vec<Vec<String>> {
    let mut folders = folders.to_vec();
    folders.sort_by_key(String::len);
    let mut trees: Vec<Vec<String>> = Vec::new();
    for folder in folders {
        match trees.iter_mut().find(|tree| tree.first().is_some_and(|root| holds(root, &folder))) {
            Some(tree) if tree.iter().any(|other| same(other, &folder)) => {}
            Some(tree) => tree.push(folder),
            None => trees.push(vec![folder]),
        }
    }
    trees
}

/// What comes after `folder` in a path that lies in it.
pub fn below<'a>(folder: &str, path: &'a str) -> &'a str {
    path.get(folder.trim_end_matches('\\').len()..).unwrap_or_default().trim_start_matches('\\')
}

/// What has to be written at the end of a text file, so that `text` begins on a line of its own and its lines end as the others in
/// the file. `begin` and `end` are the first and the last part of the file, or both of them all of it. Nothing if this is no text in
/// UTF-8: then the new letters would be wrong, or the file would be broken.
pub fn addition(begin: &[u8], end: &[u8], text: &str) -> Option<String> {
    // The first part may end in the middle of a letter, and the last one may begin there. But the file itself ends with a whole one:
    // "café" as old programs write it breaks off right there.
    let cut = end.iter().take(3).take_while(|byte| **byte & 0b1100_0000 == 0b1000_0000).count();
    let begins_well = str::from_utf8(begin).map_or_else(|error| error.error_len().is_none(), |_| true);
    let ends_well = str::from_utf8(&end[cut..]).is_ok();
    if !begins_well || !ends_well || begin.contains(&0) || end.contains(&0) {
        return None;
    }
    let line_end = match end.iter().rposition(|byte| *byte == b'\n') {
        Some(at) if at == 0 || end[at - 1] != b'\r' => "\n",
        _ => "\r\n",
    };
    let first = if end.is_empty() || end.ends_with(b"\n") { "" } else { line_end };
    Some(first.to_owned() + &text.replace("\r\n", "\n").replace('\n', line_end))
}

/// How large something is, for a sentence: "20 MB". A limit may be meant either way, with steps of 1000 or of 1024.
pub fn size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["bytes", "KB", "MB", "GB", "TB"];
    let (mut number, mut unit) = (bytes, 0);
    while unit + 1 < UNITS.len() {
        let step = if number % 1000 == 0 { 1000 } else { 1024 };
        if number < step {
            break;
        }
        (number, unit) = (number / step, unit + 1);
    }
    format!("{number} {}", UNITS[unit])
}

/// The kind of an address, such as `https`, `mailto` or `spotify`. Nothing if a program could take a part of it for something else,
/// or if it leads to files or into Windows itself, which has rules of its own.
pub fn kind_of(address: &str) -> Option<&str> {
    let (kind, rest) = address.split_once(':')?;
    // A single letter is a drive.
    let is_kind = kind.len() > 1 && kind.chars().all(|letter| letter.is_ascii_alphanumeric() || "+-.".contains(letter));
    let is_plain = !rest.is_empty()
        && !address.chars().any(|letter| letter.is_whitespace() || letter.is_control() || r#""<>\"#.contains(letter));
    let lower = kind.to_ascii_lowercase();
    let is_windows =
        matches!(lower.as_str(), "file" | "shell") || lower.starts_with("search") || lower.starts_with("ms-");
    (is_kind && is_plain && !is_windows).then_some(kind)
}

/// So long an email that is ready stays on the PC. Some programs read its attachments only when the user sends it.
pub const A_DRAFT_STAYS: Duration = Duration::from_secs(24 * 60 * 60);

/// Deletes the emails in `folder` that are older than this.
pub fn clear_drafts(folder: &Path, age: Duration) {
    let is_old = |time: SystemTime| age.is_zero() || time.elapsed().is_ok_and(|is| is > age);
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let is_draft = entry.path().extension().is_some_and(|ending| ending == "eml");
        if is_draft && entry.metadata().and_then(|facts| facts.modified()).is_ok_and(is_old) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Writes an email that is ready into `folder`, under a name that nobody can guess.
pub fn keep_draft(content: &[u8], folder: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    clear_drafts(folder, A_DRAFT_STAYS);
    let file = folder.join(format!("{}.eml", random_text(12)));
    fs::write(&file, content)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use beckon_core::act::pc::Identity;

    use super::*;

    const SECOND: i64 = 10_000_000;

    fn file(number: u128, size: u64, changed: i64, created: i64) -> Item {
        Item {
            path: r"C:\Docs\a.txt".to_owned(),
            folder: false,
            size,
            changed: changed * SECOND,
            created: created * SECOND,
            identity: (number > 0).then_some(Identity { volume: 7, file: number }),
            cloud: false,
        }
    }

    fn folder(number: u128, changed: i64) -> Item {
        Item { folder: true, ..file(number, 0, changed, 1) }
    }

    fn on_another_disk(mut item: Item) -> Item {
        item.identity = item.identity.map(|id| Identity { volume: 8, file: id.file + 100 });
        item
    }

    #[test]
    fn what_was_moved_is_known_again_at_its_new_place() {
        let before = file(5, 100, 60, 10);
        assert!(is_same(&before, &file(5, 120, 90, 10)) && arrived(&before, &before));
        assert!(!is_same(&before, &file(6, 100, 60, 10)) && !is_same(&before, &on_another_disk(before.clone())));
        assert!(!is_same(&file(0, 1, 1, 1), &file(0, 1, 1, 1)), "without numbers, nobody knows");
        // A memory card rounds the time, and has no numbers.
        assert!(arrived(&before, &on_another_disk(file(5, 100, 61, 90))));
        assert!(arrived(&before, &file(0, 100, 62, 90)));
        assert!(!arrived(&before, &file(0, 100, 63, 90)) && !arrived(&before, &file(0, 99, 60, 10)));
        assert!(arrived(&folder(5, 60), &on_another_disk(folder(5, 99))));
        assert!(!arrived(&folder(5, 60), &file(0, 0, 60, 1)));
        assert!(!is_same_content(&folder(5, 60), &folder(5, 60)), "two folders say nothing about what is in them");
    }

    #[test]
    fn undo_knows_what_has_become_of_a_file() {
        let left = file(5, 100, 60, 10);
        for (now, what) in [
            (file(5, 100, 60, 10), Back::Done),
            // On a stick, the numbers change now and then.
            (file(9, 100, 60, 10), Back::Done),
            // Notepad writes into the file.
            (file(5, 120, 90, 10), Back::Changed),
            // Word makes a new one, which gets the old time of creation.
            (file(9, 120, 90, 10), Back::Changed),
            (file(9, 100, 60, 80), Back::Another),
            (folder(9, 60), Back::Another),
        ] {
            assert_eq!(found(&left, &now), what, "{now:?}");
        }
        // Whatever happens in a folder, it stays the same one.
        assert_eq!(found(&folder(5, 60), &folder(5, 99)), Back::Done);
    }

    #[test]
    fn the_recycle_bin_is_known_by_its_names() {
        let path = r"C:\$Recycle.Bin\S-1-5-21-1\$RAB12CD.pdf";
        assert!(in_the_bin(path) && in_the_bin(r"D:\Disk\$RECYCLE.BIN\S-1-5-21-1\$RAB12CD"));
        assert_eq!(note_of(path).as_deref(), Some(r"C:\$Recycle.Bin\S-1-5-21-1\$IAB12CD.pdf"));
        for other in [
            r"C:\Users\asha\$Recycle.Bin.txt",
            r"C:\Users\asha\$Report.pdf",
            // It lies in a folder that lies in the bin.
            r"C:\$Recycle.Bin\S-1-5-21-1\$RAB12CD\Deep\$Rx.pdf",
            r"C:\$Recycle.Bin\S-1-5-21-1\$IAB12CD.pdf",
        ] {
            assert!(!in_the_bin(other), "{other}");
            assert_eq!(note_of(other), None);
        }
    }

    #[test]
    fn folders_in_each_other_belong_together() {
        let all =
            [r"C:\Users\asha\Music", r"D:\Work\Old", r"D:\", r"C:\Users\asha", r"d:\work", r"D:\Work", r"E:\Work"];
        let expected = [
            vec![r"D:\", r"d:\work", r"D:\Work\Old"],
            vec![r"E:\Work"],
            vec![r"C:\Users\asha", r"C:\Users\asha\Music"],
        ];
        assert_eq!(trees(&all.map(str::to_owned)), expected);
        assert_eq!(below(r"D:\", r"D:\Work\Old"), r"Work\Old");
        assert_eq!(below(r"C:\Users\asha", r"C:\Users\asha\Music"), "Music");
        assert_eq!(below(r"D:\", r"D:\"), "");
    }

    #[test]
    fn a_text_is_continued_in_its_own_way() {
        let add = |file: &str, text: &str| addition(file.as_bytes(), file.as_bytes(), text);
        assert_eq!(add("Milk\r\nBread", "Eggs\nRice").as_deref(), Some("\r\nEggs\r\nRice"));
        assert_eq!(add("Milk\nBread\n", "Eggs\r\nRice\n").as_deref(), Some("Eggs\nRice\n"));
        assert_eq!(add("Milk", "Eggs").as_deref(), Some("\r\nEggs"));
        assert_eq!(add("", "Eggs\nRice").as_deref(), Some("Eggs\r\nRice"));
        assert_eq!(add("\n", "दूध").as_deref(), Some("दूध"));
        // Only the ends of a long file are looked at, and they may cut a letter in two.
        let long = "दूध\n".as_bytes();
        assert_eq!(addition(&long[..5], &long[4..], "x").as_deref(), Some("x"));
        assert_eq!(addition(b"ab", &long[1..], "x").as_deref(), Some("x"));
    }

    #[test]
    fn nothing_is_added_to_what_is_no_text() {
        for file in [
            &b"\xFF\xFEM\0i\0l\0k\0"[..],
            b"M\0i\0l\0k\0",
            b"caf\xE9 noir",
            b"Un caf\xE9",
            b"PK\x03\x04\x14\0",
            b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n1 0 obj",
        ] {
            assert_eq!(addition(file, file, "x"), None);
        }
        assert_eq!(addition(b"Milk\n", b"\xE9t\xE9", "x"), None);
    }

    #[test]
    fn a_size_can_be_said() {
        assert_eq!([size(20 << 20), size(20_000_000), size(1 << 30)], ["20 MB", "20 MB", "1 GB"]);
        assert_eq!([size(0), size(1010), size(1536), size(u64::MAX)], ["0 bytes", "1010 bytes", "1 KB", "16777215 TB"]);
    }

    #[test]
    fn an_address_says_who_opens_it() {
        for (address, kind) in [
            ("https://example.com/a?b=c%20d", Some("https")),
            ("mailto:asha@example.com?subject=Hi", Some("mailto")),
            ("spotify:search:tum%20hi%20ho", Some("spotify")),
            ("https://example.com/\" --new-window", None),
            ("https://example.com/a b", None),
            (r"C:\Windows\notepad.exe", None),
            ("C:/Windows/notepad.exe", None),
            ("file:///C:/Windows/notepad.exe", None),
            ("Search-MS:query=x", None),
            ("ms-settings:bluetooth", None),
            ("shell:startup", None),
            ("notepad.exe", None),
            ("https:", None),
            ("", None),
        ] {
            assert_eq!(kind_of(address), kind, "{address}");
        }
    }

    #[test]
    fn an_email_stays_for_a_day() {
        let place = std::env::temp_dir().join(format!("drafts-{}", random_text(6)));
        let first = keep_draft(b"Subject: one", &place).unwrap();
        let second = keep_draft(b"Subject: two", &place).unwrap();
        let other = place.join("notes.txt");
        fs::write(&other, "not ours").unwrap();
        let yesterday = SystemTime::now() - Duration::from_secs(25 * 60 * 60);
        for old in [&first, &other] {
            fs::File::options().write(true).open(old).unwrap().set_modified(yesterday).unwrap();
        }
        let third = keep_draft(b"Subject: three", &place).unwrap();
        assert!(!first.exists() && second.exists() && other.exists());
        assert_eq!(fs::read(&third).unwrap(), b"Subject: three");
        assert_eq!(third.extension().unwrap(), "eml");
        clear_drafts(&place, Duration::ZERO);
        assert!(!second.exists() && !third.exists() && other.exists(), "nothing of an email stays after signing out");
        clear_drafts(&place.join("nowhere"), Duration::ZERO);
        fs::remove_dir_all(place).unwrap();
    }
}
