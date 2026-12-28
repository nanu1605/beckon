//! Tries everything on a real Windows, in a new folder in the user's profile that goes away afterwards. The folder for temporary files
//! would not do, because it belongs to those that are never allowed.

use std::{
    fs::{self, File, OpenOptions},
    os::windows::fs::{OpenOptionsExt, symlink_dir},
    path::Path,
    sync::Arc,
    time::Duration,
};

use beckon_core::{
    act::{
        index::{Index, Wanted},
        paths::{self, join},
        pc::{Back, Move, Opening},
        scope::{Folders, Known, Refused},
    },
    secret::random_text,
};
use beckon_protocol::protocol::ResultCode;
use windows::Win32::{
    Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_SHARE_READ},
    UI::Shell::FOLDERID_Profile,
};

use super::*;
use crate::{file_rules, shell::wait, web};

const SOON: Duration = Duration::from_secs(20);

/// A folder that is allowed, and the only one.
struct Place {
    folder: String,
    allowed: Folders,
}

impl Place {
    fn new() -> Self {
        Self::on(&scope::folder_of_windows(&FOLDERID_Profile).unwrap()).unwrap()
    }

    /// Nothing if there is no such disk.
    fn on(disk: &str) -> Option<Self> {
        let folder = join(disk, &format!("files-trial-{}", random_text(6)));
        fs::create_dir(&folder).ok()?;
        let allowed = Folders { added: vec![may_allow(&folder).unwrap()], removed: Known::ALL.to_vec() };
        Some(Self { folder, allowed })
    }

    fn path(&self, name: &str) -> String {
        join(&self.folder, name)
    }

    fn write(&self, name: &str, content: &str) -> String {
        let path = self.path(name);
        fs::create_dir_all(Path::new(&path).parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    fn hide(&self, name: &str) -> String {
        let path = self.path(name);
        OpenOptions::new().write(true).create_new(true).attributes(FILE_ATTRIBUTE_HIDDEN.0).open(&path).unwrap();
        path
    }

    /// Everything in it with its content, but for empty folders.
    fn all(&self) -> Vec<(String, String)> {
        let (mut open, mut all) = (vec![self.folder.clone()], Vec::new());
        while let Some(folder) = open.pop() {
            for entry in fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path().to_str().unwrap().to_owned();
                if Path::new(&path).is_dir() {
                    open.push(path);
                } else {
                    all.push((file_rules::below(&self.folder, &path).to_owned(), fs::read_to_string(&path).unwrap()));
                }
            }
        }
        all.sort();
        all
    }

    fn names(&self) -> Vec<String> {
        self.all().into_iter().map(|(name, _)| name).collect()
    }

    fn to(&self, from: &str, folder: &str, name: &str) -> Move {
        Move { from: self.path(from), folder: self.path(folder), name: name.to_owned() }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

/// As Word holds a document: others may read it, and nobody may take it away.
fn use_it(path: &str) -> File {
    OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0).open(path).unwrap()
}

#[test]
fn a_file_is_only_reached_where_the_user_allows_it() {
    let place = Place::new();
    let path = place.write(r"Docs\Shopping.txt", "Milk");
    let found = item(&place.allowed, &path.to_uppercase()).unwrap();
    assert_eq!((found.path.as_str(), found.folder, found.size), (path.as_str(), false, 4));
    assert!(found.identity.is_some() && found.changed > 0 && found.created > 0 && !found.cloud);

    let refused = |path: &str| item(&place.allowed, path).unwrap_err();
    assert_eq!(refused(&place.path(r"Docs\Other.txt")), Refused::Gone);
    assert_eq!(refused(&place.hide("Secret.txt")), Refused::Hidden);
    assert_eq!(refused(&format!("{path}:more")), Refused::Path(paths::Refused::Stream));
    for outside in [r"C:\Windows\win.ini", r"\\stranger\share\a.txt", &format!("{}2", place.folder)] {
        assert_eq!(refused(outside), Refused::Outside, "{outside}");
    }
    // Only an administrator or a developer may make links.
    if symlink_dir(r"C:\Windows", place.path("Way out")).is_ok() {
        assert_eq!(refused(&place.path(r"Way out\win.ini")), Refused::Outside);
        assert_eq!(could_move(&place.allowed, &place.path("Way out")).unwrap_err(), Refused::Link);
        symlink_dir(place.path("Docs"), place.path("Short way")).unwrap();
        assert_eq!(item(&place.allowed, &place.path(r"Short way\Shopping.txt")).unwrap().path, path);
        fs::remove_dir(place.path("Way out")).unwrap();
        fs::remove_dir(place.path("Short way")).unwrap();
    }
}

#[test]
fn some_folders_can_never_be_allowed_or_moved() {
    let place = Place::new();
    let profile = scope::folder_of_windows(&FOLDERID_Profile).unwrap();
    for never in [r"C:\", r"C:\Windows", r"C:\Program Files", r"C:\ProgramData", &join(&profile, "AppData")] {
        assert_eq!(may_allow(never), Err(Refused::Outside), "{never}");
    }
    assert_eq!(may_allow(&place.path("Nowhere")), Err(Refused::Gone));
    assert_eq!(could_move(&place.allowed, &place.folder).unwrap_err(), Refused::Kept);
    let documents = known(Known::Documents).unwrap();
    assert_eq!(could_move(&Folders::default(), &documents).unwrap_err(), Refused::Kept);
    // PowerShell runs a script from this one each time it starts.
    assert_eq!(new_folder(&Folders::default(), &documents, "powershell").unwrap_err(), Refused::Outside);
}

#[test]
fn a_new_folder_is_made_once() {
    let place = Place::new();
    let (folder, is_new) = new_folder(&place.allowed, &place.folder, "Bills").unwrap();
    assert!(is_new && folder.folder && folder.path == place.path("Bills"));
    assert!(!new_folder(&place.allowed, &place.folder, "BILLS").unwrap().1);
    assert!(taken(&place.folder, "bills") && !taken(&place.folder, "Bills 2026"));
    assert!(matches!(new_folder(&place.allowed, &place.folder, "a?b"), Err(Refused::Path(_))));
}

#[test]
fn what_was_moved_can_go_back() {
    let place = Place::new();
    place.write(r"Down\a.txt", "A");
    place.write(r"Down\Photos\b.txt", "B");
    new_folder(&place.allowed, &place.folder, "New").unwrap();
    let before = place.all();
    let moves = [place.to(r"Down\a.txt", "New", "Apple.txt"), place.to(r"Down\Photos", "New", "Photos")];
    let moved = move_all(&place.allowed, &moves).unwrap();
    assert_eq!(place.names(), [r"New\Apple.txt", r"New\Photos\b.txt"]);
    assert_eq!(
        (moved[0].from.as_str(), moved[0].now.path.as_str()),
        (moves[0].from.as_str(), &*place.path(r"New\Apple.txt"))
    );
    // Also when the old folder is gone.
    fs::remove_dir(place.path("Down")).unwrap();
    for one in moved.iter().rev() {
        assert_eq!(put_back(&place.allowed, one), Back::Done);
    }
    assert_eq!(place.all(), before);
    assert_eq!(put_back(&place.allowed, &moved[0]), Back::Gone, "it is not there any more");

    // Only the letters of a name change.
    let renamed = move_all(&place.allowed, &[place.to(r"Down\a.txt", "Down", "A.TXT")]).unwrap();
    assert_eq!(place.names()[0], r"Down\A.TXT");
    assert_eq!(put_back(&place.allowed, &renamed[0]), Back::Done);
    assert_eq!(place.all(), before);
}

#[test]
fn undo_says_what_has_changed_meanwhile() {
    let place = Place::new();
    place.write("a.txt", "A");
    new_folder(&place.allowed, &place.folder, "New").unwrap();
    let moved = move_all(&place.allowed, &[place.to("a.txt", "New", "a.txt")]).unwrap().remove(0);
    fs::write(place.path(r"New\a.txt"), "A and more").unwrap();
    assert_eq!(put_back(&place.allowed, &moved), Back::Changed);
    let moved = move_all(&place.allowed, &[place.to("a.txt", "New", "a.txt")]).unwrap().remove(0);
    place.write("a.txt", "Another");
    assert_eq!(put_back(&place.allowed, &moved), Back::Renamed);
    let all = [("a (2).txt".to_owned(), "A and more".to_owned()), ("a.txt".to_owned(), "Another".to_owned())];
    assert_eq!(place.all(), all);
}

#[test]
fn a_move_is_done_completely_or_not_at_all() {
    let place = Place::new();
    place.write("a.txt", "A");
    place.write("b.txt", "B");
    place.write(r"Deep\c.txt", "C");
    place.write(r"New\d.txt", "D");
    let before = place.all();
    let refused = |moves: &[Move], said: &str| {
        let result = move_all(&place.allowed, moves).unwrap_err();
        assert!(result.summary.contains(said) && result.summary.ends_with(" Nothing was moved."), "{}", result.summary);
        assert_eq!(place.all(), before);
    };
    let first = place.to("a.txt", "New", "a.txt");
    {
        let _open = use_it(&place.path("b.txt"));
        refused(&[first.clone(), place.to("b.txt", "New", "b.txt")], "b.txt is open in");
        assert!(matches!(could_move(&place.allowed, &place.path("b.txt")), Err(Refused::InUse(_))));
    }
    {
        // Nobody sees beforehand that something in a folder is in use, so the first one has moved already.
        let _open = use_it(&place.path(r"Deep\c.txt"));
        refused(&[first.clone(), place.to("Deep", "New", "Deep")], "");
    }
    refused(&[first.clone(), place.to("b.txt", "New", "D.txt")], "There is already something called D.txt in New.");
    refused(&[first.clone(), place.to("b.txt", "New", "a.txt")], "There is already something called a.txt in New.");
    refused(&[first.clone(), place.to("Deep", "Deep", "Deeper")], "is to be moved itself");
    refused(&[place.to("Deep", "New", "Deep"), place.to(r"Deep\c.txt", "New", "c.txt")], "lies in the other");
    refused(&[first, place.to("b.txt", "Nowhere", "b.txt")], "Nowhere is not there any more.");
}

#[test]
fn another_disk_makes_no_difference() {
    // An administrator reaches the own disk in this way too, and for Windows it is another one then.
    let disks = [r"D:\", r"E:\", r"\\localhost\c$\Users\Public"];
    let (here, there) = (Place::new(), disks.into_iter().find_map(Place::on));
    let Some(there) = there else { return };
    here.write("a.txt", "A");
    here.write(r"Deep\b.txt", "B");
    here.write(r"Deep\Down\c.txt", "C");
    let before = here.all();
    let both = Folders { added: [&here, &there].map(|place| place.folder.clone()).to_vec(), ..here.allowed.clone() };
    let moves = ["a.txt", "Deep"].map(|name| Move { folder: there.folder.clone(), ..here.to(name, "", name) });
    let moved = move_all(&both, &moves).unwrap();
    assert_eq!((here.names(), there.all()), (Vec::new(), before.clone()));
    for one in &moved {
        assert_eq!(put_back(&both, one), Back::Done);
    }
    assert_eq!((here.all(), there.names()), (before.clone(), Vec::new()));

    // It can be copied, but not taken away. Then everything that has arrived goes back.
    let _open = use_it(&here.path(r"Deep\b.txt"));
    let refused = move_all(&both, &moves).unwrap_err();
    assert!(refused.summary.ends_with(" Nothing was moved."), "{}", refused.summary);
    assert_eq!((here.all(), there.names()), (before, Vec::new()));
    assert_eq!(fs::read_dir(&there.folder).unwrap().count(), 0, "not even an empty folder is left");
}

#[test]
fn the_recycle_bin_gives_everything_back() {
    let place = Place::new();
    place.write("a.txt", "A");
    place.write(r"Deep\Down\b.txt", "B");
    let before = place.all();
    for name in ["a.txt", "Deep"] {
        let path = place.path(name);
        assert_eq!(no_bin(&item(&place.allowed, &path).unwrap()), None);
        let recycled = recycle(&place.allowed, &path).unwrap();
        let note = file_rules::note_of(&recycled.now.path).expect("it lies in the bin");
        assert!(!Path::new(&path).exists() && Path::new(&recycled.now.path).exists() && Path::new(&note).exists());
        assert_eq!(put_back(&place.allowed, &recycled), Back::Done);
        assert!(!Path::new(&recycled.now.path).exists() && !Path::new(&note).exists());
        assert_eq!(put_back(&place.allowed, &recycled), Back::Gone);
    }
    assert_eq!(place.all(), before);
    let _open = use_it(&place.path("a.txt"));
    assert_eq!(recycle(&place.allowed, &place.path("a.txt")).unwrap_err().code, ResultCode::Failed);
    assert_eq!(place.all(), before);
}

#[test]
fn something_new_never_takes_the_place_of_something_old() {
    let place = Place::new();
    let notes = place.path(r"Own\Notes");
    let save = |content: &[u8]| save(&place.allowed, &notes, "List.md", content).unwrap();
    assert_eq!(
        [save(b"One"), save(b"Two")],
        [r"Own\Notes\List.md", r"Own\Notes\List (2).md"].map(|name| place.path(name))
    );
    append(&place.allowed, &join(&notes, "List.md"), "Milk\nBread").unwrap();
    let read = |most| read(&place.allowed, &join(&notes, "List.md"), most);
    assert_eq!(read(100).unwrap(), b"One\r\nMilk\r\nBread");
    assert_eq!(read(5).unwrap_err().code, ResultCode::NotSupported);
    assert_eq!(place.names(), [r"Own\Notes\List (2).md", r"Own\Notes\List.md"], "nothing unfinished is left");
    let outside = super::save(&place.allowed, r"C:\Windows\Temp", "a.txt", b"x").unwrap_err();
    assert_eq!(outside.code, ResultCode::OutOfScope);
}

#[test]
fn what_runs_is_told_from_what_only_shows() {
    let place = Place::new();
    let what = |name: &str| opening(&item(&place.allowed, &place.path(name)).unwrap());
    let harmless =
        "pdf docx xlsx pptx doc xls csv txt md rtf jpg png gif webp heic svg mp3 mp4 mkv wav zip html eml json";
    let wrong: Vec<&str> = harmless
        .split(' ')
        .filter(|ending| {
            place.write(&format!("a.{ending}"), "");
            what(&format!("a.{ending}")) != Opening::Shows
        })
        .collect();
    assert!(wrong.is_empty(), "these would need the button: {wrong:?}");
    for name in ["a.exe", "a.bat", "a.ps1", "a.msi", "a.reg", "a.iso"] {
        place.write(name, "");
        assert_eq!(what(name), Opening::Runs, "{name}");
    }
    place.write("Page.url", "[InternetShortcut]\r\nURL=https://example.com/\r\n");
    assert_eq!(what("Page.url"), Opening::Web("https://example.com/".to_owned()));
    place.write("File.url", "[InternetShortcut]\r\nURL=file:///C:/Windows/notepad.exe\r\n");
    assert_eq!(what("File.url"), Opening::Runs);
    // A document with a program in it, from this PC and from the internet
    place.write("a.docm", "");
    assert_eq!(what("a.docm"), Opening::Shows);
    fs::write(place.path("a.docm:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
    assert_eq!(what("a.docm"), Opening::Runs);
}

#[test]
fn the_index_follows_the_disk() {
    let (place, other) = (Place::new(), Place::new());
    place.write(r"Docs\Budget.xlsx", "1");
    place.write(r"Docs\node_modules\left.js", "1");
    place.hide("Secret.txt");
    other.write(r"Photos\Trip\beach.jpg", "123");
    let own = std::env::temp_dir().join(format!("index-trial-{}", random_text(6)));
    fs::create_dir(&own).unwrap();
    let index = Arc::new(Index::open(&own));
    let known = || {
        let hits = index.find(&Wanted::default(), 0).unwrap().into_iter();
        let mut all: Vec<_> =
            hits.map(|hit| (file_rules::below(&place.folder, &hit.path).to_owned(), hit.entry.size)).collect();
        all.sort();
        all
    };
    let is_soon = |expected: &[(&str, u64)]| {
        let is_so = || known().iter().map(|(name, size)| (name.as_str(), *size)).eq(expected.iter().copied());
        assert!(wait(SOON, is_so), "expected {expected:?}, and it is {:?}", known());
    };
    let keeper = Keeper::new(Arc::clone(&index), &place.allowed);
    is_soon(&[("Docs", 0), (r"Docs\Budget.xlsx", 1)]);
    place.write(r"Docs\List.txt", "12");
    place.hide(r"Docs\~$List.txt");
    is_soon(&[("Docs", 0), (r"Docs\Budget.xlsx", 1), (r"Docs\List.txt", 2)]);
    fs::rename(place.path("Docs"), place.path("Papers")).unwrap();
    is_soon(&[("Papers", 0), (r"Papers\Budget.xlsx", 1), (r"Papers\List.txt", 2)]);
    // It comes with everything in it, and Windows tells only of the folder.
    fs::rename(other.path("Photos"), place.path("Photos")).unwrap();
    fs::remove_dir_all(place.path("Papers")).unwrap();
    is_soon(&[("Photos", 0), (r"Photos\Trip", 0), (r"Photos\Trip\beach.jpg", 3)]);
    keeper.follow(&Folders { added: Vec::new(), ..place.allowed.clone() });
    is_soon(&[]);
    drop(keeper);
    // The threads let go of the database as soon as they have ended.
    assert!(wait(SOON, || Arc::strong_count(&index) == 1));
    drop(index);
    fs::remove_dir_all(own).unwrap();
}

#[test]
fn windows_says_who_opens_an_address() {
    let browser = web::program_for("https").expect("every Windows has a browser");
    assert!(!browser.name.is_empty() && (!browser.path.is_empty() || !browser.id.is_empty()), "{browser:?}");
    assert_eq!(web::program_for("nobody-knows-this"), None);
    let refused = web::open_address("nobody-knows-this:x").unwrap_err();
    assert_eq!(refused.code, ResultCode::NotFound);
}
