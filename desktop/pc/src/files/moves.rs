//! Moving and renaming with `IFileOperation` (action 16): all of it or nothing. The new names are chosen before, because the shell's
//! own choice for a name that is taken may be another one. What really happened is what is on the disk afterwards.

use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    io::ErrorKind,
    rc::Rc,
    time::{Duration, Instant},
};

use beckon_core::act::{
    paths::{self, holds, join, same, split},
    pc::{Item, Move, Moved},
    results::{Or, count, listed, not, short},
    scope::{Folders, Refused},
};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::E_ABORT,
        Storage::FileSystem::{DELETE, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, GetDiskFreeSpaceExW},
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::Shell::{
            FOF_NO_CONNECTED_ELEMENTS, FOF_NO_UI, FOF_RENAMEONCOLLISION, FOFX_ADDUNDORECORD, FOFX_EARLYFAILURE,
            FOFX_NOCOPYHOOKS, FOFX_PRESERVEFILEEXTENSIONS, FileOperation, IFileOperation, IFileOperationProgressSink,
            IFileOperationProgressSink_Impl, IShellItem,
        },
    },
    core::{Error, HRESULT, HSTRING, PCWSTR, Ref, Result, implement},
};

use super::{
    back::{bring, remove_copy},
    disk::{ALL, Found, exact, is_there, item_at, list, open, rename},
    name_of,
    scan::go_through,
    scope::{Grounds, Held, Use, is_really_far},
    why::{trouble, trouble_with_folder, with_names},
};
use crate::{
    file_rules,
    shell::{self, Pulse},
};

/// On its own disk, everything moves at once. To another one, it takes as long as it takes, as long as it goes on. If it stands still, it is
/// stopped, and all of it goes back.
pub fn move_all(allowed: &Folders, moves: &[Move]) -> Or<Vec<Moved>> {
    let (allowed, moves, pulse) = (allowed.clone(), moves.to_vec(), Pulse::default());
    let goes_on = pulse.clone();
    shell::with_shell_while(&pulse, move || work(&Grounds::now(&allowed), &moves, &goes_on)).unwrap_or_else(|| {
        Err(not(ResultCode::Timeout, "Windows has not answered in time, so it is not known what became of the files."))
    })
}

fn work(grounds: &Grounds, moves: &[Move], pulse: &Pulse) -> Or<Vec<Moved>> {
    let nothing = |why| add(why, " Nothing was moved.");
    let wishes = moves.iter().map(|one| Wish::of(grounds, one)).collect::<Or<Vec<_>>>().map_err(nothing)?;
    let far = fit_together(&wishes).and_then(|()| Far::look(&wishes)).map_err(nothing)?;
    let ways: Vec<Way> = wishes.iter().map(Wish::way).collect();
    let report = run(&wishes, &ways, pulse);
    // On some disks, a file that was moved away disappears only when nobody holds it any more.
    drop(wishes);
    far.remove_second_copies(&report);
    let moved: Vec<Option<Moved>> = ways.iter().map(|way| way.end(&report)).collect();
    let Some(first) = moved.iter().position(Option::is_none) else {
        return Ok(moved.into_iter().flatten().collect());
    };
    // Half of it is worse than nothing (11.5).
    let back = ways.iter().zip(&moved).rev().filter(|(way, moved)| !way.back(moved.as_ref(), pulse));
    let stuck: Vec<&Way> = back.map(|(way, _)| way).collect();
    Err(report.sentence(&ways[first], &stuck))
}

fn add(mut result: ActionResult, more: &str) -> ActionResult {
    result.summary.push_str(more);
    result
}

fn failed(summary: String) -> ActionResult {
    not(ResultCode::Failed, summary)
}

/// One thing to move. It and its new folder are held until it is done.
struct Wish {
    item: Held,
    folder: Held,
    name: String,
}

impl Wish {
    fn of(grounds: &Grounds, one: &Move) -> Or<Self> {
        let old = name_of(&one.from);
        let item = grounds.existing(&one.from, Use::Move).map_err(|why| with_names(why, &one.from).result(old))?;
        let folder = grounds.folder(&one.folder).map_err(|why| why.result(name_of(&one.folder)))?;
        let is_right = if one.name == name_of(&item.item.path) { Ok(()) } else { paths::check_new_name(&one.name) };
        let is_right = is_right.map_err(Refused::Path).and_then(|()| grounds.path_in(&folder, &one.name));
        is_right.map_err(|why| why.result(&one.name))?;
        // Whether something may come into the folder at all. This too changes nothing.
        let adds = if item.item.folder { FILE_ADD_SUBDIRECTORY } else { FILE_ADD_FILE };
        drop(open(&folder.item.path, adds, ALL, true).map_err(|error| trouble(error, &folder.item.path))?);
        Ok(Self { item, folder, name: one.name.clone() })
    }

    fn way(&self) -> Way {
        Way { before: self.item.item.clone(), plain: self.item.plain_path(), target: self.target() }
    }

    /// Whether it goes to another disk or another share, where it has to be copied.
    fn is_far(&self) -> bool {
        disk_of(&self.item) != disk_of(&self.folder)
    }

    /// How much goes to another disk, and the new and the old place of each file, or none if there was no time to see all of them. Each is
    /// copied there, and then taken away here by itself. So nobody may hold any of them: in the middle, that would be found out late, and
    /// take long there and back.
    fn files(&self, until: Instant) -> Or<(u64, HashMap<String, String>)> {
        let (item, target) = (&self.item.item, self.target());
        if !item.folder {
            return Ok((item.size, HashMap::from([(target, item.path.clone())])));
        }
        let (mut size, mut files, mut held) = (0, HashMap::new(), None);
        let is_all = go_through(&item.path, until, |path, entry| {
            size += entry.size;
            if !entry.folder {
                files.insert(join(&target, file_rules::below(&item.path, path)), path.to_owned());
            }
            if held.is_none() && Instant::now() < until {
                // This asks for the right and changes nothing. What has gone meanwhile is in nobody's way.
                let error = open(path, DELETE, ALL, false).err().filter(|error| error.kind() != ErrorKind::NotFound);
                held = error.map(|error| trouble(error, path));
            }
        });
        if !is_all {
            files.clear();
        }
        held.map_or(Ok((size, files)), Err)
    }

    fn target(&self) -> String {
        join(&self.folder.item.path, &self.name)
    }

    fn real_target(&self) -> String {
        join(&self.folder.real, &self.name)
    }

    /// For a sentence.
    fn called(&self) -> String {
        short(name_of(&self.item.item.path))
    }
}

/// `\device\harddiskvolume5`, or `\device\mup\server\share`
fn disk_of(held: &Held) -> Vec<String> {
    let names = if is_really_far(&held.real) { 5 } else { 3 };
    held.real.split('\\').take(names).map(str::to_lowercase).collect()
}

/// Whether all of it can be done together, and no name is taken. If only the letters of its own name change, that name is free.
fn fit_together(wishes: &[Wish]) -> Or<()> {
    for (at, wish) in wishes.iter().enumerate() {
        let (name, folder) = (wish.called(), short(name_of(&wish.folder.item.path)));
        if let Some(moving) = wishes.iter().find(|other| holds(&other.item.real, &wish.folder.real)) {
            let moving = moving.called();
            return Err(failed(format!("{name} cannot go into {folder}, because {moving} is to be moved itself.")));
        }
        for other in &wishes[..at] {
            if same(&other.item.real, &wish.item.real) {
                return Err(failed(format!("{name} is in the list twice.")));
            }
            if holds(&other.item.real, &wish.item.real) || holds(&wish.item.real, &other.item.real) {
                let other = other.called();
                return Err(failed(format!("One of {name} and {other} lies in the other, so only one can be moved.")));
            }
        }
        let target = wish.real_target();
        let is_taken = !same(&target, &wish.item.real) && is_there(&wish.target());
        if is_taken || wishes[..at].iter().any(|other| same(&other.real_target(), &target)) {
            return Err(failed(format!("There is already something called {} in {folder}.", short(&wish.name))));
        }
    }
    Ok(())
}

/// What goes to another disk, where it is copied file by file.
#[derive(Default)]
struct Far {
    /// The new place of each file, and the old one.
    files: HashMap<String, String>,
    /// Folders that go there with everything in them, at their new place.
    trees: Vec<String>,
    /// The folders into which something goes.
    folders: HashSet<String>,
    /// What was in them before, and whatever else has been asked for.
    others: HashSet<String>,
}

impl Far {
    /// Fails if there is not enough room, or if somebody holds one of the files.
    fn look(wishes: &[Wish]) -> Or<Self> {
        let until = Instant::now() + Duration::from_secs(10);
        let mut far = Self { others: wishes.iter().map(Wish::target).collect(), ..Self::default() };
        let mut sizes = HashMap::<_, u64>::new();
        for wish in wishes.iter().filter(|wish| wish.is_far()) {
            let (size, files) = wish.files(until)?;
            let all = sizes.entry(disk_of(&wish.folder)).or_default();
            *all += size;
            if *all > room_in(&wish.folder) {
                return Err(failed("There is not enough room on that disk.".to_owned()));
            }
            // Without all the names, nobody could say what is new in it.
            if wish.item.item.folder && !files.is_empty() {
                far.trees.push(wish.target());
            }
            far.files.extend(files);
            let folder = &wish.folder.item.path;
            if !far.folders.contains(folder)
                && let Ok(others) = list(folder)
            {
                far.others.extend(others.iter().map(|other| join(folder, &other.entry.name)));
                far.folders.insert(folder.clone());
            }
        }
        Ok(far)
    }

    /// If the shell cannot take a file away here, it copies it to the other disk once more, as "b - Copy.txt". Such a copy has a name that
    /// was not there before and that nobody has asked for, and a file with the same content belongs beside it.
    fn remove_second_copies(&self, report: &Report) {
        let is_new = |path: &str| !self.files.contains_key(path) && !self.others.contains(path);
        let (mut new, until) = (Vec::new(), Instant::now() + Duration::from_secs(30));
        for tree in &self.trees {
            go_through(tree, until, |path, entry| {
                if !entry.folder && is_new(path) {
                    new.push(path.to_owned());
                }
            });
        }
        for folder in &self.folders {
            for Found { entry, .. } in list(folder).unwrap_or_default() {
                let path = join(folder, &entry.name);
                // The shell chooses another name too if somebody has taken the right one in the last moment.
                if !entry.folder && is_new(&path) && !report.has_chosen(&entry.name) {
                    new.push(path);
                }
            }
        }
        for copy in new {
            let beside = self.files.iter().filter(|(there, _)| folder_of(there) == folder_of(&copy));
            // The first one is still at its old place, unless it could go in the end.
            let _ = beside.flat_map(|(there, here)| [here, there]).any(|other| remove_copy(&copy, other));
        }
    }
}

fn folder_of(path: &str) -> &str {
    split(path).map_or(path, |(folder, _)| folder)
}

/// As much as possible if Windows does not say it.
fn room_in(folder: &Held) -> u64 {
    let mut free = u64::MAX;
    let folder = HSTRING::from(exact(&folder.item.path));
    // SAFETY: the text lives until the call returns, and Windows writes only into `free`.
    let _ = unsafe { GetDiskFreeSpaceExW(&folder, Some(&raw mut free), None, None) };
    free
}

/// What was to happen with one thing, without holding it.
struct Way {
    before: Item,
    /// The old place without any link in it, as the shell gets it.
    plain: String,
    target: String,
}

impl Way {
    /// Where it is now, if it has arrived and nothing was left behind.
    fn end(&self, report: &Report) -> Option<Moved> {
        // Somebody may have taken the name in the last moment. Then the shell has chosen another one, and says so.
        let told = report.items.iter().filter(|one| one.how.is_ok() && same(&one.from, &self.plain));
        let told = told.filter_map(|one| Some(join(split(&self.target)?.0, name_of(one.to.as_deref()?))));
        let there: Vec<Item> = told.chain([self.target.clone()]).filter_map(|place| item_at(&place)).collect();
        let is_it = |now: &&Item| file_rules::is_same(&self.before, now);
        let is_like_it = |now: &&Item| file_rules::arrived(&self.before, now);
        let mut now = there.iter().find(is_it).or_else(|| there.iter().find(is_like_it))?.clone();
        // The shell may understand a name in another way than the disk, for example when Explorer hides the endings. Or this is a second
        // copy, and the first one has the right name.
        if now.path != self.target && (rename(&now.path, &self.target).is_ok() || remove_copy(&now.path, &self.target))
        {
            now = item_at(&self.target)?;
        }
        // On some disks, a deleted file is there until the last program has let go of it.
        let is_whole =
            same(&now.path, &self.before.path) || shell::wait(Duration::from_secs(2), || !is_there(&self.before.path));
        is_whole.then(|| Moved { from: self.before.path.clone(), now })
    }

    /// Whether it is at its old place, after it was brought back there if it had to be.
    fn back(&self, moved: Option<&Moved>, pulse: &Pulse) -> bool {
        match moved {
            // Only the letters of its name have changed, or nothing at all.
            Some(Moved { from, now }) if same(&now.path, from) => now.path == *from || rename(&now.path, from).is_ok(),
            Some(Moved { from, now }) => bring(&now.path, from, pulse),
            // A part of it may have arrived. The name was free before, so whatever has it now came from there.
            None => bring(&self.target, &self.before.path, pulse),
        }
    }
}

/// What the shell says while it works. It is only a hint: it may say that all is well although something was left out.
#[derive(Default)]
struct Report {
    /// What has become of the things that were asked for, and what did not work. It may tell the same thing twice.
    items: Vec<Told>,
    error: Option<Error>,
    /// It has stood still, so it was stopped.
    late: bool,
}

struct Told {
    from: String,
    to: Option<String>,
    how: HRESULT,
}

impl Report {
    /// Whether the shell has given this name to something that was asked for.
    fn has_chosen(&self, name: &str) -> bool {
        self.items.iter().any(|one| one.how.is_ok() && one.to.as_deref().is_some_and(|to| name_of(to) == name))
    }

    /// Why nothing was moved, and what could not be brought back.
    fn sentence(&self, first: &Way, stuck: &[&Way]) -> ActionResult {
        let told = self.items.iter().find(|one| one.how.is_err()).map(|one| (Error::from(one.how), &one.from));
        let told = told.or_else(|| Some((self.error.clone()?, &first.plain)));
        let why = match told {
            _ if self.late => not(ResultCode::Timeout, "Nothing went on for three minutes, so it was stopped."),
            None => failed(format!("Windows has not moved {}.", short(name_of(&first.plain)))),
            // The shell may tell of a single file in a folder.
            Some((error, path)) if !path.is_empty() && !same(path, &first.plain) => trouble(error, path),
            Some((error, _)) if first.before.folder => trouble_with_folder(error, &first.plain),
            Some((error, _)) => trouble(error, &first.plain),
        };
        if stuck.is_empty() {
            return add(why, " Nothing was moved.");
        }
        let names: Vec<String> = stuck.iter().map(|way| short(name_of(&way.plain))).collect();
        let names = if names.len() > 3 { count(names.len(), "file", "files") } else { listed(&names) };
        add(why, &format!(" {names} could not be brought back completely, and may be in the new folder now."))
    }
}

/// Lets the shell move everything, or stop at the first thing that does not work.
fn run(wishes: &[Wish], ways: &[Way], pulse: &Pulse) -> Report {
    let report = Rc::new(RefCell::new(Report::default()));
    let asked = ways.iter().map(|way| way.plain.to_lowercase()).collect();
    let sink = Sink { report: Rc::clone(&report), asked, pulse: pulse.clone(), so_far: Cell::default() };
    let error = perform(wishes, &sink.into()).err();
    let mut report = report.take();
    report.error = error;
    report
}

fn perform(wishes: &[Wish], sink: &IFileOperationProgressSink) -> Result<()> {
    // SAFETY: everything belongs to this thread and frees itself, and the texts live until the operation is over.
    unsafe {
        let shell: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        // No window and no question. "Yes to all" is a part of that, and without RENAMEONCOLLISION it would overwrite. A web page does
        // not take its folder "page_files" along, because nobody has asked for that.
        shell.SetOperationFlags(
            FOF_NO_UI
                | FOFX_EARLYFAILURE
                | FOF_RENAMEONCOLLISION
                | FOFX_PRESERVEFILEEXTENSIONS
                | FOF_NO_CONNECTED_ELEMENTS
                | FOFX_NOCOPYHOOKS
                | FOFX_ADDUNDORECORD,
        )?;
        for wish in wishes.iter().filter(|wish| wish.item.real != wish.real_target()) {
            let (item, name) = (shell::item(&wish.item.plain_path())?, HSTRING::from(wish.name.as_str()));
            if split(&wish.item.real).is_some_and(|(folder, _)| same(folder, &wish.folder.real)) {
                shell.RenameItem(&item, &name, None)?;
            } else {
                shell.MoveItem(&item, &shell::item(&wish.folder.plain_path())?, &name, None)?;
            }
        }
        let number = shell.Advise(sink)?;
        let performed = shell.PerformOperations();
        let is_cut = shell.GetAnyOperationsAborted().is_ok_and(|is_cut| is_cut.as_bool());
        let _ = shell.Unadvise(number);
        performed.and(if is_cut { Err(E_ABORT.into()) } else { Ok(()) })
    }
}

/// Listens to the shell, and stops it if it stands still. It belongs to the thread that has made it, and says so.
#[implement(IFileOperationProgressSink, Agile = false)]
struct Sink {
    report: Rc<RefCell<Report>>,
    /// The old places of the things that were asked for, in small letters. The shell also tells of each file in a folder.
    asked: HashSet<String>,
    pulse: Pulse,
    /// How far it has come, in the shell's own measure.
    so_far: Cell<u32>,
}

impl Sink {
    fn note(&self, from: Ref<IShellItem>, how: HRESULT, to: Ref<IShellItem>) -> Result<()> {
        let path = |item: Ref<IShellItem>| item.as_ref().and_then(|item| shell::path_of(item).ok());
        // The shell may come back here while it looks up a path. So both are ready before the report is touched.
        let told = Told { from: path(from).unwrap_or_default(), to: path(to), how };
        if told.how.is_err() || self.asked.contains(&told.from.to_lowercase()) {
            self.report.borrow_mut().items.push(told);
        }
        self.pulse.beat();
        Ok(())
    }

    fn may_go_on(&self) -> Result<()> {
        if !self.pulse.must_stop() {
            return Ok(());
        }
        self.report.borrow_mut().late = true;
        Err(E_ABORT.into())
    }
}

impl IFileOperationProgressSink_Impl for Sink_Impl {
    fn StartOperations(&self) -> Result<()> {
        Ok(())
    }
    fn FinishOperations(&self, _: HRESULT) -> Result<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        self.may_go_on()
    }
    fn PostRenameItem(
        &self,
        _: u32,
        from: Ref<IShellItem>,
        _: &PCWSTR,
        how: HRESULT,
        to: Ref<IShellItem>,
    ) -> Result<()> {
        self.note(from, how, to)
    }
    fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        self.may_go_on()
    }
    fn PostMoveItem(
        &self,
        _: u32,
        from: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        how: HRESULT,
        to: Ref<IShellItem>,
    ) -> Result<()> {
        self.note(from, how, to)
    }
    fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        self.may_go_on()
    }
    fn PostCopyItem(
        &self,
        _: u32,
        from: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        how: HRESULT,
        to: Ref<IShellItem>,
    ) -> Result<()> {
        self.note(from, how, to)
    }
    fn PreDeleteItem(&self, _: u32, _: Ref<IShellItem>) -> Result<()> {
        Ok(())
    }
    fn PostDeleteItem(&self, _: u32, _: Ref<IShellItem>, _: HRESULT, _: Ref<IShellItem>) -> Result<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
        Ok(())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> Result<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, so_far: u32) -> Result<()> {
        if self.so_far.replace(so_far) != so_far {
            self.pulse.beat();
        }
        self.may_go_on()
    }
    fn ResetTimer(&self) -> Result<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> Result<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> Result<()> {
        Ok(())
    }
}
