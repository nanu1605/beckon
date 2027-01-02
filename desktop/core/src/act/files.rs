//! Finding, opening, moving, deleting and reading files (actions 13 to 18), and taking it back (10.7).

use std::{cmp::Reverse, collections::BTreeSet, time::Duration};

use beckon_protocol::{
    actions::{
        ActionTier, FilesDeleteParameters, FilesFindParameters, FilesFindParametersKind as Kind,
        FilesFindParametersSort as Sort, FilesMoveRenameParameters, FilesMoveRenameParametersItemToIs as ToIs,
        FilesNewFolderParameters, FilesOpenParameters, FilesReadParameters,
    },
    protocol::{ActionResult, ResultCode},
};
use serde_json::{Value, json};

use super::{
    approval::Kind as Allowed,
    hands::{Act, Content, Ends, Hands, Outside, Request, Shown, Then},
    index::{CALLED_SO, Entry, Hit, Wanted},
    kinds::{self, Opens, called},
    names::{Meant, Query, fold, pick},
    paths::{self, folder_of, holds, name_of, same, split},
    pc::{Back, Item, Move, Moved, NoBin, Opening, Pc},
    results::{MOST_BYTES, Or, PUT_BACK, With, count, done, listed, not, plain, short, whole},
    scope::{Known, Refused, label},
    search::{Says, Sought, Which, is_called_so, sought},
    when::{Date, Days, FileTime, Local, is_lately},
};

/// More than this is no answer to "find". So many can be moved or deleted in one go.
const MOST_FOUND: usize = 200;
/// Of so many, the assistant hears where they lie, when they were changed and how large they are.
const MOST_WITH_ALL: usize = 20;
/// Nobody reads more than this on the screen.
const MOST_SHOWN: usize = 8;
/// So many folders with the same name are searched.
const MOST_FOLDERS: usize = 5;
/// The disk itself is asked about so many.
const MOST_LOOKED_INTO: usize = 20;
/// So long a look into a folder may take: before the question, and right before it is deleted.
const A_GLANCE: Duration = Duration::from_secs(2);
const A_LONG_LOOK: Duration = Duration::from_secs(60);

/// What is looked for, and how that is said.
struct Search<'a> {
    /// The words from its name.
    said: &'a str,
    /// Everything that was said, for a sentence about it.
    words: &'a str,
    wanted: Wanted,
    must: Must,
    /// The newest come first, behind what is called exactly so.
    newest: bool,
    /// " in Downloads"
    place: String,
    /// " from today"
    time: String,
}

/// How well a name has to fit.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Must {
    /// As well as the others. What only sounds alike is better than nothing.
    Fit,
    /// It holds all the words.
    Hold,
    /// It is called so, although the words can also name nothing.
    BeCalledSo,
}

/// "D:", "D drive", "drive D"
fn drive_said(said: &str) -> Option<String> {
    let plain = said.trim().trim_end_matches(['\\', '/']).to_lowercase();
    let plain = plain.strip_prefix("the ").unwrap_or(&plain);
    let letter = plain
        .strip_suffix(" drive")
        .or_else(|| plain.strip_prefix("drive "))
        .or_else(|| plain.strip_suffix(':'))?
        .trim_end_matches(':');
    let mut letters = letter.chars();
    let drive = letters.next().filter(char::is_ascii_alphabetic)?;
    letters.next().is_none().then(|| format!(r"{}:\", drive.to_ascii_uppercase()))
}

/// Where something lies, as the user calls it. Nothing for one of the allowed folders itself: what is above it can be called like the user
/// of this PC, and that name never leaves it.
fn lies_in(item: &Item, places: &[(String, String)]) -> Option<String> {
    let is_a_place = places.iter().any(|(path, _)| same(path, &item.path));
    (!is_a_place).then(|| label(folder_of(&item.path), places))
}

/// The same name, apart from capitals, signs, "folder" and an "s" at its end: "invoice" for "Invoices".
fn is_nearly(name: &str, said: &str) -> bool {
    let plain = |text: &str| {
        let mut folded = String::new();
        fold(text, &mut folded);
        let words: Vec<&str> =
            folded.split(' ').filter(|word| !matches!(*word, "folder" | "the" | "my" | "wala" | "wali")).collect();
        words.concat().trim_end_matches('s').to_owned()
    };
    let (name, said) = (plain(name), plain(said));
    !said.is_empty() && name == said
}

impl<P: Pc, O: Outside> Hands<P, O> {
    // -- Which one is meant ---------------------------------------------------------------------

    pub(super) fn known(&self, reference: &str) -> Option<String> {
        self.refs.path(reference, self.pc.now())
    }

    /// What a reference stands for. One that is not known is an error, and anything else is no reference.
    fn referred(&self, said: &str) -> Or<Option<String>> {
        if let Some(path) = self.known(said) {
            return Ok(Some(path));
        }
        if said.strip_prefix("f_").is_some_and(|number| number.bytes().all(|byte| byte.is_ascii_digit())) {
            let why = format!("There is no file with the reference {said}. Look for it again.");
            return Err(not(ResultCode::NotFound, why));
        }
        Ok(None)
    }

    /// The file or folder behind a reference, a path, the name of a folder or exactly the name of a file.
    pub(super) fn path_meant(&self, reference: Option<&str>, path: Option<&str>) -> Or<String> {
        let said = reference.or(path).map(str::trim).filter(|said| !said.is_empty());
        let Some(said) = said else {
            return Err(not(ResultCode::Failed, "It is not clear which file is meant. Look for it first."));
        };
        match self.folder_meant(said) {
            Err(result) if result.code == ResultCode::NotFound && self.referred(said)?.is_none() => {
                if said.contains([':', '\\', '/']) { Err(result) } else { self.exactly(said) }
            }
            found => found,
        }
    }

    /// What is to be moved or deleted: by its reference, its whole path or exactly its name. Something that is only called alike is not
    /// what somebody means, and with "Always allow" nobody would be asked.
    fn exactly(&self, said: &str) -> Or<String> {
        let said = said.trim();
        if let Some(path) = self.referred(said)? {
            return Ok(path);
        }
        if said.contains([':', '\\', '/']) {
            return self.path_from(said, true);
        }
        self.one_of(said, self.called_exactly(said, Kind::Any))?.ok_or_else(|| {
            let why = format!("Nothing is called exactly {}.{} Look for it first.", short(said), self.unfinished());
            not(ResultCode::NotFound, why)
        })
    }

    /// The folder that somebody means: "downloads", `Documents\Invoices`, a reference, a whole path, or the name of any folder that
    /// is known.
    pub(super) fn folder_meant(&self, said: &str) -> Or<String> {
        self.path_from(said, false)
    }

    /// The same. `strictly`, a path may not begin in a folder that is only called alike: something would be moved or deleted there.
    fn path_from(&self, said: &str, strictly: bool) -> Or<String> {
        let said = said.trim();
        if let Some(path) = self.referred(said)? {
            return Ok(path);
        }
        if let Some(drive) = drive_said(said) {
            return Ok(drive);
        }
        if said.contains(':') || said.starts_with(r"\\") || said.starts_with("//") {
            return paths::clean(said).map_err(|refused| Refused::Path(refused).result(said));
        }
        let plain = said.replace('/', r"\");
        let (first, rest) = plain.trim_matches('\\').split_once('\\').unwrap_or((plain.trim_matches('\\'), ""));
        let (start, is_it) = self.start_of(first)?;
        if rest.is_empty() {
            return Ok(start);
        }
        let path = paths::clean(&paths::join(&start, rest)).map_err(|refused| Refused::Path(refused).result(said))?;
        if strictly && !is_it { Err(self.only_alike(first, &start, &path)) } else { Ok(path) }
    }

    /// There is only a folder with a similar name. `path` is what it would be there.
    fn only_alike(&self, said: &str, folder: &str, path: &str) -> ActionResult {
        let places = self.places();
        let why = format!(
            "There is no folder called {}, only {}. Nothing was done. Ask whether that one is meant.",
            short(said),
            label(folder, &places)
        );
        not(ResultCode::NeedsChoice, why).with("options", vec![Value::from(label(path, &places))])
    }

    /// The user's own names count before ours: a folder that is called Movies is meant by "movies", and not Videos. Also says whether it is
    /// called so, and not only alike.
    fn start_of(&self, first: &str) -> Or<(String, bool)> {
        let places = self.places();
        let ours = places
            .iter()
            .find(|(_, name)| same(name, first))
            .or_else(|| places.iter().find(|(_, name)| is_nearly(name, first)));
        if let Some((path, _)) = ours {
            return Ok((path.clone(), true));
        }
        let exact = self.called_exactly(first, Kind::Folder);
        if let Some(known) = Known::meant(first).filter(|_| exact.is_empty()) {
            let nowhere = || not(ResultCode::NotFound, format!("Windows does not say where {} is.", known.name()));
            return Ok((self.pc.known(known).ok_or_else(nowhere)?, true));
        }
        let folders = self.all_called(first, exact);
        let folder = self.one_of(first, folders)?.ok_or_else(|| {
            let name = short(first);
            let why = format!("There is no folder called {name} in the allowed folders.{}", self.unfinished());
            not(ResultCode::NotFound, why)
        })?;
        let is_it = same(name_of(&folder), first) || is_nearly(name_of(&folder), first);
        Ok((folder, is_it))
    }

    /// All folders that can be meant by a name. With two of the user's own called Photos, it can also be our word for Pictures.
    fn all_called(&self, name: &str, exact: Vec<String>) -> Vec<String> {
        let ours = Known::meant(name).filter(|_| exact.len() > 1).and_then(|known| self.pc.known(known));
        if exact.is_empty() { self.folders_called(name) } else { exact.into_iter().chain(ours).collect() }
    }

    /// Until every folder was looked through once, what is not found may still be there.
    fn unfinished(&self) -> &'static str {
        self.unfinished_in(&self.roots())
    }

    /// The same, if it is known which of the allowed folders are there.
    fn unfinished_in(&self, roots: &[String]) -> &'static str {
        // Nobody ever looks through a folder that is not there.
        if self.index.is_complete(roots) {
            ""
        } else {
            " The list of files is still being made, so it may be found in a few minutes."
        }
    }

    /// The only one, or none, or a question.
    fn one_of(&self, said: &str, all: Vec<String>) -> Or<Option<String>> {
        if all.len() < 2 {
            return Ok(all.into_iter().next());
        }
        let places = self.places();
        let options: Vec<Value> = all.iter().take(MOST_FOLDERS).map(|path| Value::from(label(path, &places))).collect();
        let why = format!("{} can mean {} things here. Ask which one is meant.", short(said), all.len());
        Err(not(ResultCode::NeedsChoice, why).with("options", options))
    }

    /// Everything with exactly this name.
    fn called_exactly(&self, name: &str, kind: Kind) -> Vec<String> {
        let wanted = Wanted { name: Some(Query::of(name)), kind: Some(kind), ..Wanted::default() };
        let hits = self.index.find(&wanted, self.pc.now()).unwrap_or_default();
        hits.into_iter().filter(|hit| same(&hit.entry.name, name)).map(|hit| hit.path).collect()
    }

    /// Folders with nearly this name.
    fn folders_called(&self, name: &str) -> Vec<String> {
        let wanted = Wanted { name: Some(Query::of(name)), kind: Some(Kind::Folder), ..Wanted::default() };
        let hits = self.index.find(&wanted, self.pc.now()).unwrap_or_default();
        match pick(&Query::of(name), &hits, |hit| vec![&hit.entry.name]) {
            Meant::Nothing => Vec::new(),
            Meant::One(hit) => vec![hit.path.clone()],
            // One that only sounds alike is not what somebody means.
            Meant::Unsure(hits) if hits.len() == 1 => Vec::new(),
            Meant::Unsure(hits) => hits.into_iter().map(|hit| hit.path.clone()).collect(),
        }
    }

    /// The folder into which something is to go. One with only a similar name could be the wrong one, so the user is asked.
    fn folder_to_go_to(&self, said: &str) -> Or<String> {
        let found = self.path_from(said, true)?;
        self.folder_there(&found)?;
        let said = said.trim().trim_matches(['\\', '/']);
        let last = said.rsplit(['\\', '/']).next().unwrap_or(said);
        let places = self.places();
        let is_it = self.known(said).is_some()
            || said.contains(':')
            || drive_said(said).is_some()
            || Known::meant(last).is_some()
            || same(name_of(&found), last)
            || is_nearly(name_of(&found), last)
            || places.iter().any(|(path, name)| same(path, &found) && is_nearly(name, last));
        if is_it { Ok(found) } else { Err(self.only_alike(last, &found, &found)) }
    }

    /// A folder that something is to go into. If there never was one, it is not "not there any more".
    pub(super) fn folder_there(&self, path: &str) -> Or<()> {
        match self.pc.item(&self.folders(), path) {
            Ok(item) if item.folder => Ok(()),
            Ok(_) => Err(not(ResultCode::NotFound, format!("{} is no folder.", short(name_of(path))))),
            Err(Refused::Gone) => {
                let (name, place) = (short(name_of(path)), self.place(path));
                let why = format!("There is no folder {name} in {place}. Offer to make it.");
                Err(not(ResultCode::NotFound, why))
            }
            Err(refused) => Err(refused.result(name_of(path))),
        }
    }

    pub(super) fn item(&self, path: &str) -> Or<Item> {
        self.pc.item(&self.folders(), path).map_err(|refused| match refused {
            // Something that was only named, and never found, may never have been there.
            Refused::Gone if !self.refs.knows(path) => {
                not(ResultCode::NotFound, format!("There is no {} in {}.", short(name_of(path)), self.place(path)))
            }
            refused => refused.result(name_of(path)),
        })
    }

    /// Where something lies, as the user calls it.
    pub(super) fn place(&self, path: &str) -> String {
        label(folder_of(path), &self.places())
    }

    // -- Finding --------------------------------------------------------------------------------

    pub(super) fn find(&mut self, wish: &FilesFindParameters) -> Or<ActionResult> {
        let now = self.pc.now();
        let today = Local::at(now, self.pc.offset(now)).date;
        let kind = wish.kind.unwrap_or(Kind::Any);
        let most = wish.limit.and_then(|limit| usize::try_from(limit).ok()).unwrap_or(5).clamp(1, MOST_FOUND);
        let (searches, refused) = self.searches(wish, kind, today)?;
        // What is said of a folder has to be true of what is in it now, and not of what was in it a moment ago.
        searches.iter().for_each(|search| self.look_again(&search.wanted.folders));
        let (mut ends, mut roots) = (None, None);
        for again in [false, true] {
            if again {
                if searches.iter().all(|search| !search.wanted.folders.is_empty()) {
                    break;
                }
                // Before anybody hears that something is nowhere.
                let all = self.roots();
                self.look_again(&all);
                roots = Some(all);
            }
            for search in &searches {
                let (total, found, silent) = self.still_there(self.hits(search)?, most);
                let is_over = silent || !found.is_empty();
                ends = Some((search, total, found, silent));
                if is_over {
                    break;
                }
            }
            if ends.as_ref().is_some_and(|(_, _, found, silent)| *silent || !found.is_empty()) {
                break;
            }
        }
        let Some((search, total, found, silent)) = ends else {
            return Err(not(ResultCode::Failed, "It is not clear what to look for."));
        };
        if found.is_empty() && silent {
            self.app.found(Vec::new());
            let why = "The disk or the server with these files does not answer, so nothing could be found. Try again in a moment.";
            return Ok(not(ResultCode::Timeout, why));
        }
        if let (true, Some(refused)) = (found.is_empty(), refused) {
            self.app.found(Vec::new());
            return Err(refused);
        }
        if found.is_empty() {
            // On a disk that does not answer, each question costs seconds.
            let roots = roots.unwrap_or_else(|| self.roots());
            return Ok(self.nearly(search, kind, most, today, &roots));
        }
        let Search { place, time, .. } = search;
        let files = self.described(&found);
        let named = files.len();
        self.show_found(&found);
        let folders = if kind == Kind::Any { found.iter().filter(|item| item.folder).count() } else { 0 };
        // Of very many, only the first ones are looked at.
        let what = |number: usize| match number - folders.min(number) {
            _ if folders == 0 || total > found.len() => format!("{number} {}", called(kind, number)),
            0 => format!("{number} {}", called(Kind::Folder, number)),
            files => {
                format!("{files} {} and {folders} {}", called(kind, files), called(Kind::Folder, folders))
            }
        };
        let summary = if total == 1 {
            format!(
                "Found 1 {}{time}: {}{}.",
                called(if found[0].folder { Kind::Folder } else { kind }, 1),
                short(name_of(&found[0].path)),
                lies_in(&found[0], &self.places()).map(|folder| format!(" in {folder}")).unwrap_or_default()
            )
        } else if total > named {
            let first =
                if named == 1 { "This is the first one".to_owned() } else { format!("These are the first {named}") };
            format!("Found {}{place}{time}. {first}.", what(total))
        } else {
            format!("Found {}{place}{time}.", what(total))
        };
        Ok(done(summary).with("files", files).with("found", total))
    }

    /// What the wish can mean, the most likely first. Beside it, why something else that it can mean may not be looked for.
    fn searches<'a>(
        &self,
        wish: &'a FilesFindParameters,
        kind: Kind,
        today: Date,
    ) -> Or<(Vec<Search<'a>>, Option<ActionResult>)> {
        let said = wish.query.as_deref().map(str::trim).unwrap_or_default();
        let Sought { name, whole, endings, says, which } = sought(said, kind);
        let when = wish.when.as_deref().map(str::trim).filter(|when| !when.is_empty());
        // "Recently" is no day. It only says that the newest ones are meant.
        let lately = when.is_some_and(is_lately);
        let when = when.filter(|_| !lately).map(|when| {
            Days::parse(when, today).ok_or_else(|| {
                not(ResultCode::Failed, format!("The time \"{}\" is not clear. It can be today, yesterday, this week, or a range such as 2026-12-01..2026-12-07.", short(when)))
            })
        });
        let when = when.transpose()?;
        let sort = wish.sort.or(lately.then_some(Sort::Newest));
        let (folders, place) = match wish.r#where.as_deref().map(str::trim).filter(|said| !said.is_empty()) {
            Some(said) => self.place_meant(said)?,
            None => (Vec::new(), String::new()),
        };
        let wanted = Wanted { kind: Some(kind), sort, name, whole, endings, says, when: None, folders };
        // Words that name nothing, such as "recently downloaded files".
        let unnamed = which.map(|Which { downloaded, day, .. }| {
            let (folders, place) = if downloaded && wanted.folders.is_empty() {
                self.place_meant(Known::Downloads.name())?
            } else {
                (wanted.folders.clone(), place.clone())
            };
            let days = when.or_else(|| Days::parse(day?, today));
            // What is called exactly so still comes first: "New folder", "latest.docx".
            let whole = wanted.whole.clone().or_else(|| wanted.name.clone());
            let wanted = Wanted { name: None, whole, folders, ..wanted.clone() };
            Ok(Search { said: "", newest: true, ..self.at_a_time(wanted, said, place, days, today) })
        });
        let (unnamed, refused) = match unnamed {
            Some(Ok(unnamed)) => (Some(unnamed), None),
            // Downloads is not allowed. But something elsewhere can be called so.
            Some(Err(refused)) if wanted.name.is_some() => (None, Some(refused)),
            Some(Err(refused)) => return Err(refused),
            None => (None, None),
        };
        // "Downloads" is a folder. With an order or a time, what lies in it is meant.
        let in_it = which.is_some_and(|which| which.downloaded)
            && (sort.is_some() || when.is_some())
            && wanted.name.as_ref().is_some_and(|name| name.words().eq(["downloads"]));
        // All the same, something can be called so: a folder "New", or a song "Yesterday".
        let is_over = unnamed.is_some() && (in_it || which.is_some_and(|which| which.hardly_a_name));
        let named = (which.is_none() || (wanted.name.is_some() && !is_over)).then(|| Search {
            must: if which.is_some() { Must::BeCalledSo } else { Must::Fit },
            ..self.at_a_time(wanted, said, place, when, today)
        });
        Ok((named.into_iter().chain(unnamed).collect(), refused))
    }

    fn at_a_time<'a>(
        &self,
        wanted: Wanted,
        said: &'a str,
        place: String,
        days: Option<Days>,
        today: Date,
    ) -> Search<'a> {
        let time = days
            .map(|days| format!(" from {}", days.spoken(today)))
            .unwrap_or_default()
            .replace(" from from ", " from ")
            .replace(" from until ", " until ");
        let when = days.map(|days| days.moments(|at| self.pc.offset(at)));
        let wanted = Wanted { when, ..wanted };
        Search { said, words: said, wanted, must: Must::Fit, newest: false, place, time }
    }

    /// Where to look, and how that is said.
    fn place_meant(&self, said: &str) -> Or<(Vec<String>, String)> {
        let folders = match self.folder_meant(said) {
            // Whoever may not look there does not know that there is nothing.
            Ok(folder) => vec![self.item(&folder)?.path],
            // It may be in any of them.
            Err(result) if result.code == ResultCode::NeedsChoice => {
                self.all_called(said, self.called_exactly(said, Kind::Folder))
            }
            Err(result) => return Err(result),
        };
        let words = if folders.len() == 1 {
            format!(" in {}", label(&folders[0], &self.places()))
        } else {
            format!(" in the folders called {}", short(said))
        };
        Ok((folders, words))
    }

    /// The allowed folders that are there now. One can be on a disk that is not plugged in.
    fn roots(&self) -> Vec<String> {
        let is_there = |path: &String| self.pc.item(&self.folders(), path).is_ok();
        self.places().into_iter().map(|(path, _)| path).filter(is_there).collect()
    }

    /// The list of files follows the disk by itself, but it can be behind: right after the start, or if Windows has told something late. So
    /// the disk itself is asked what lies in these folders.
    fn look_again(&self, folders: &[String]) {
        for folder in folders.iter().take(MOST_LOOKED_INTO) {
            if let Ok(entries) = self.pc.inside(&self.folders(), folder) {
                let _ = self.index.learn(folder, &entries);
            }
        }
    }

    /// What fits, the best first.
    fn hits(&self, Search { said, words, wanted, must, newest, .. }: &Search<'_>) -> Or<Vec<Hit>> {
        let mut hits = self
            .index
            .find(wanted, self.pc.now())
            .map_err(|_| not(ResultCode::Failed, "The list of files could not be read."))?;
        match must {
            Must::Fit => {}
            Must::Hold => hits.retain(|hit| hit.fits >= CALLED_SO),
            Must::BeCalledSo => hits.retain(|hit| is_called_so(said, &hit.entry.name)),
        }
        // The allowed folders themselves lie in none that is looked through.
        let may_be_one = !said.is_empty()
            && matches!(wanted.kind, Some(Kind::Folder | Kind::Any) | None)
            && wanted.folders.is_empty()
            && wanted.when.is_none();
        for (path, name) in self.places().into_iter().rev().filter(|_| may_be_one) {
            if is_nearly(&name, said) || Known::meant(said).is_some_and(|known| known.name() == name) {
                let entry = Entry { name, folder: true, cloud: false, size: 0, changed: 0, created: 0 };
                // Behind those that are called exactly so.
                let at = hits.iter().take_while(|hit| same(&hit.entry.name, said)).count();
                hits.insert(at, Hit { path, entry, fits: 1.0 });
            }
        }
        // What only shares a word with the best one is not meant.
        let best = hits.iter().map(|hit| hit.fits).fold(0.0, f32::max);
        hits.retain(|hit| hit.fits >= best * 0.75);
        if *newest && wanted.sort.is_none() {
            hits.sort_by_cached_key(|hit| {
                let is_so = hit.fits > 1.0 && is_called_so(words, &hit.entry.name);
                (!is_so, Reverse(hit.entry.changed.max(hit.entry.created)))
            });
        }
        Ok(hits)
    }

    /// Nothing fits all of it. But what is called so can be from another day, of another kind or in another folder, and whoever only hears
    /// "there is none" takes it for lost.
    fn nearly(&mut self, search: &Search<'_>, kind: Kind, most: usize, today: Date, roots: &[String]) -> ActionResult {
        let Search { said, words, wanted, place, time, .. } = search;
        let is_called = wanted.name.is_some() || !wanted.endings.is_empty();
        // There can be files, and only none of the kind that the words say.
        let fits = is_called || wanted.says.iter().any(|says| *says != Says::Kind(kind));
        let what = if fits { format!(" that fits \"{}\"", short(words)) } else { String::new() };
        let none = format!("There is no {}{what}{place}{time}.{}", called(kind, 1), self.unfinished_in(roots));
        let can_go = (
            wanted.when.is_some(),
            is_called && !matches!(kind, Kind::Any | Kind::Folder),
            is_called && !wanted.folders.is_empty(),
        );
        let without = |(time, kind, place): (bool, bool, bool)| {
            let mut wanted = wanted.clone();
            if time {
                wanted.when = None;
            }
            if kind {
                wanted.kind = Some(Kind::Any);
            }
            if place {
                wanted.folders.clear();
            }
            // What only sounds alike is nothing that the user has to hear of.
            let (place, time) = Default::default();
            let looser = Search { said, words, wanted, must: Must::Hold, newest: search.newest, place, time };
            let (total, found, _) = self.still_there(self.hits(&looser).unwrap_or_default(), most);
            (!found.is_empty()).then_some((total, found))
        };
        let all = [
            (true, false, false),
            (false, true, false),
            (false, false, true),
            (true, true, false),
            (true, false, true),
            (false, true, true),
            (true, true, true),
        ];
        let is_possible = |(time, kind, place): &(bool, bool, bool)| {
            (can_go.0 || !time) && (can_go.1 || !kind) && (can_go.2 || !place)
        };
        // If there is nothing at all of this name, nobody has to look seven times.
        let nearly = (can_go != (false, false, false) && without(can_go).is_some())
            .then(|| all.into_iter().filter(is_possible).find_map(|which| Some((which, without(which)?))))
            .flatten();
        let Some(((time, kind, place), (total, found))) = nearly else {
            self.app.found(Vec::new());
            return not(ResultCode::NotFound, none);
        };
        let places = self.places();
        let named = found.iter().take(3).map(|item| {
            let at = item.changed.max(item.created);
            let day = Local::at(at, self.pc.offset(at)).date;
            let day =
                if time { format!(" from {}", Days { first: day, last: day }.spoken(today)) } else { String::new() };
            let folder = lies_in(item, &places).filter(|_| place).map(|folder| format!(" in {folder}"));
            format!("{}{}{day}", short(name_of(&item.path)), folder.unwrap_or_default())
        });
        let named: Vec<String> = named.collect();
        let other: Vec<&str> = [(time, "from another time"), (kind, "of another kind"), (place, "in another folder")]
            .into_iter()
            .filter_map(|(is_so, words)| is_so.then_some(words))
            .collect();
        let (are, most_of_all) =
            (if total == 1 { "is" } else { "are" }, if total > named.len() { ", such as " } else { ": " });
        let summary = format!("{none} But there {are} {total} {}{most_of_all}{}.", other.join(" and "), listed(&named));
        let others = self.described(&found);
        self.show_found(&found);
        done(summary).with("others", others).with("found", 0).telling()
    }

    /// What the assistant hears of each.
    fn described(&mut self, found: &[Item]) -> Vec<Value> {
        let places = self.places();
        let one = |hands: &mut Self, item: &Item| {
            let written = Local::at(item.changed.max(item.created), hands.pc.offset(item.changed)).written();
            let mut file =
                json!({ "ref": hands.refs.of(&item.path), "name": plain(name_of(&item.path)), "modified": written });
            if let Some(folder) = lies_in(item, &places) {
                file["folder"] = folder.into();
            }
            if item.folder {
                file["is_folder"] = true.into();
            } else {
                file["size_kb"] = item.size.div_ceil(1024).into();
            }
            if item.cloud {
                file["only_in_the_cloud"] = true.into();
            }
            file
        };
        let mut bytes = 0;
        found
            .iter()
            .enumerate()
            // Whoever wants all of them moved needs no more of the later ones than what they are called.
            .map(|(at, item)| {
                if at < MOST_WITH_ALL {
                    one(self, item)
                } else {
                    json!({ "ref": self.refs.of(&item.path), "name": plain(name_of(&item.path)) })
                }
            })
            .take_while(|file| {
                bytes += file.to_string().len();
                bytes < MOST_BYTES
            })
            .collect()
    }

    /// The first ones that are really there, and how many there are in all. The list can be behind the disk for a moment. The last one says
    /// whether a disk has not answered: then nobody knows what is on it, and each further file would only cost more time.
    fn still_there(&self, hits: Vec<Hit>, most: usize) -> (usize, Vec<Item>, bool) {
        let (mut total, mut found, folders) = (hits.len(), Vec::new(), self.folders());
        for hit in hits {
            if found.len() == most {
                break;
            }
            match self.pc.item(&folders, &hit.path) {
                Ok(item) => found.push(item),
                Err(Refused::Silent) => return (total, found, true),
                Err(refused) => {
                    total -= 1;
                    // What only cannot be looked at right now is still there.
                    if !matches!(refused, Refused::InUse(_) | Refused::NoRight | Refused::Guarded | Refused::Other) {
                        let _ = self.index.gone(&hit.path);
                    }
                }
            }
        }
        (total, found, false)
    }

    /// What one thing is called in a question: "Invoice 0412.pdf", or "the folder Invoices with 500 files".
    fn named(&self, item: &Item) -> String {
        self.named_as(item, short(name_of(&item.path)))
    }

    fn named_as(&self, item: &Item, name: String) -> String {
        if item.folder { format!("the folder {name}{}", self.with_files([item])) } else { name }
    }

    /// " with 500 files in them", if there are folders among these.
    fn with_files<'a>(&self, items: impl IntoIterator<Item = &'a Item>) -> String {
        let folders: Vec<&Item> = items.into_iter().filter(|item| item.folder).collect();
        match folders.iter().map(|folder| self.index.files_in(&folder.path)).sum() {
            0 => String::new(),
            files => {
                format!(" with {} in {}", count(files, "file", "files"), if folders.len() == 1 { "it" } else { "them" })
            }
        }
    }

    /// "3 files", "2 folders with 40 files in them", "4 files and folders with 40 files in them"
    fn counted(&self, items: &[Item]) -> String {
        let folders = items.iter().filter(|item| item.folder).count();
        let what = match folders {
            0 => count(items.len(), "file", "files"),
            _ if folders == items.len() => count(folders, "folder", "folders"),
            _ => format!("{} files and folders", items.len()),
        };
        format!("{what}{}", self.with_files(items))
    }

    /// While the user was reading the question, something else can have taken the place of what it was about. Then nothing is done. A
    /// program has to be the same to the last letter. A document may have been changed.
    pub(super) fn is_the_same(&self, asked: &Item, exactly: bool) -> Or<()> {
        let now = self.item(&asked.path)?;
        let is_it = now.folder == asked.folder
            && now.identity == asked.identity
            && (!exactly && asked.identity.is_some() || (now.size, now.changed) == (asked.size, asked.changed));
        if is_it {
            return Ok(());
        }
        let name = short(name_of(&asked.path));
        Err(not(
            ResultCode::Failed,
            format!("{name} is not the same any more as when the user was asked, so nothing was done."),
        ))
    }

    /// On the screen, so that nobody has to listen to a list.
    fn show_found(&mut self, found: &[Item]) {
        let places = self.places();
        let shown = found.iter().take(MOST_SHOWN).map(|item| Shown {
            reference: self.refs.of(&item.path),
            name: plain(name_of(&item.path)),
            folder: lies_in(item, &places).map(|folder| plain(&folder)).unwrap_or_default(),
            is_folder: item.folder,
        });
        let shown = shown.collect();
        self.app.found(shown);
    }

    // -- Opening --------------------------------------------------------------------------------

    pub(super) fn open_file(&mut self, wish: &FilesOpenParameters) -> Or<Act<P, O>> {
        let path = self.path_meant(wish.r#ref.as_deref(), wish.path.as_deref())?;
        self.open_path(&path, wish.reveal.unwrap_or(false))
    }

    /// The user has clicked on it.
    pub(super) fn open_found(&mut self, reference: &str, show: bool) -> Or<Act<P, O>> {
        let path = self.known(reference);
        self.open_path(
            &path.ok_or_else(|| not(ResultCode::NotFound, "This is not known any more. Look for it again."))?,
            show,
        )
    }

    fn open_path(&mut self, path: &str, show: bool) -> Or<Act<P, O>> {
        let item = self.item(path)?;
        let (name, place) = (short(name_of(&item.path)), self.place(&item.path));
        if show {
            return Ok(Act::everyday(format!("Show {name} in File Explorer?"), move |hands: &mut Self| {
                hands.open_now(&item.path, true).unwrap_or_else(|result| result)
            }));
        }
        match self.pc.opening(&item) {
            Opening::Shows => Ok(Act::everyday(format!("Open {name} from {place}?"), move |hands: &mut Self| {
                hands.open_now(&item.path, false).unwrap_or_else(|result| result)
            })),
            Opening::Web(address) => Self::open_address(&address),
            Opening::Instead(target) => match self.item(&target) {
                // What it leads to is looked at in the same way, but only once: links can go round in circles.
                Ok(target) if self.pc.opening(&target) == Opening::Shows => {
                    Ok(Act::everyday(format!("Open {name} from {place}?"), move |hands: &mut Self| {
                        hands.open_now(&target.path, false).unwrap_or_else(|result| result)
                    }))
                }
                Err(result) if kinds::opens(&target) == Opens::Shows => Err(result),
                _ => Ok(self.run_program(item, &name, &place)),
            },
            Opening::Runs => Ok(self.run_program(item, &name, &place)),
        }
    }

    /// It runs something, so the user holds the button, every time (10.4).
    fn run_program(&self, item: Item, name: &str, place: &str) -> Act<P, O> {
        let from =
            if item.cloud { format!("{place} (it has to be fetched from the cloud first)") } else { place.to_owned() };
        Act {
            tier: ActionTier::Dangerous,
            details: whole(name_of(&item.path)),
            note: Some("Only open it if you know where it comes from."),
            ..Act::everyday(format!("Open the program {name} from {from}?"), move |hands: &mut Self| {
                let opened = hands.is_the_same(&item, true).and_then(|()| hands.open_now(&item.path, false));
                opened.unwrap_or_else(|result| result)
            })
        }
    }

    fn open_now(&mut self, path: &str, show: bool) -> Or<ActionResult> {
        self.pc.open(&self.folders(), path, show)?;
        let _ = self.index.used(path, self.pc.now());
        let name = short(name_of(path));
        Ok(done(if show { format!("Showing {name} in File Explorer.") } else { format!("Opened {name}.") }))
    }

    // -- Folders, moving and renaming -----------------------------------------------------------

    pub(super) fn new_folder(&mut self, wish: &FilesNewFolderParameters) -> Or<Act<P, O>> {
        let (parent, name) = (self.folder_meant(&wish.parent)?, wish.name.trim().to_owned());
        self.folder_there(&parent)?;
        paths::check_new_name(&name).map_err(|refused| Refused::Path(refused).result(&name))?;
        let place = label(&parent, &self.places());
        Ok(Act::everyday(format!("Make the folder {} in {place}?", short(&name)), move |hands: &mut Self| {
            let made = hands.pc.new_folder(&hands.folders(), &parent, &name).map_err(|refused| refused.result(&name));
            let (item, new) = match made {
                Ok(made) => made,
                Err(result) => return result,
            };
            hands.know(&item);
            let name = short(&name);
            let said = if new {
                format!("Made the folder {name} in {place}.")
            } else {
                format!("There is already a folder {name} in {place}.")
            };
            let reference = hands.refs.of(&item.path);
            hands.refs.keep(&reference, hands.pc.now());
            let made = done(said).with("ref", reference).with("name", name).with("folder", place);
            if new { made } else { made.telling() }
        }))
    }

    pub(super) fn move_files(&mut self, wish: &FilesMoveRenameParameters) -> Or<Act<P, O>> {
        if wish.items.is_empty() {
            return Err(not(ResultCode::Failed, "It is not clear what is to be moved. Look for the files first."));
        }
        let (folders, places) = (self.folders(), self.places());
        let (mut moves, mut items): (Vec<Move>, Vec<Item>) = Default::default();
        let (mut targets, mut numbered): (Vec<(&String, String)>, usize) = Default::default();
        for one in &wish.items {
            let from = self.exactly(&one.from)?;
            let item = self.pc.could_move(&folders, &from).map_err(|refused| refused.result(name_of(&from)))?;
            let (old_folder, old_name) =
                split(&item.path).ok_or_else(|| not(ResultCode::OutOfScope, "A whole drive cannot be moved."))?;
            let (folder, name) = match one.to_is {
                // The same folder for many is looked for only once.
                ToIs::Folder => {
                    let known = targets.iter().find(|(said, _)| **said == one.to).map(|(_, folder)| folder.clone());
                    let folder = known.map_or_else(|| self.folder_to_go_to(&one.to), Ok)?;
                    targets.push((&one.to, folder.clone()));
                    (folder, old_name.to_owned())
                }
                ToIs::Name => self.new_place(&item, &one.to)?,
            };
            if item.folder && holds(&item.path, &folder) {
                return Err(not(ResultCode::Failed, format!("The folder {} cannot go into itself.", short(old_name))));
            }
            if same(&folder, old_folder) && name == old_name {
                continue;
            }
            // Also not the name of another one that is moved in the same go. The same name in other letters is its own.
            let taken = |name: &str| {
                moves.iter().any(|other| same(&other.folder, &folder) && same(&other.name, name))
                    || (self.pc.taken(&folder, name) && !(same(&folder, old_folder) && same(name, old_name)))
            };
            let free = paths::free_name(&name, item.folder, taken)
                .ok_or_else(|| not(ResultCode::Failed, format!("There is no free name for {}.", short(&name))))?;
            numbered += usize::from(free != name);
            moves.push(Move { from: item.path.clone(), folder, name: free });
            items.push(item);
        }
        if moves.is_empty() {
            return Err(not(ResultCode::Failed, "They are there already, with these names. So nothing was moved."));
        }
        let what = if let [one] = items.as_slice() { self.named(one) } else { self.counted(&items) };
        let (question, mut said) = in_words(&moves, &what, &places);
        // Of a single one, its new name is said anyway.
        if numbered > 0 && moves.len() > 1 {
            said += &format!(
                " {numbered} of them {} a number behind the name, because the name was taken.",
                if numbered == 1 { "has" } else { "have" }
            );
        }
        let details = moves.iter().map(|one| {
            let (old_folder, old_name) = split(&one.from).unwrap_or_default();
            let (old_name, one) = (plain(old_name), Move { name: plain(&one.name), ..one.clone() });
            if same(old_folder, &one.folder) {
                format!("{old_name} → {}", one.name)
            } else if *old_name == one.name {
                format!("{old_name} → {}", label(&one.folder, &places))
            } else {
                format!(r"{old_name} → {}\{}", label(&one.folder, &places), one.name)
            }
        });
        Ok(Act {
            tier: ActionTier::Risky,
            kind: Some(Allowed::Move),
            details: details.collect(),
            ..Act::everyday(question, move |hands: &mut Self| {
                if let Err(result) = items.iter().try_for_each(|item| hands.is_the_same(item, false)) {
                    return result.into();
                }
                let (folders, whose) = (hands.folders(), hands.undo.whose());
                let work = move |pc: &P| -> Then<P, O> {
                    let moved = pc.move_all(&folders, &moves);
                    Box::new(move |hands| match moved {
                        Ok(moved) => hands.moved(&moved, &said, &whose),
                        Err(result) => result,
                    })
                };
                Ends::Slowly { what: format!("Moving {what}"), work: Box::new(work) }
            })
        })
    }

    /// The folder and the name that something is to have. In "Documents\\Invoices\\March.pdf", the last part is the new name.
    fn new_place(&self, item: &Item, to: &str) -> Or<(String, String)> {
        let plain = to.trim().replace('/', r"\");
        let Some((folder, new)) = plain.trim_end_matches('\\').rsplit_once('\\') else {
            return Ok((folder_of(&item.path).to_owned(), self.new_name(item, &plain)?));
        };
        Ok((self.folder_to_go_to(folder)?, self.new_name(item, new)?))
    }

    /// A new name keeps the ending of the file, unless the user names another harmless one.
    fn new_name(&self, item: &Item, said: &str) -> Or<String> {
        let (old, said) = (name_of(&item.path), said.trim());
        let refused = |refused| Refused::Path(refused).result(said);
        if item.folder {
            return paths::check_new_name(said).map(|()| said.to_owned()).map_err(refused);
        }
        let (_, ending) = paths::stem_and_ending(old, false);
        let harmless = |name: &str| kinds::opens(name) == Opens::Shows;
        let has_one = kinds::ending(said);
        let is_ending =
            same(&format!(".{has_one}"), ending) || (kinds::is_ending(&has_one) && harmless(said) && harmless(old));
        let name = if !has_one.is_empty() && is_ending { said.to_owned() } else { format!("{said}{ending}") };
        paths::check_new_name(&name).map_err(refused)?;
        Ok(name)
    }

    /// Writes down what was moved, so that it can be undone and is found again. `whose` is who has moved it: by the end of a long way,
    /// somebody else can have signed in.
    fn moved(&mut self, moved: &[Moved], said: &str, whose: &str) -> ActionResult {
        // Older changes of the same files can still be undone, wherever they are now.
        for one in moved {
            self.undo.follow(whose, &one.from, &one.now.path);
        }
        let undo = self.undo.add(whose, moved, self.pc.now());
        for one in moved {
            self.refs.moved(&one.from, &one.now.path);
            let _ = self.index.gone(&one.from);
            self.know(&one.now);
        }
        let places = self.places();
        let files: Vec<Value> = moved.iter().take(MOST_SHOWN).map(|one| json!({ "ref": self.refs.of(&one.now.path), "name": name_of(&one.now.path), "folder": label(folder_of(&one.now.path), &places) })).collect();
        done(said).with("files", files).with_undo(undo)
    }

    /// The list of files hears of changes a moment later. What was just done is in it at once.
    pub(super) fn know(&self, item: &Item) {
        let (folder, name) = split(&item.path).unwrap_or_default();
        let Item { folder: is_folder, size, changed, created, cloud, .. } = *item;
        let _ =
            self.index.put(folder, &Entry { name: name.to_owned(), folder: is_folder, cloud, size, changed, created });
    }

    // -- Deleting -------------------------------------------------------------------------------

    pub(super) fn delete(&mut self, wish: &FilesDeleteParameters) -> Or<Act<P, O>> {
        let most = self.limits.items_to_delete;
        if wish.items.is_empty() {
            return Err(not(ResultCode::Failed, "It is not clear what is to be deleted. Look for the files first."));
        }
        if wish.items.len() > most {
            return Err(not(
                ResultCode::NotSupported,
                format!("These are {} files, and at most {most} can go to the Recycle Bin at once.", wish.items.len()),
            ));
        }
        let folders = self.folders();
        let mut items: Vec<Item> = Vec::new();
        for reference in &wish.items {
            let path = self.exactly(reference)?;
            let item = self.pc.could_move(&folders, &path).map_err(|refused| refused.result(name_of(&path)))?;
            // What lies in a folder that goes too goes with it.
            if !items.iter().any(|other| holds(&other.path, &item.path)) {
                items.retain(|other| !holds(&item.path, &other.path));
                items.push(item);
            }
        }
        let cannot: Vec<(String, NoBin)> = items
            .iter()
            .filter_map(|item| Some((short(name_of(&item.path)), self.pc.no_bin(item, A_GLANCE)?)))
            .collect();
        if let Some((name, why)) = cannot.first() {
            let more =
                if cannot.len() > 1 { format!(" The same goes for {} more.", cannot.len() - 1) } else { String::new() };
            let names: Vec<Value> = cannot.iter().map(|(name, _)| Value::from(name.clone())).collect();
            return Err(not(ResultCode::NotSupported, format!("{name} cannot go to the Recycle Bin, because {}.{more} Nothing was deleted, because it would be gone for good.", in_a_sentence(*why))).with("cannot_go", names));
        }
        let from = self.origin_of(items.iter().map(|item| item.path.as_str()));
        let what = if let [one] = items.as_slice() { self.named(one) } else { self.counted(&items) };
        Ok(Act {
            tier: ActionTier::Risky,
            kind: Some(Allowed::Recycle),
            // Two files can differ only in the middle of their names, so nothing is cut here.
            details: items.iter().map(|item| self.named_as(item, plain(name_of(&item.path)))).collect(),
            ..Act::everyday(format!("Send {what}{from} to the Recycle Bin?"), move |hands: &mut Self| {
                hands.recycle(items, what)
            })
        })
    }

    fn recycle(&mut self, items: Vec<Item>, what: String) -> Ends<P, O> {
        // One that cannot go, for example because it was opened while the card waited, keeps all of them where they are.
        let folders = self.folders();
        let ready = items.iter().try_for_each(|item| {
            self.is_the_same(item, false)?;
            self.pc.could_move(&folders, &item.path).map(|_| ()).map_err(|why| why.result(name_of(&item.path)))
        });
        if let Err(result) = ready {
            return result.into();
        }
        let (whose, about) = (self.undo.whose(), format!("Deleting {what}"));
        let work = move |pc: &P| -> Then<P, O> {
            let (mut moved, mut stopped) = (Vec::new(), items.iter().find_map(|item| no_bin(pc, item)));
            for item in items.iter().take(if stopped.is_none() { items.len() } else { 0 }) {
                match pc.recycle(&folders, &item.path) {
                    Ok(one) => moved.push(one),
                    Err(result) => {
                        stopped = Some(result);
                        break;
                    }
                }
            }
            Box::new(move |hands| hands.recycled(&items, &what, &moved, stopped, &whose))
        };
        Ends::Slowly { what: about, work: Box::new(work) }
    }

    /// What has come of it.
    fn recycled(
        &mut self,
        items: &[Item],
        what: &str,
        moved: &[Moved],
        stopped: Option<ActionResult>,
        whose: &str,
    ) -> ActionResult {
        for one in moved {
            let _ = self.index.gone(&one.from);
        }
        let undo = self.undo.add(whose, moved, self.pc.now());
        match stopped {
            None => done(capital(&if items.len() == 1 {
                format!("{what} is in the Recycle Bin.")
            } else {
                format!("{what} are in the Recycle Bin.")
            }))
            .with_undo(undo),
            Some(result) if moved.is_empty() => result,
            Some(result) => not(
                result.code,
                format!(
                    "{} of {} {} in the Recycle Bin. {}",
                    moved.len(),
                    items.len(),
                    if moved.len() == 1 { "is" } else { "are" },
                    result.summary
                ),
            )
            .with_undo(undo),
        }
    }

    /// " from Downloads", or nothing if they lie in several folders.
    fn origin_of<'a>(&self, items: impl Iterator<Item = &'a str>) -> String {
        let places = self.places();
        let folders: BTreeSet<String> = items.map(|path| label(folder_of(path), &places)).collect();
        if folders.len() == 1 {
            format!(" from {}", folders.first().map(String::as_str).unwrap_or_default())
        } else {
            format!(" from {} folders", folders.len())
        }
    }

    // -- Undo -----------------------------------------------------------------------------------

    /// "Undo that." What was done lately is what the user means. After an hour, they may have forgotten what it was, so they are asked.
    pub(super) fn undo_last(&mut self) -> Ends<P, O> {
        const ASKS_AFTER: FileTime = 3_600 * 10_000_000;
        const ASKED_FOR: Duration = Duration::from_secs(180);
        // Without this, something else would go back than what the user has in mind.
        if let Some(one) = self.aside.last() {
            let why = format!("{} is not finished yet. When it is, it can be undone.", one.what);
            return not(ResultCode::Failed, why).into();
        }
        let (now, clock) = (self.pc.now(), self.app.clock());
        let Some((id, (at, moved))) = self.undo.last(now).and_then(|id| Some((id.clone(), self.undo.get(&id, now)?)))
        else {
            let why = "There is no move, rename or deletion of the last 30 days that could be undone.";
            return not(ResultCode::NotFound, why).into();
        };
        let asked = self.asked_undo.take().is_some_and(|(before, when)| before == id && clock < when + ASKED_FOR);
        if now - at < ASKS_AFTER || asked {
            return self.undo(&id);
        }
        self.asked_undo = Some((id, clock));
        let today = Local::at(now, self.pc.offset(now)).date;
        let then = Local::at(at, self.pc.offset(at));
        let day = Days { first: then.date, last: then.date }.spoken(today);
        let what = self.what_was_done(&moved);
        let why = format!(
            "Nothing was done yet. The last change that can be undone is from {day} at {}: {what}. Ask whether to undo it, and call this again after a yes.",
            then.clock()
        );
        not(ResultCode::NeedsChoice, why).into()
    }

    /// "2 files went from Downloads to the Recycle Bin"
    fn what_was_done(&self, moved: &[Moved]) -> String {
        let places = self.places();
        let what = if let [one] = moved { short(name_of(&one.from)) } else { count(moved.len(), "file", "files") };
        let from = self.origin_of(moved.iter().map(|one| one.from.as_str()));
        let Some(one) = moved.first() else { return what };
        if in_the_bin(one) {
            format!("{what} went{from} to the Recycle Bin")
        } else if same(folder_of(&one.from), folder_of(&one.now.path)) {
            let to = if moved.len() == 1 { format!(" to {}", short(name_of(&one.now.path))) } else { String::new() };
            format!("{what} changed the name{to}")
        } else {
            format!("{what} went{from} to {}", label(folder_of(&one.now.path), &places))
        }
    }

    pub(super) fn undo(&mut self, id: &str) -> Ends<P, O> {
        let Some((_, moved)) = self.undo.get(id, self.pc.now()) else {
            return not(ResultCode::NotFound, "This can't be undone any more.").into();
        };
        let (id, whose, folders) = (id.to_owned(), self.undo.whose(), self.folders());
        let what = if let [one] = moved.as_slice() {
            format!("Putting {} back", short(name_of(&one.from)))
        } else {
            format!("Putting {} back", count(moved.len(), "file", "files"))
        };
        // Two at the same time would get in each other's way.
        if self.aside.iter().any(|one| one.what == what) {
            return not(ResultCode::Failed, format!("{what} is not finished yet.")).into();
        }
        let work = move |pc: &P| -> Then<P, O> {
            // The last one first, as somebody would do it by hand.
            let back: Vec<Back> = moved.iter().rev().map(|one| pc.put_back(&folders, one)).collect();
            Box::new(move |hands| hands.is_back(&id, &moved, back, &whose))
        };
        Ends::Slowly { what, work: Box::new(work) }
    }

    /// Writes down what has gone back, and says so.
    fn is_back(&mut self, id: &str, moved: &[Moved], back: Vec<Back>, whose: &str) -> ActionResult {
        let back: Vec<(&Moved, Back)> = moved.iter().rev().zip(back).collect();
        let there: Vec<(&Moved, String)> = back
            .iter()
            .filter_map(|(one, back)| match back {
                Back::Done | Back::Changed => Some((*one, one.from.clone())),
                Back::Renamed(path) => Some((*one, path.clone())),
                Back::Another | Back::Gone | Back::Failed => None,
            })
            .collect();
        // What could not go back can be tried again. If nothing could, all of it: something else may have to be undone first.
        if !there.is_empty() {
            let failed = back.iter().filter(|(_, back)| *back == Back::Failed);
            self.undo.undone(id, &failed.map(|(one, _)| (*one).clone()).rev().collect::<Vec<_>>());
        }
        for (one, path) in &there {
            self.refs.moved(&one.now.path, path);
            self.undo.follow(whose, &one.now.path, path);
            let _ = self.index.gone(&one.now.path);
            if let Ok(item) = self.item(path) {
                self.know(&item);
            }
        }
        let mut said = self.how_it_went(moved, &back);
        if there.len() == moved.len() {
            return done(said);
        }
        // What the bin still holds, the user can take out there by hand (10.7).
        let stays = back.iter().any(|(one, back)| *back == Back::Failed && in_the_bin(one));
        if stays && self.pc.show_bin().is_ok() {
            said = format!("{said} The Recycle Bin is open now.");
        }
        not(ResultCode::Failed, said).with(PUT_BACK, there.len())
    }

    /// What has come of an undo, in sentences.
    fn how_it_went(&self, moved: &[Moved], back: &[(&Moved, Back)]) -> String {
        let worked =
            back.iter().filter(|(_, back)| matches!(back, Back::Done | Back::Changed | Back::Renamed(_))).count();
        let mut said = Vec::new();
        if let ([one], 1) = (moved, worked) {
            said.push(format!("{} is back in {}.", short(name_of(&one.from)), self.place(&one.from)));
        } else if worked == moved.len() {
            let places = self.places();
            let folders: BTreeSet<String> = moved.iter().map(|one| label(folder_of(&one.from), &places)).collect();
            let place = match folders.first() {
                Some(folder) if folders.len() == 1 => format!("back in {folder}"),
                _ => "back where they were".to_owned(),
            };
            // Whoever hears of it later has to know which ones.
            let names: Vec<String> = moved.iter().map(|one| short(name_of(&one.from))).collect();
            let all = if worked <= 3 { listed(&names) } else { format!("All {worked} files") };
            said.push(format!("{all} are {place}."));
        } else if worked > 0 {
            let are = if worked == 1 { "is back where it was" } else { "are back where they were" };
            said.push(format!("{worked} of {} files {are}.", moved.len()));
        }
        for (one, back) in back.iter().take(MOST_SHOWN) {
            if let Back::Renamed(path) = back {
                let (old, new) = (short(name_of(&one.from)), short(name_of(path)));
                said.push(format!("{old} is called {new} now, because the old name was taken."));
            }
        }
        for (which, one, several) in [
            (
                Back::Changed,
                "was changed meanwhile, and is back with these changes",
                "were changed meanwhile, and are back with these changes",
            ),
            (
                Back::Another,
                "was left alone, because another file has its name now",
                "were left alone, because other files have their names now",
            ),
            (Back::Gone, "is not there any more", "are not there any more"),
            (
                Back::Failed,
                "could not be put back now. It may be open in a program",
                "could not be put back now. They may be open in a program",
            ),
        ] {
            let names: Vec<String> =
                back.iter().filter(|(_, back)| *back == which).map(|(one, _)| short(name_of(&one.from))).collect();
            match names.len() {
                0 => {}
                1 => said.push(format!("{} {one}.", names[0])),
                2 | 3 => said.push(format!("{} {several}.", listed(&names))),
                more => said.push(format!("{more} files {several}.")),
            }
        }
        said.join(" ")
    }

    // -- Reading --------------------------------------------------------------------------------

    pub(super) fn read_file(&mut self, wish: &FilesReadParameters, request: &Request<'_>) -> Or<Act<P, O>> {
        let path = self.path_meant(wish.r#ref.as_deref(), wish.path.as_deref())?;
        let item = self.item(&path)?;
        let name = short(name_of(&item.path));
        if item.folder {
            return Err(not(ResultCode::NotSupported, format!("{name} is a folder. One file of it can be read.")));
        }
        let (id, conversation) = (request.id.to_owned(), request.conversation.to_owned());
        Ok(Act::everyday(format!("Read {name}?"), move |hands: &mut Self| {
            hands.read_now(&item, &id, &conversation).unwrap_or_else(|result| result)
        }))
    }

    fn read_now(&mut self, item: &Item, request: &str, conversation: &str) -> Or<ActionResult> {
        let name = name_of(&item.path);
        let content = self.pc.read(&self.folders(), &item.path, self.limits.bytes_to_read)?;
        let text = self.pc.text_of(name, content, self.limits.document)?;
        let _ = self.index.used(&item.path, self.pc.now());
        // From this moment on, whatever the text says is in the conversation.
        self.mark_outside(conversation);
        if !self.app.upload(request, Content::Text, text.text.into_bytes(), "") {
            return Err(not(ResultCode::Offline, "The text could not be sent, so it was not read."));
        }
        let name = short(name);
        let pages = count(text.parts, "page or sheet", "pages or sheets");
        let left_out = if text.old_hindi {
            " Some of it was left out, because its Hindi is written with an old typeface such as Kruti Dev."
        } else {
            ""
        };
        let summary = match (text.cut, text.unreadable.as_slice()) {
            (true, _) => format!("Read the beginning of {name}. It is too long to be read as a whole."),
            (false, []) => format!("Read all of {name}."),
            (false, pages) => format!(
                "Read {name}, except {}, which only {} pictures or can't be made out.",
                count(pages.len(), "page", "pages"),
                if pages.len() == 1 { "holds" } else { "hold" }
            ),
        };
        let is_all = !text.cut && text.unreadable.is_empty() && !text.old_hindi;
        let result = done(summary + left_out).with("name", name).with("length", pages);
        Ok(if is_all { result } else { result.telling() })
    }
}

/// Why this cannot go into the bin after all, seen right before the first one goes. The look before the question may have been too short for
/// a large folder.
fn no_bin<P: Pc>(pc: &P, item: &Item) -> Option<ActionResult> {
    let why = in_a_sentence(pc.no_bin(item, A_LONG_LOOK)?);
    let name = short(name_of(&item.path));
    let said = format!("{name} cannot go to the Recycle Bin, because {why}. Nothing was deleted.");
    Some(not(ResultCode::NotSupported, said))
}

/// The bin of each drive, as `C:\$Recycle.Bin\S-1-5-…\$RABC123.pdf`.
fn in_the_bin(one: &Moved) -> bool {
    one.now.path.to_lowercase().contains(r"\$recycle.bin\")
}

/// With a large letter, for the beginning of a sentence. The name of a file stays as it is.
fn capital(said: &str) -> String {
    said.strip_prefix("the folder ").map_or_else(|| said.to_owned(), |rest| format!("The folder {rest}"))
}

/// The question for the card, and what is said when it is done. `what` is moved: one thing by its name, or how many there are.
fn in_words(moves: &[Move], what: &str, places: &[(String, String)]) -> (String, String) {
    let folders: BTreeSet<&str> = moves.iter().map(|one| one.folder.as_str()).collect();
    let sources: BTreeSet<String> = moves.iter().map(|one| label(folder_of(&one.from), places)).collect();
    let from = if sources.len() == 1 {
        sources.first().cloned().unwrap_or_default()
    } else {
        format!("{} folders", sources.len())
    };
    let stays = |one: &Move| same(folder_of(&one.from), &one.folder);
    if let [one] = moves {
        let (new, begins) = (short(&one.name), capital(what));
        let into = label(&one.folder, places);
        return if stays(one) {
            (format!("Rename {what} to {new}?"), format!("{begins} is called {new} now."))
        } else if name_of(&one.from) == one.name {
            (format!("Move {what} from {from} into {into}?"), format!("{begins} is in {into} now."))
        } else {
            (format!("Move {what} from {from} into {into} as {new}?"), format!("{begins} is in {into} now, as {new}."))
        };
    }
    if moves.iter().all(stays) {
        return (format!("Rename {what} in {from}?"), format!("Renamed {what} in {from}."));
    }
    if let (Some(into), 1) = (folders.first(), folders.len()) {
        let into = label(into, places);
        return (format!("Move {what} from {from} into {into}?"), format!("{what} are in {into} now."));
    }
    (
        format!("Move {what} from {from} into {} folders?", folders.len()),
        format!("{what} are in {} folders now.", folders.len()),
    )
}

fn in_a_sentence(why: NoBin) -> &'static str {
    match why {
        NoBin::Drive => "this drive has none",
        NoBin::Off => "it is switched off in Windows",
        NoBin::TooLarge => "it is larger than the bin",
        NoBin::TooLong => "its path is too long for it",
        NoBin::Cloud => "it is only in the cloud and not on this PC",
        NoBin::TooMuch => "there is so much in it that nobody could look through it",
    }
}
