//! Keeps the index of names as the disk is (13.9). One thread knows which folders are allowed. Each of them has a thread of its own,
//! which looks through everything once, behind all other work, and from then on sleeps until something changes.

use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use beckon_core::act::{
    index::{Entry, Index},
    paths::{holds, join, same, split},
    scope::{Folders, Scope},
};
use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT};

use super::{
    disk::{Found, is_hidden, is_in_the_cloud},
    recent,
    scan::{is_for_programs, list_quietly},
    scope::{bars, is_really_far, names, real_place, system_drive},
    watch::{Bell, Watch, Woken},
};
use crate::{
    changes::{Change, Facts, Gathered, Look},
    file_rules, shell,
};

/// Many changes come together, and only the last one of each name counts.
const GATHER: Duration = Duration::from_millis(500);
/// So long Windows gathers by itself. To wake up for each single file would cost more than the work with it.
const A_BREATH: Duration = Duration::from_millis(20);
/// A disk that is not there is looked for again after this time, and nothing is looked through more often.
const A_WHILE: Duration = Duration::from_secs(30);
/// How often a folder is looked through that tells of no changes, and how often somebody asks what the user has opened.
const A_LONG_WHILE: Duration = Duration::from_secs(15 * 60);
/// How often somebody looks whether Windows' own folders are still where they were.
const A_ROUND: Duration = Duration::from_secs(60);

/// Everything ends when it is dropped.
pub struct Keeper {
    tell: Sender<Folders>,
}

impl Keeper {
    pub fn new(index: Arc<Index>, allowed: &Folders) -> Self {
        let (tell, hear) = channel();
        let keeper = Self { tell };
        keeper.follow(allowed);
        let _ = thread::Builder::new().name("index".to_owned()).spawn(move || look_after(&index, &hear));
        keeper
    }

    /// The user has allowed another folder, or one less.
    pub fn follow(&self, allowed: &Folders) {
        let _ = self.tell.send(allowed.clone());
    }
}

fn look_after(index: &Arc<Index>, hear: &Receiver<Folders>) {
    let Ok(mut allowed) = hear.recv() else { return };
    let (mut trees, mut known, mut asked) = (Vec::<Arc<Tree>>::new(), None, None::<Instant>);
    loop {
        // OneDrive and the user can move the folders of Windows at any time.
        let folders = names(&allowed);
        if known.as_ref() != Some(&folders) {
            change(&mut trees, index, &folders);
            known = Some(folders.clone());
        }
        if asked.is_none_or(|asked| asked.elapsed() > A_LONG_WHILE) {
            take_over_what_was_used(index, &folders);
            asked = Some(Instant::now());
        }
        match hear.recv_timeout(A_ROUND) {
            Ok(newer) => allowed = hear.try_iter().last().unwrap_or(newer),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    for tree in trees {
        tree.end();
    }
}

/// Ends what is not allowed any more, and begins with what is new.
fn change(trees: &mut Vec<Arc<Tree>>, index: &Arc<Index>, folders: &[String]) {
    let wanted = file_rules::trees(folders);
    let (stay, go): (Vec<_>, Vec<_>) = trees.drain(..).partition(|tree| wanted.contains(&tree.roots));
    for tree in go {
        tree.end();
    }
    let _ = index.keep_only(folders);
    *trees = stay;
    for roots in wanted {
        if !trees.iter().any(|tree| tree.roots == roots) {
            trees.extend(Tree::grow(roots, index));
        }
    }
}

/// What the user has opened lately comes first when they look for something. Files outside of the allowed folders are left out: nobody
/// has to know of them.
fn take_over_what_was_used(index: &Index, folders: &[String]) {
    let used = shell::with_shell(Duration::from_secs(20), recent::used).unwrap_or_default();
    for (path, at) in used.iter().filter(|(path, _)| folders.iter().any(|folder| holds(folder, path))) {
        let _ = index.used(path, *at);
    }
}

/// An allowed folder, with those that lie in it and are allowed as well.
struct Tree {
    /// The outermost one comes first.
    roots: Vec<String>,
    index: Arc<Index>,
    stop: Bell,
    /// Nothing comes into the index after the end, even if the thread still waits for a server.
    is_over: Mutex<bool>,
}

/// Why a round is over.
enum End {
    /// The folder is not there, or its disk is to be taken away.
    Missing,
    /// Windows could not tell everything.
    Lost,
    /// Nobody tells of changes in it, or it could not be written down.
    Blind,
}

impl Tree {
    fn grow(roots: Vec<String>, index: &Arc<Index>) -> Option<Arc<Self>> {
        let (index, stop) = (Arc::clone(index), Bell::new().ok()?);
        let tree = Arc::new(Self { roots, index, stop, is_over: Mutex::new(false) });
        let own = Arc::clone(&tree);
        thread::Builder::new().name("index".to_owned()).spawn(move || own.live()).ok()?;
        Some(tree)
    }

    fn end(&self) {
        *self.lock() = true;
        self.stop.ring();
    }

    fn lock(&self) -> MutexGuard<'_, bool> {
        self.is_over.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn live(&self) {
        let mut losses = 0;
        while !self.stop.is_rung() {
            let begin = Instant::now();
            let pause = match self.round() {
                End::Missing => A_WHILE,
                End::Blind => A_LONG_WHILE,
                End::Lost => {
                    // Once is no trouble. But where so much happens all the time, it would be looked through for ever.
                    losses = if begin.elapsed() > A_LONG_WHILE { 0 } else { losses + 1 };
                    let pause = A_WHILE * 2_u32.pow(losses.min(5));
                    pause.min(A_LONG_WHILE).saturating_sub(begin.elapsed())
                }
            };
            self.stop.wait(pause);
        }
    }

    fn root(&self) -> &str {
        self.roots.first().map_or("", String::as_str)
    }

    /// One look through everything, and then every change, until something comes in between.
    fn round(&self) -> End {
        let Some(real) = real_place(self.root()) else { return End::Missing };
        let bars = bars(is_really_far(&real));
        if !system_drive().is_some_and(|top| bars.may_add(&real, &top)) {
            return End::Blind;
        }
        let view = View { tree: self, real, bars };
        // It listens before it looks, so that nothing gets lost in between.
        let mut watch = Watch::of(self.root()).ok();
        let mut gathered = Gathered::default();
        let looked = view.look_through(self.root(), self.roots.clone(), &mut || match &mut watch {
            Some(watch) => view.hear_out(watch, &mut gathered),
            None if self.stop.is_rung() => Err(End::Missing),
            None => Ok(()),
        });
        match (looked, watch) {
            (Err(end), _) => end,
            (Ok(()), Some(mut watch)) => view.follow(&mut watch, gathered),
            (Ok(()), None) => End::Blind,
        }
    }

    /// Writes into the index. Nothing if that did not work, or if it is over.
    fn write<T, E>(&self, work: impl FnOnce(&Index) -> Result<T, E>) -> Option<T> {
        let is_over = self.lock();
        if *is_over { None } else { work(&self.index).ok() }
    }
}

/// How the index sees a tree: without what is hidden, never allowed, only for programs, or only a link.
struct View<'a> {
    tree: &'a Tree,
    /// Where the outermost folder really is.
    real: String,
    bars: Scope,
}

impl View<'_> {
    fn shows(&self, folder: &str, found: &Found) -> bool {
        let is_barred = || {
            let inside = file_rules::below(self.tree.root(), &join(folder, &found.entry.name)).to_owned();
            is_for_programs(&found.entry.name) || self.bars.barred(&join(&self.real, &inside))
        };
        !found.hidden && !found.link && !(found.entry.folder && is_barred())
    }

    /// Whether the index has to know of a change. In AppData, for example, something happens all the time.
    fn matters(&self, change: &Change) -> bool {
        let path = match change {
            Change::Now(look) => &look.path,
            Change::Gone(path) => path,
            Change::Lost => return true,
        };
        let whole = join(self.tree.root(), path);
        let around = self.tree.roots.iter().filter(|root| holds(root, &whole)).max_by_key(|root| root.len());
        !file_rules::below(around.map_or("", String::as_str), &whole).split('\\').any(is_for_programs)
            && !self.bars.barred(&join(&self.real, path))
    }

    /// Looks through folders and everything below them. Afterwards, everything else that was known in `top` is forgotten. `between` is
    /// called before each folder, because this may take long.
    fn look_through(
        &self,
        top: &str,
        folders: Vec<String>,
        between: &mut dyn FnMut() -> Result<(), End>,
    ) -> Result<(), End> {
        let (mut open, mut seen, mut is_whole) = (folders, HashSet::new(), true);
        while let Some(folder) = open.pop() {
            between()?;
            let found = match list_quietly(&folder) {
                Ok(found) => found,
                // If the disk is gone, nothing can be read any more, and that does not mean that everything was deleted.
                Err(_) if !self.is_there() => return Err(End::Missing),
                // Nobody may look into it, or it has gone meanwhile.
                Err(error) if matches!(error.kind(), ErrorKind::PermissionDenied | ErrorKind::NotFound) => continue,
                Err(_) => {
                    is_whole = false;
                    continue;
                }
            };
            let entries: Vec<Entry> =
                found.into_iter().filter(|found| self.shows(&folder, found)).map(|found| found.entry).collect();
            // To list a folder that is only in the cloud, a server would have to be asked. An allowed folder is in the list already.
            let below =
                entries.iter().filter(|entry| entry.folder && !entry.cloud).map(|entry| join(&folder, &entry.name));
            open.extend(below.filter(|path| !self.tree.roots.iter().any(|root| same(root, path))));
            seen.insert(self.tree.write(|index| index.folder(&folder, &entries)).ok_or(End::Blind)?);
        }
        if !is_whole {
            return Ok(());
        }
        // Whoever asks for an allowed folder has to hear that it was looked through, also if it lies in another one.
        let mut through = self.tree.roots.iter().filter(|root| holds(top, root) && !same(top, root));
        let finish = |index: &Index| {
            index.finish(top, &seen)?;
            through.try_for_each(|root| index.finish(root, &seen))
        };
        self.tree.write(finish).ok_or(End::Blind)
    }

    fn is_there(&self) -> bool {
        real_place(self.tree.root()).as_ref() == Some(&self.real)
    }

    /// Waits for the next changes, at most until `until`. False if there are none.
    fn hear(&self, watch: &mut Watch, gathered: &mut Gathered, until: Option<Instant>) -> Result<bool, End> {
        match watch.next(&self.tree.stop, until) {
            Woken::Changes(changes) => {
                changes.into_iter().filter(|change| self.matters(change)).for_each(|change| gathered.add(change));
                Ok(true)
            }
            Woken::Late => Ok(false),
            // This disk cannot tell of changes, although it has said so.
            Woken::Over if self.is_there() && !watch.has_to_leave() => Err(End::Blind),
            Woken::Over => Err(End::Missing),
        }
    }

    /// Everything that has happened until now, but not without end if more and more comes.
    fn hear_out(&self, watch: &mut Watch, gathered: &mut Gathered) -> Result<(), End> {
        for _ in 0..100 {
            if !self.hear(watch, gathered, Some(Instant::now()))? {
                break;
            }
        }
        Ok(())
    }

    fn follow(&self, watch: &mut Watch, mut gathered: Gathered) -> End {
        let mut write_at = None;
        while !gathered.lost {
            if write_at.is_none() && !gathered.is_empty() {
                write_at = Some(Instant::now() + GATHER);
            }
            if let Err(end) = self.hear(watch, &mut gathered, write_at) {
                return end;
            }
            // Some programs write all the time, and what is new must not wait until they stop.
            if write_at.is_some_and(|at| Instant::now() >= at) {
                write_at = None;
                if let Err(end) = self.take_over(watch, &mut gathered) {
                    return end;
                }
            } else {
                self.tree.stop.wait(A_BREATH);
            }
        }
        End::Lost
    }

    fn take_over(&self, watch: &mut Watch, gathered: &mut Gathered) -> Result<(), End> {
        // Somebody may have renamed the folder. Then all that Windows tells is about another place.
        if !watch.is_at(&self.real) {
            return Err(End::Missing);
        }
        let steps = gathered.take();
        for path in steps.gone {
            self.tree.write(|index| index.gone(&join(self.tree.root(), &path)));
        }
        let mut known = HashMap::new();
        let new = steps.now.into_iter().filter_map(|look| self.put(look, &mut known)).collect::<Vec<_>>();
        // A folder may have come with everything in it, and nobody tells what that is.
        for folder in file_rules::trees(&new).iter().filter_map(|tree| tree.first()) {
            self.look_through(folder, vec![folder.clone()], &mut || self.hear_out(watch, gathered))?;
        }
        Ok(())
    }

    /// Puts one thing into the index. Returns its path if it is a folder that was not there before.
    fn put(&self, look: Look, known: &mut HashMap<String, bool>) -> Option<String> {
        let path = join(self.tree.root(), &look.path);
        let (folder, name) = split(&path)?;
        if !self.is_shown(folder, known) {
            return None;
        }
        // If it is gone already, Windows will tell that too.
        let found = look.facts.map(|facts| Found::told(name, &facts)).or_else(|| Found::at(&path).ok())?;
        if !self.shows(folder, &found) {
            // Somebody has hidden it.
            self.tree.write(|index| index.gone(&path));
            return None;
        }
        self.tree.write(|index| index.put(folder, &found.entry));
        (look.new && found.entry.folder && !found.entry.cloud).then_some(path)
    }

    /// Whether the index knows what is in this folder.
    fn is_shown(&self, folder: &str, known: &mut HashMap<String, bool>) -> bool {
        if self.tree.roots.iter().any(|root| same(root, folder)) {
            return true;
        }
        if let Some(known) = known.get(folder) {
            return *known;
        }
        let is_shown = split(folder).is_some_and(|(above, _)| {
            self.is_shown(above, known) && Found::at(folder).is_ok_and(|found| self.shows(above, &found))
        });
        known.insert(folder.to_owned(), is_shown);
        is_shown
    }
}

impl Found {
    /// What Windows has told with a change.
    fn told(name: &str, facts: &Facts) -> Self {
        // A link stands for something elsewhere. Files of OneDrive have such a mark too, but not this part of it.
        const STANDS_FOR_ANOTHER: u32 = 0x2000_0000;
        let folder = facts.attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0;
        Self {
            entry: Entry {
                name: name.to_owned(),
                folder,
                cloud: is_in_the_cloud(facts.attributes),
                size: if folder { 0 } else { facts.size },
                changed: facts.changed,
                created: facts.created,
            },
            hidden: is_hidden(facts.attributes),
            link: facts.attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 && facts.tag & STANDS_FOR_ANOTHER != 0,
        }
    }
}
