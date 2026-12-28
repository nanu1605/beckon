//! Finding, opening, moving, deleting and reading files (actions 13 to 18), and taking it back (10.7).

use std::collections::BTreeSet;

use beckon_protocol::{
    actions::{
        ActionTier, FilesDeleteParameters, FilesFindParameters, FilesFindParametersKind as Kind,
        FilesMoveRenameParameters, FilesNewFolderParameters, FilesOpenParameters, FilesReadParameters,
    },
    protocol::{ActionResult, ResultCode},
};
use serde_json::{Value, json};

use super::{
    approval::Kind as Allowed,
    hands::{Act, Content, Hands, Outside, Request, Shown},
    index::{Entry, Hit, Wanted},
    kinds::{self, Opens, called},
    names::{Meant, Query, pick},
    paths::{self, folder_of, holds, name_of, same, split},
    pc::{Back, Item, Move, Moved, NoBin, Opening, Pc},
    results::{Or, With, count, done, listed, not, plain, short},
    scope::{Known, Refused, label},
    when::{Days, Local},
};

/// More than this is no answer to "find", and a message has room for no more long names.
const MOST_FOUND: usize = 50;
/// Nobody reads more than this on the screen.
const MOST_SHOWN: usize = 8;
/// So many folders with the same name are searched.
const MOST_FOLDERS: usize = 5;

/// Words that say what kind of file is meant, and not how it is called.
fn is_kind_word(word: &str) -> bool {
    const WORDS: &str = "pdf pdfs photo photos picture pictures image images video videos movie song songs music audio excel sheet \
        spreadsheet spreadsheets word powerpoint presentation document documents doc docs folder folders wali wala";
    WORDS.split(' ').any(|known| known == word)
}

impl<P: Pc, O: Outside> Hands<P, O> {
    // -- Which one is meant ---------------------------------------------------------------------

    /// The file or folder behind a reference, a path or the name of a folder.
    fn path_meant(&self, reference: Option<&str>, path: Option<&str>) -> Or<String> {
        let said = reference.or(path).map(str::trim).filter(|said| !said.is_empty());
        let Some(said) = said else {
            return Err(not(ResultCode::Failed, "It is not clear which file is meant. Look for it first."));
        };
        if let Some(path) = self.refs.path(said) {
            return Ok(path.to_owned());
        }
        if said.starts_with("f_") {
            return Err(not(
                ResultCode::NotFound,
                format!("There is no file with the reference {said}. Look for it again."),
            ));
        }
        self.folder_meant(said)
    }

    /// The folder that somebody means: "downloads", `Documents\Invoices`, a reference, a whole path, or the name of any folder that
    /// is known.
    pub(super) fn folder_meant(&self, said: &str) -> Or<String> {
        let said = said.trim();
        if let Some(path) = self.refs.path(said) {
            return Ok(path.to_owned());
        }
        if said.contains(':') || said.starts_with(r"\\") || said.starts_with("//") {
            return paths::clean(said).map_err(|refused| Refused::Path(refused).result(said));
        }
        let plain = said.replace('/', r"\");
        let (first, rest) = plain.trim_matches('\\').split_once('\\').unwrap_or((plain.trim_matches('\\'), ""));
        let start = self.start_of(first)?;
        if rest.is_empty() {
            Ok(start)
        } else {
            paths::clean(&paths::join(&start, rest)).map_err(|refused| Refused::Path(refused).result(said))
        }
    }

    fn start_of(&self, first: &str) -> Or<String> {
        if let Some(known) = Known::meant(first) {
            return self
                .pc
                .known(known)
                .ok_or_else(|| not(ResultCode::NotFound, format!("Windows does not say where {} is.", known.name())));
        }
        if let Some((path, _)) = self.places().into_iter().find(|(_, name)| same(name, first)) {
            return Ok(path);
        }
        let folders = self.folders_called(first);
        match folders.as_slice() {
            [] => Err(not(
                ResultCode::NotFound,
                format!("There is no folder called {} in the allowed folders.", short(first)),
            )),
            [one] => Ok(one.clone()),
            several => {
                let places = self.places();
                let options: Vec<Value> = several.iter().map(|path| Value::from(label(path, &places))).collect();
                Err(not(
                    ResultCode::NeedsChoice,
                    format!("There are {} folders called {}.", several.len(), short(first)),
                )
                .with("options", options))
            }
        }
    }

    fn folders_called(&self, name: &str) -> Vec<String> {
        let wanted = Wanted { name: Some(Query::of(name)), kind: Some(Kind::Folder), ..Wanted::default() };
        let hits = self.index.find(&wanted, self.pc.now()).unwrap_or_default();
        let exact: Vec<String> =
            hits.iter().filter(|hit| same(&hit.entry.name, name)).map(|hit| hit.path.clone()).collect();
        if !exact.is_empty() {
            return exact.into_iter().take(MOST_FOLDERS).collect();
        }
        match pick(&Query::of(name), &hits, |hit| vec![&hit.entry.name]) {
            Meant::Nothing => Vec::new(),
            Meant::One(hit) => vec![hit.path.clone()],
            // One that only sounds alike is not what somebody means.
            Meant::Unsure(hits) if hits.len() == 1 => Vec::new(),
            Meant::Unsure(hits) => hits.into_iter().take(MOST_FOLDERS).map(|hit| hit.path.clone()).collect(),
        }
    }

    pub(super) fn item(&self, path: &str) -> Or<Item> {
        self.pc.item(&self.folders(), path).map_err(|refused| refused.result(name_of(path)))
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
        let mut wanted = Wanted { kind: Some(kind), sort: wish.sort, ..Wanted::default() };
        let said = wish.query.as_deref().map(str::trim).unwrap_or_default();
        let endings: Vec<String> = said
            .split([' ', ','])
            .filter_map(|word| word.strip_prefix('.').or(word.strip_prefix("*.")))
            .map(str::to_lowercase)
            .collect();
        let words: Vec<&str> =
            said.split([' ', ',']).filter(|word| !word.starts_with('.') && !word.starts_with("*.")).collect();
        wanted.endings = endings.into_iter().filter(|ending| !ending.is_empty()).collect();
        let query = Query::of(&words.join(" "));
        // "The photos from yesterday": the word is no part of a name. "Photos of the wedding" keeps the wedding.
        let only_kind = kind != Kind::Any && query.words().all(is_kind_word);
        if !query.is_empty() && !only_kind {
            wanted.name = Some(if kind == Kind::Any { query } else { query.without(is_kind_word) });
        }
        let days = match wish.when.as_deref().map(str::trim).filter(|when| !when.is_empty()) {
            None => None,
            Some(when) => Some(Days::parse(when, today).ok_or_else(|| {
                not(ResultCode::Failed, format!("The time \"{}\" is not clear. It can be today, yesterday, this week, or a range such as 2026-12-01..2026-12-07.", short(when)))
            })?),
        };
        wanted.when = days.map(|days| days.moments(|at| self.pc.offset(at)));
        let mut place = String::new();
        if let Some(said) = wish.r#where.as_deref().map(str::trim).filter(|said| !said.is_empty()) {
            let folders = match self.folder_meant(said) {
                Ok(folder) => vec![folder],
                // It may be in any of them.
                Err(result) if result.code == ResultCode::NeedsChoice => self.folders_called(said),
                Err(result) => return Err(result),
            };
            place = if folders.len() == 1 {
                format!(" in {}", label(&folders[0], &self.places()))
            } else {
                format!(" in the folders called {}", short(said))
            };
            wanted.folders = folders;
        }
        let mut hits = self
            .index
            .find(&wanted, now)
            .map_err(|_| not(ResultCode::Failed, "The list of files could not be read."))?;
        // What only shares a word with the best one is not meant.
        let best = hits.iter().map(|hit| hit.fits).fold(0.0, f32::max);
        hits.retain(|hit| hit.fits >= best * 0.75);
        let time = days
            .map(|days| format!(" from {}", days.spoken(today)))
            .unwrap_or_default()
            .replace(" from from ", " from ");
        let most = wish.limit.and_then(|limit| usize::try_from(limit).ok()).unwrap_or(5).clamp(1, MOST_FOUND);
        let (total, found, silent) = self.still_there(hits, most);
        if found.is_empty() && silent {
            self.app.found(Vec::new());
            let why = "The disk or the server with these files does not answer, so nothing could be found. Try again in a moment.";
            return Ok(not(ResultCode::Timeout, why));
        }
        if found.is_empty() {
            self.app.found(Vec::new());
            let what = wanted.name.as_ref().map(|_| format!(" that fits \"{}\"", short(said))).unwrap_or_default();
            // Nobody ever looks through a folder that is not there, such as one on a disk that is not plugged in.
            let is_there = |path: &String| self.pc.item(&self.folders(), path).is_ok();
            let roots: Vec<String> = self.places().into_iter().map(|(path, _)| path).filter(is_there).collect();
            let unfinished = if self.index.is_complete(&roots) {
                ""
            } else {
                " The list of files is still being made, so it may be found in a few minutes."
            };
            return Ok(not(
                ResultCode::NotFound,
                format!("There is no {}{what}{place}{time}.{unfinished}", called(kind, 1)),
            ));
        }
        let places = self.places();
        let one = |hands: &mut Self, item: &Item| {
            let written = Local::at(item.changed.max(item.created), hands.pc.offset(item.changed)).written();
            let mut file = json!({ "ref": hands.refs.of(&item.path), "name": name_of(&item.path), "folder": label(folder_of(&item.path), &places), "modified": written });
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
        let files: Vec<Value> = found.iter().map(|item| one(self, item)).collect();
        self.show_found(&found);
        let what = |number: usize| format!("{number} {}", called(kind, number));
        let summary = if total == 1 {
            format!(
                "Found 1 {}{time}: {} in {}.",
                called(kind, 1),
                short(name_of(&found[0].path)),
                label(folder_of(&found[0].path), &places)
            )
        } else if total > found.len() {
            format!("Found {}{place}{time}. These are the first {}.", what(total), found.len())
        } else {
            format!("Found {}{place}{time}.", what(total))
        };
        Ok(done(summary).with("files", files).with("found", total))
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
                Err(_) => {
                    total -= 1;
                    let _ = self.index.gone(&hit.path);
                }
            }
        }
        (total, found, false)
    }

    /// What one thing is called in a question: "Invoice 0412.pdf", or "the folder Invoices with 500 files".
    fn named(&self, item: &Item) -> String {
        let name = short(name_of(&item.path));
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
    fn is_the_same(&self, asked: &Item, exactly: bool) -> Or<()> {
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
            name: name_of(&item.path).to_owned(),
            folder: label(folder_of(&item.path), &places),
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
    pub(super) fn open_found(&mut self, reference: &str) -> Or<Act<P, O>> {
        let path = self.refs.path(reference).map(str::to_owned);
        self.open_path(
            &path.ok_or_else(|| not(ResultCode::NotFound, "This is not known any more. Look for it again."))?,
            false,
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
            done(said).with("ref", hands.refs.of(&item.path)).with("name", name).with("folder", place)
        }))
    }

    pub(super) fn move_files(&mut self, wish: &FilesMoveRenameParameters) -> Or<Act<P, O>> {
        if wish.items.is_empty() {
            return Err(not(ResultCode::Failed, "It is not clear what is to be moved. Look for the files first."));
        }
        let (folders, places) = (self.folders(), self.places());
        let (mut moves, mut items): (Vec<Move>, Vec<Item>) = Default::default();
        for one in &wish.items {
            let from = self.path_meant(Some(&one.from), None)?;
            let item = self.pc.could_move(&folders, &from).map_err(|refused| refused.result(name_of(&from)))?;
            let (old_folder, old_name) =
                split(&item.path).ok_or_else(|| not(ResultCode::OutOfScope, "A whole drive cannot be moved."))?;
            let (folder, name) = self.destination(&item, &one.to)?;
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
            moves.push(Move { from: item.path.clone(), folder, name: free });
            items.push(item);
        }
        if moves.is_empty() {
            return Err(not(ResultCode::Failed, "They are there already, with these names. So nothing was moved."));
        }
        let what = if let [one] = items.as_slice() { self.named(one) } else { self.counted(&items) };
        let (question, said) = in_words(&moves, &what, &places);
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
                let same = items.iter().try_for_each(|item| hands.is_the_same(item, false));
                match same.and_then(|()| hands.pc.move_all(&hands.folders(), &moves)) {
                    Ok(moved) => hands.moved(&moved, &said),
                    Err(result) => result,
                }
            })
        })
    }

    /// The folder and the name that something is to have. `to` is a folder that exists, or a new name.
    fn destination(&self, item: &Item, to: &str) -> Or<(String, String)> {
        let (to, name) = (to.trim(), name_of(&item.path));
        // "invoice.pdf" is a new name, also if there is a folder "Invoices".
        let ending = kinds::ending(to);
        if !item.folder && (1..=5).contains(&ending.len()) && ending.is_ascii() && !to.contains(['\\', '/', ':']) {
            return Ok((folder_of(&item.path).to_owned(), self.new_name(item, to)?));
        }
        let meant = self.folder_meant(to);
        if let Ok(folder) = &meant
            && self.item(folder).is_ok_and(|there| there.folder)
        {
            return Ok((folder.clone(), name.to_owned()));
        }
        // "Documents\Invoices\March.pdf": the last part is the new name.
        let plain = to.replace('/', r"\");
        if let Some((folder, new)) = plain.rsplit_once('\\') {
            let folder = self.folder_meant(folder)?;
            if !self.item(&folder)?.folder {
                return Err(not(ResultCode::NotFound, format!("There is no folder {} yet. Make it first.", short(to))));
            }
            return Ok((folder, self.new_name(item, new)?));
        }
        if let Err(result) = meant
            && result.code == ResultCode::NeedsChoice
        {
            return Err(result);
        }
        Ok((folder_of(&item.path).to_owned(), self.new_name(item, to)?))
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
        let is_ending = same(&format!(".{has_one}"), ending) || (is_known(&has_one) && harmless(said) && harmless(old));
        let name = if !has_one.is_empty() && is_ending { said.to_owned() } else { format!("{said}{ending}") };
        paths::check_new_name(&name).map_err(refused)?;
        Ok(name)
    }

    /// Writes down what was moved, so that it can be undone and is found again.
    fn moved(&mut self, moved: &[Moved], said: &str) -> ActionResult {
        let undo = self.undo.add(moved, self.pc.now());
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
            let path = self.path_meant(Some(reference), None)?;
            let item = self.pc.could_move(&folders, &path).map_err(|refused| refused.result(name_of(&path)))?;
            // What lies in a folder that goes too goes with it.
            if !items.iter().any(|other| holds(&other.path, &item.path)) {
                items.retain(|other| !holds(&item.path, &other.path));
                items.push(item);
            }
        }
        let cannot: Vec<(String, NoBin)> =
            items.iter().filter_map(|item| Some((short(name_of(&item.path)), self.pc.no_bin(item)?))).collect();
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
            details: items.iter().map(|item| self.named(item)).collect(),
            ..Act::everyday(format!("Send {what}{from} to the Recycle Bin?"), move |hands: &mut Self| {
                hands.recycle(&items, &what)
            })
        })
    }

    fn recycle(&mut self, items: &[Item], what: &str) -> ActionResult {
        // One that cannot go, for example because it was opened while the card waited, keeps all of them where they are.
        let folders = self.folders();
        let ready = items.iter().try_for_each(|item| {
            self.is_the_same(item, false)?;
            self.pc.could_move(&folders, &item.path).map(|_| ()).map_err(|why| why.result(name_of(&item.path)))
        });
        if let Err(result) = ready {
            return result;
        }
        let (mut moved, mut stopped) = (Vec::new(), None);
        for item in items {
            match self.pc.recycle(&self.folders(), &item.path) {
                Ok(one) => {
                    let _ = self.index.gone(&item.path);
                    moved.push(one);
                }
                Err(result) => {
                    stopped = Some(result);
                    break;
                }
            }
        }
        let undo = self.undo.add(&moved, self.pc.now());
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
                format!("{} of {} are in the Recycle Bin. {}", moved.len(), items.len(), result.summary),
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

    pub(super) fn undo(&mut self, id: &str) -> ActionResult {
        let Some(moved) = self.undo.get(id, self.pc.now()) else {
            return not(ResultCode::NotFound, "This can't be undone any more.");
        };
        let folders = self.folders();
        // The last one first, as somebody would do it by hand.
        let back: Vec<(&Moved, Back)> = moved.iter().rev().map(|one| (one, self.pc.put_back(&folders, one))).collect();
        for (one, _) in back.iter().filter(|(_, back)| is_back(*back)) {
            self.refs.moved(&one.now.path, &one.from);
            let _ = self.index.gone(&one.now.path);
            if let Ok(item) = self.item(&one.from) {
                self.know(&item);
            }
        }
        let left: Vec<Moved> =
            back.iter().filter(|(_, back)| *back == Back::Failed).map(|(one, _)| (*one).clone()).rev().collect();
        self.undo.undone(id, &left);
        let named = |which: Back| {
            back.iter().filter(|(_, back)| *back == which).map(|(one, _)| short(name_of(&one.from))).collect::<Vec<_>>()
        };
        let worked = back.iter().filter(|(_, back)| is_back(*back)).count();
        let mut said = if let [one] = moved.as_slice()
            && worked == 1
        {
            format!("{} is back in {}.", short(name_of(&one.from)), self.place(&one.from))
        } else {
            format!("{worked} of {} are back where they were.", count(moved.len(), "file", "files"))
                .replace(&format!("{0} of {0} files", moved.len()), &format!("All {} files", moved.len()))
        };
        for (which, words) in [
            (Back::Changed, "was changed meanwhile, and is back with these changes"),
            (Back::Renamed, "has a number behind its name now, because the old name was taken"),
            (Back::Another, "was left alone, because another file has its name now"),
            (Back::Gone, "is not there any more"),
            (Back::Failed, "could not be put back now. It may be open in a program"),
        ] {
            let names = named(which);
            if !names.is_empty() {
                let names = if names.len() > 3 { count(names.len(), "file", "files") } else { listed(&names) };
                said = format!("{said} {names} {words}.");
            }
        }
        if worked == moved.len() {
            return done(said);
        }
        // What the bin still holds, the user can take out there by hand (10.7).
        let in_the_bin = |one: &Moved| one.now.path.to_lowercase().contains(r"\$recycle.bin\");
        if left.iter().any(in_the_bin) && self.pc.show_bin().is_ok() {
            said = format!("{said} The Recycle Bin is open now.");
        }
        not(ResultCode::Failed, said)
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
                "Read {name}, except {}, which only hold pictures or can't be made out.",
                count(pages.len(), "page", "pages")
            ),
        };
        Ok(done(summary + left_out).with("name", name).with("length", pages))
    }
}

fn is_back(back: Back) -> bool {
    matches!(back, Back::Done | Back::Changed | Back::Renamed)
}

/// Endings that people say on purpose: "rename it to notes.md". In "Report 2.0", the last part is none.
fn is_known(ending: &str) -> bool {
    [Kind::Document, Kind::Spreadsheet, Kind::Image, Kind::Video, Kind::Audio]
        .iter()
        .any(|kind| kinds::is_a(&format!("x.{ending}"), false, *kind))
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
    }
}
