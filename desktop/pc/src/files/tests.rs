//! Tries everything on a real Windows, in a new folder in the user's profile that goes away afterwards. The folder for temporary files
//! would not do, because it belongs to those that are never allowed.

use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    os::windows::fs::{OpenOptionsExt, symlink_dir},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use beckon_core::{
    act::{
        index::{Index, Wanted},
        paths::{self, join},
        pc::{Back, Move, NoBin, Opening},
        scope::{Folders, Known, Refused},
    },
    secret::random_text,
};
use beckon_protocol::protocol::ResultCode;
use windows::{
    Win32::{
        Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_SHARE_READ},
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile},
            Registry::{HKEY_CURRENT_USER, REG_DWORD, RegDeleteKeyValueW, RegSetKeyValueW},
        },
        UI::Shell::{FOLDERID_Profile, IShellLinkW, ShellLink},
    },
    core::{HSTRING, Interface},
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

/// Another disk, if this PC has one. An administrator reaches the own disk in the last way too, and for Windows it is another one then.
fn elsewhere() -> Option<Place> {
    [r"D:\", r"E:\", r"\\localhost\c$\Users\Public"].into_iter().find_map(Place::on)
}

/// As Word holds a document: others may read it, and nobody may take it away.
fn use_it(path: &str) -> File {
    OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0).open(path).unwrap()
}

/// Does something, and prints what is in the two places whenever that changes: nobody has written down what the shell does on its way.
fn step_by_step<T>(here: &Place, there: &Place, work: impl FnOnce() -> T) -> T {
    let (folders, over) = ([here, there].map(|place| place.folder.clone()), Arc::new(AtomicBool::new(false)));
    let is_over = Arc::clone(&over);
    let look = thread::spawn(move || {
        let (begin, mut last) = (Instant::now(), Vec::new());
        while !is_over.load(Ordering::Relaxed) {
            let now = folders.each_ref().map(|top| {
                let mut all = Vec::new();
                scan::go_through(top, Instant::now() + SOON, |path, entry| {
                    all.push(format!("{} ({})", file_rules::below(top, path), entry.size));
                });
                all.sort();
                all
            });
            if last != now {
                println!("{:>5} ms, here: {:?}, there: {:?}", begin.elapsed().as_millis(), now[0], now[1]);
                last = now.to_vec();
            }
            thread::sleep(Duration::from_millis(1));
        }
    });
    let done = work();
    over.store(true, Ordering::Relaxed);
    look.join().unwrap();
    done
}

/// Opens a file as soon as something appears, and holds it until this is dropped.
fn use_it_when(appears: String, path: String) -> thread::JoinHandle<Option<File>> {
    thread::spawn(move || {
        wait(SOON, || Path::new(&appears).exists());
        OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0).open(path).ok()
    })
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
        // Whoever opens something has looked at it before, so a link can only have come in between.
        let refused = open(&place.allowed, &place.path(r"Short way\Shopping.txt"), true).unwrap_err();
        assert_eq!(refused.code, ResultCode::NotSupported);
        fs::remove_dir(place.path("Way out")).unwrap();
        fs::remove_dir(place.path("Short way")).unwrap();
    }
}

#[test]
fn a_name_that_means_another_one_to_the_shell_is_not_taken() {
    let place = Place::new();
    place.write(r"Bills\a.txt", "the one that the shell would take");
    // Other programs can make such a folder. Only a path that is taken as it stands leads there, or a link.
    let odd = format!(r"\\?\{}\Bills ", place.folder);
    fs::create_dir(&odd).unwrap();
    fs::write(format!(r"{odd}\a.txt"), "the one that was looked at").unwrap();
    if symlink_dir(&odd, place.path("Way")).is_ok() {
        let found = item(&place.allowed, &place.path(r"Way\a.txt"));
        println!("behind the link: {found:?}");
        assert_eq!(found, Err(Refused::Path(paths::Refused::Ending)));
    }
    fs::remove_dir_all(odd).unwrap();
}

#[test]
fn what_is_held_keeps_its_place() {
    let place = Place::new();
    let path = place.write(r"Docs\Deep\a.txt", "A");
    let grounds = scope::Grounds::now(&place.allowed);
    // Nobody can put a link in the place of a folder above, as long as this lasts.
    let held = grounds.existing(&path, scope::Use::Look).unwrap();
    let rename = |from: &str, to: &str| fs::rename(place.path(from), place.path(to));
    let above = [rename("Docs", "Other"), rename(r"Docs\Deep", r"Docs\Other")];
    println!("the folders above: {above:?}");
    assert!(above.iter().all(Result::is_err));
    // The file itself can be moved, or the shell could not do it either.
    rename(r"Docs\Deep\a.txt", r"Docs\Deep\b.txt").unwrap();
    drop(held);
    // A folder that something goes into stays where it is, also when nothing in it is open.
    let folder = grounds.folder(&place.path(r"Docs\Deep")).unwrap();
    assert!(rename(r"Docs\Deep", r"Docs\Other").is_err());
    drop(folder);
    rename(r"Docs\Deep", r"Docs\Other").unwrap();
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
    let Back::Renamed(there) = put_back(&place.allowed, &moved) else { panic!("its name was taken") };
    println!("it is back as {there}");
    assert!(Path::new(&there).exists() && there != moved.from);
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
    {
        // Not even the letters of a name stay behind.
        let _open = use_it(&place.path(r"Deep\c.txt"));
        refused(&[place.to("a.txt", "", "A.TXT"), place.to("Deep", "New", "Deep")], "");
    }
    refused(&[first.clone(), place.to("b.txt", "New", "D.txt")], "There is already something called D.txt in New.");
    refused(&[first.clone(), place.to("b.txt", "New", "a.txt")], "There is already something called a.txt in New.");
    refused(&[first.clone(), place.to("Deep", "Deep", "Deeper")], "is to be moved itself");
    refused(&[place.to("Deep", "New", "Deep"), place.to(r"Deep\c.txt", "New", "c.txt")], "lies in the other");
    refused(&[first, place.to("b.txt", "Nowhere", "b.txt")], "Nowhere is not there any more.");
}

#[test]
fn another_disk_makes_no_difference() {
    let (here, there) = (Place::new(), elsewhere());
    let Some(there) = there else { return };
    here.write("a.txt", "A");
    here.write(r"Deep\b.txt", "B");
    here.write(r"Deep\Down\c.txt", "C");
    let before = here.all();
    let both = Folders { added: [&here, &there].map(|place| place.folder.clone()).to_vec(), ..here.allowed.clone() };
    let moves = ["a.txt", "Deep"].map(|name| Move { folder: there.folder.clone(), ..here.to(name, "", name) });
    let moved = move_all(&both, &moves).unwrap();
    assert_eq!((here.names(), there.all()), (Vec::new(), before.clone()));
    {
        // It can be copied back, but not taken away there. Then all of it stays there.
        let _open = use_it(&there.path(r"Deep\b.txt"));
        assert_eq!(step_by_step(&here, &there, || put_back(&both, &moved[1])), Back::Failed);
        assert_eq!((here.names(), there.all()), (Vec::new(), before.clone()));
    }
    for one in &moved {
        assert_eq!(put_back(&both, one), Back::Done);
    }
    assert_eq!((here.all(), there.names()), (before.clone(), Vec::new()));

    // Somebody holds a file in the folder. That is seen before anything is copied.
    let _open = use_it(&here.path(r"Deep\b.txt"));
    let refused = step_by_step(&here, &there, || move_all(&both, &moves)).unwrap_err();
    assert_eq!(refused.summary, "b.txt is open in another program. It has to be closed first. Nothing was moved.");
    assert_eq!((here.all(), there.names()), (before, Vec::new()));
    assert_eq!(fs::read_dir(&there.folder).unwrap().count(), 0, "not even an empty folder is left");
}

#[test]
fn a_file_that_is_opened_on_the_way_makes_no_difference() {
    let (here, there) = (Place::new(), elsewhere());
    let Some(there) = there else { return };
    let both = Folders { added: [&here, &there].map(|place| place.folder.clone()).to_vec(), ..here.allowed.clone() };
    // The first file is so large that there is time to open another one.
    let large = "large ".repeat(10 << 20);
    here.write("a.txt", "A");
    here.write(r"Deep\0.txt", &large);
    here.write(r"Deep\b.txt", "B");
    here.write(r"Deep\Down\c.txt", "C");
    // The user has a copy of it with the same time, as Explorer makes them. That one is not the shell's.
    fs::copy(here.path(r"Deep\b.txt"), here.path(r"Deep\b - Copy.txt")).unwrap();
    // The same for a single file, which is opened while it is copied. A copy of it is there already.
    here.write("single.txt", &large);
    fs::copy(here.path("single.txt"), there.path("Mine.txt")).unwrap();
    let before = (here.all(), there.all());
    for (name, appears, opened) in [("Deep", "Deep", r"Deep\b.txt"), ("single.txt", "single.txt", "single.txt")] {
        let open = use_it_when(there.path(appears), here.path(opened));
        let moves = ["a.txt", name].map(|name| Move { folder: there.folder.clone(), ..here.to(name, "", name) });
        let moved = step_by_step(&here, &there, || move_all(&both, &moves));
        let open = open.join().unwrap();
        println!("{name}: opened on the way: {}, and then: {moved:?}", open.is_some());
        match moved {
            Err(refused) => {
                assert!(refused.summary.ends_with(" Nothing was moved."), "{}", refused.summary);
            }
            // The shell was faster, or it could take the file away all the same.
            Ok(moved) => {
                drop(open);
                assert!(moved.iter().all(|one| put_back(&both, one) == Back::Done));
            }
        }
        // The names first: a whole file would be too much to read.
        assert_eq!((here.names(), there.names()), (names_of(&before.0), names_of(&before.1)), "{name}");
        assert!((here.all(), there.all()) == before, "{name}: something has another content");
    }
}

fn names_of(all: &[(String, String)]) -> Vec<String> {
    all.iter().map(|(name, _)| name.clone()).collect()
}

/// One trial changes the settings of the bin, and no other may use it meanwhile.
static BIN: Mutex<()> = Mutex::new(());

/// Another setting for the bin of a disk, until this is dropped.
struct Setting {
    key: String,
    name: &'static str,
    before: Option<u32>,
}

impl Setting {
    fn to(key: &str, name: &'static str, value: u32) -> Self {
        let before = why::number(HKEY_CURRENT_USER, key, name);
        write_number(key, name, value);
        Self { key: key.to_owned(), name, before }
    }
}

impl Drop for Setting {
    fn drop(&mut self) {
        match self.before {
            Some(before) => write_number(&self.key, self.name, before),
            // SAFETY: the texts live until the call returns.
            None => unsafe {
                let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(&self.key), &HSTRING::from(self.name));
            },
        }
    }
}

fn write_number(key: &str, name: &str, value: u32) {
    let (key, name, value) = (HSTRING::from(key), HSTRING::from(name), value.to_le_bytes());
    // SAFETY: the texts and the number live until the call returns, and the number has four bytes.
    let _ = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, &name, REG_DWORD.0, Some(value.as_ptr().cast()), 4) };
}

#[test]
fn nothing_gets_past_the_recycle_bin() {
    let _only_one = BIN.lock().unwrap_or_else(PoisonError::into_inner);
    let place = Place::new();
    let settings = bin::settings_of_the_bin(&place.folder).expect("the own disk has a bin");
    for (name, value, why) in [("NukeOnDelete", 1, NoBin::Off), ("MaxCapacity", 1, NoBin::TooLarge)] {
        let path = place.write("a.txt", &"large ".repeat(1 << 20));
        let _changed = Setting::to(&settings, name, value);
        assert_eq!(no_bin(&item(&place.allowed, &path).unwrap(), Duration::from_secs(2)), Some(why));
        assert_eq!(recycle(&place.allowed, &path).unwrap_err().code, ResultCode::NotSupported);
        assert!(Path::new(&path).exists());
        // Our own look comes first, and it reads what nobody has documented. If it misses something, the shell alone has to keep the
        // promise.
        let asked = path.clone();
        let shell = shell::with_shell(SOON, move || bin::shell_recycles(&asked)).expect("it answers in time");
        println!("{name} = {value}, and the shell says: {shell:?}");
        let is_in_the_bin = shell.is_ok_and(|now| file_rules::in_the_bin(&now) && Path::new(&now).exists());
        assert!(Path::new(&path).exists() || is_in_the_bin, "{name}: the file is gone for good");
    }
}

#[test]
fn the_recycle_bin_takes_what_is_out_of_the_ordinary() {
    let _only_one = BIN.lock().unwrap_or_else(PoisonError::into_inner);
    let place = Place::new();
    let read_only = |path: &str| {
        let mut marks = fs::metadata(path).unwrap().permissions();
        marks.set_readonly(true);
        fs::set_permissions(path, marks).unwrap();
    };
    read_only(&place.write("बिजली बिल 💡.txt", "read-only"));
    for number in 0..1_000 {
        place.write(&format!(r"Many\{}\{number}.txt", number / 100), "x");
    }
    read_only(&place.path(r"Many\0\7.txt"));
    place.hide(r"Many\1\hidden.txt");
    let before = place.all();
    for name in ["बिजली बिल 💡.txt", "Many"] {
        let (path, begin) = (place.path(name), Instant::now());
        let recycled = recycle(&place.allowed, &path).unwrap();
        println!("{name} went into the bin in {:?}: {recycled:?}", begin.elapsed());
        assert!(!Path::new(&path).exists());
        assert_eq!(put_back(&place.allowed, &recycled), Back::Done);
    }
    assert_eq!(place.all(), before);
}

#[test]
fn what_lies_too_deep_stays_where_it_is() {
    let place = Place::new();
    let deep = format!(r"Deep\{}", ["a folder with a long name"; 12].join(r"\"));
    fs::create_dir_all(format!(r"\\?\{}", place.path(&deep))).unwrap();
    let path = place.path(&format!(r"{deep}\a.txt"));
    fs::write(format!(r"\\?\{path}"), "A").unwrap();
    // It can be looked at, but the shell can do nothing with it.
    assert_eq!(item(&place.allowed, &path).unwrap().path, path);
    for name in [&path, &place.path("Deep")] {
        assert_eq!(no_bin(&item(&place.allowed, name).unwrap(), Duration::from_secs(2)), Some(NoBin::TooLong));
        assert_eq!(recycle(&place.allowed, name).unwrap_err().code, ResultCode::NotSupported);
    }
    let refused = move_all(&place.allowed, &[Move { from: path, ..place.to("", "", "a.txt") }]).unwrap_err();
    println!("a file that lies too deep: {}", refused.summary);
    assert!(refused.summary.ends_with(" Nothing was moved."));
    // The folder itself has a short path.
    new_folder(&place.allowed, &place.folder, "New").unwrap();
    match move_all(&place.allowed, &[place.to("Deep", "New", "Deep")]) {
        Ok(moved) => assert_eq!(put_back(&place.allowed, &moved[0]), Back::Done),
        Err(refused) => println!("a folder with such a file in it: {}", refused.summary),
    }
    assert_eq!(place.names(), [format!(r"{deep}\a.txt")]);
}

#[test]
fn the_recycle_bin_gives_everything_back() {
    let _only_one = BIN.lock().unwrap_or_else(PoisonError::into_inner);
    let place = Place::new();
    place.write("a.txt", "A");
    place.write(r"Deep\Down\b.txt", "B");
    let before = place.all();
    for name in ["a.txt", "Deep"] {
        let path = place.path(name);
        assert_eq!(no_bin(&item(&place.allowed, &path).unwrap(), Duration::from_secs(2)), None);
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

fn shortcut(path: &str, target: &str, words: &str) {
    let texts = [path, target, words].map(HSTRING::from);
    let made = shell::with_shell(SOON, move || -> windows::core::Result<()> {
        let [path, target, words] = texts;
        // SAFETY: the texts live until the calls return, and the objects free themselves.
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&target)?;
            link.SetArguments(&words)?;
            link.cast::<IPersistFile>()?.Save(&path, true)
        }
    });
    made.expect("it answers in time").unwrap();
}

#[test]
fn a_shortcut_is_what_it_leads_to() {
    let place = Place::new();
    let (bill, folder) = (place.write(r"Bills\दूध.pdf", ""), place.path("Bills"));
    let program = r"C:\Windows\System32\notepad.exe";
    for (target, words, expected) in [
        (bill.as_str(), "", Opening::Instead(bill.clone())),
        (&folder, "", Opening::Instead(folder.clone())),
        (program, "", Opening::Runs),
        // More than a plain path
        (&bill, "/print", Opening::Runs),
    ] {
        let path = place.path("Shortcut.lnk");
        shortcut(&path, target, words);
        assert_eq!(opening(&item(&place.allowed, &path).unwrap()), expected, "{target} {words}");
    }
}

/// The index of a place, and who keeps it.
struct Followed {
    keeper: Keeper,
    index: Arc<Index>,
    /// The folder of its database.
    own: PathBuf,
}

impl Followed {
    fn new(place: &Place) -> Self {
        let own = std::env::temp_dir().join(format!("index-trial-{}", random_text(6)));
        fs::create_dir(&own).unwrap();
        let index = Arc::new(Index::open(&own));
        Self { keeper: Keeper::new(Arc::clone(&index), &place.allowed), index, own }
    }

    fn end(self) {
        let Self { keeper, index, own } = self;
        drop(keeper);
        // The threads let go of the database as soon as they have ended.
        assert!(wait(SOON, || Arc::strong_count(&index) == 1));
        drop(index);
        fs::remove_dir_all(own).unwrap();
    }
}

#[test]
fn a_program_that_writes_all_the_time_does_not_hold_up_the_index() {
    let place = Place::new();
    let log = place.write("program.log", "");
    let followed = Followed::new(&place);
    let knows =
        |name: &str| followed.index.find(&Wanted::default(), 0).unwrap().iter().any(|hit| hit.entry.name == name);
    assert!(wait(SOON, || knows("program.log")));
    let over = Arc::new(AtomicBool::new(false));
    let is_over = Arc::clone(&over);
    let busy = thread::spawn(move || {
        let mut lines = 0;
        while !is_over.load(Ordering::Relaxed) {
            // Windows tells of it when the file is closed. Without any pause, that would be more than it can tell.
            OpenOptions::new().append(true).open(&log).unwrap().write_all(b"one more line\n").unwrap();
            thread::sleep(Duration::from_millis(1));
            lines += 1;
        }
        lines
    });
    thread::sleep(Duration::from_secs(1));
    place.write("Bill.pdf", "1");
    let begin = Instant::now();
    let is_known = wait(Duration::from_secs(5), || knows("Bill.pdf"));
    let took = begin.elapsed();
    over.store(true, Ordering::Relaxed);
    println!("known after {took:?}, and the other one has written {} times", busy.join().unwrap());
    assert!(is_known);
    followed.end();
}

#[test]
fn the_index_knows_everything_after_a_flood() {
    let place = Place::new();
    place.write("first.txt", "");
    let followed = Followed::new(&place);
    assert!(wait(SOON, || followed.index.count() == 1));
    let begin = Instant::now();
    for number in 0..5_000 {
        place.write(&format!(r"Many\{}\{number}.txt", number / 100), "x");
    }
    // If Windows cannot tell everything, the folder is looked through once more, after a pause.
    let is_whole = wait(Duration::from_secs(150), || followed.index.count() == 1 + 1 + 50 + 5_000);
    println!("{} of 5052 are known after {:?}", followed.index.count(), begin.elapsed());
    assert!(is_whole);
    followed.end();
}

/// The owner has deleted two downloads, brought them back in the window "Activity", and was told that they are not there.
#[test]
fn what_comes_back_from_the_bin_is_found_again() {
    let place = Place::new();
    let names = ["Product_0.3.1_x64-setup.exe", "Electricity bill.pdf"];
    for name in names {
        // As a browser leaves a file from the web.
        let path = place.write(name, "made up");
        fs::write(format!("{path}:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
    }
    let followed = Followed::new(&place);
    let knows =
        |name: &str| followed.index.find(&Wanted::default(), 0).unwrap().iter().any(|hit| hit.entry.name == name);
    assert!(wait(SOON, || names.into_iter().all(knows)));
    for (pause, at_once) in [(0, true), (0, false), (100, true), (600, false), (1_500, true), (1_500, false)] {
        let moved: Vec<_> = names.iter().map(|name| recycle(&place.allowed, &place.path(name)).unwrap()).collect();
        moved.iter().for_each(|one| followed.index.gone(&one.from).unwrap());
        assert!(!names.into_iter().any(knows), "it is in the bin");
        thread::sleep(Duration::from_millis(pause));
        for one in &moved {
            assert_eq!(put_back(&place.allowed, one), Back::Done);
            if at_once {
                // The app writes down what it has done itself, before Windows tells of it.
                let Item { folder, size, changed, created, cloud, .. } = item(&place.allowed, &one.from).unwrap();
                let name = name_of(&one.from).to_owned();
                followed.index.put(&place.folder, &Entry { name, folder, cloud, size, changed, created }).unwrap();
            }
        }
        let begin = Instant::now();
        assert!(wait(SOON, || names.into_iter().all(knows)), "back after {pause} ms, and not known");
        println!("restored after {pause} ms, known after {:?}", begin.elapsed());
        thread::sleep(Duration::from_millis(1_500));
        assert!(names.into_iter().all(knows), "restored after {pause} ms, and forgotten again");
    }
    followed.end();
}

/// What the disk itself says has to be the same as what the index would hold. Otherwise a search would show what is hidden.
#[test]
fn a_look_into_a_folder_shows_what_the_index_knows() {
    let place = Place::new();
    place.write(r"Docs\Budget.xlsx", "1");
    place.write(r"Docs\node_modules\left.js", "1");
    place.write(r"Docs\Deep\list.txt", "1");
    place.hide(r"Docs\~$Budget.xlsx");
    let followed = Followed::new(&place);
    assert!(wait(SOON, || followed.index.count() == 4));
    let names = |folder: &str| {
        let mut all: Vec<_> =
            inside(&place.allowed, &place.path(folder)).unwrap().into_iter().map(|entry| entry.name).collect();
        all.sort();
        all
    };
    assert_eq!(names("Docs"), ["Budget.xlsx", "Deep"]);
    assert!(names(r"Docs\node_modules").is_empty());
    for (folder, entries) in [("", 1), ("Docs", 2)] {
        let folder = if folder.is_empty() { place.folder.clone() } else { place.path(folder) };
        let entries = (inside(&place.allowed, &folder).unwrap(), entries);
        assert_eq!(entries.0.len(), entries.1, "{folder}");
        followed.index.learn(&folder, &entries.0).unwrap();
    }
    assert_eq!(followed.index.count(), 4, "nothing stands in it twice");
    assert_eq!(inside(&place.allowed, r"C:\Windows"), Err(Refused::Outside));
    assert_eq!(inside(&place.allowed, &place.path("Nowhere")), Err(Refused::Gone));
    followed.end();
}

#[test]
fn the_index_follows_the_disk() {
    let (place, other) = (Place::new(), Place::new());
    place.write(r"Docs\Budget.xlsx", "1");
    place.write(r"Docs\node_modules\left.js", "1");
    place.hide("Secret.txt");
    other.write(r"Photos\Trip\beach.jpg", "123");
    let followed = Followed::new(&place);
    let known = || {
        let hits = followed.index.find(&Wanted::default(), 0).unwrap().into_iter();
        let mut all: Vec<_> =
            hits.map(|hit| (file_rules::below(&place.folder, &hit.path).to_owned(), hit.entry.size)).collect();
        all.sort();
        all
    };
    let is_soon = |expected: &[(&str, u64)]| {
        let is_so = || known().iter().map(|(name, size)| (name.as_str(), *size)).eq(expected.iter().copied());
        assert!(wait(SOON, is_so), "expected {expected:?}, and it is {:?}", known());
    };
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
    followed.keeper.follow(&Folders { added: Vec::new(), ..place.allowed.clone() });
    is_soon(&[]);
    followed.end();
}

#[test]
fn windows_says_who_opens_an_address() {
    let browser = web::program_for("https").expect("every Windows has a browser");
    assert!(!browser.name.is_empty() && (!browser.path.is_empty() || !browser.id.is_empty()), "{browser:?}");
    assert_eq!(web::program_for("nobody-knows-this"), None);
    let refused = web::open_address("nobody-knows-this:x").unwrap_err();
    assert_eq!(refused.code, ResultCode::NotFound);
}
