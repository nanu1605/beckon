//! The names of all files in the allowed folders, so that one is found at once (spec 13.9): "the PDF I downloaded yesterday".
//!
//! It is a database of its own, and nothing in it is worth keeping: whatever is wrong with it, it is made anew. Names, folders, sizes
//! and dates are in it, and never what a file holds. A search reads through all of it, which takes a quarter of a second with half a
//! million files, and needs no memory in between.

use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::{Mutex, MutexGuard},
};

use beckon_protocol::actions::{FilesFindParametersKind as Kind, FilesFindParametersSort as Sort};
use rusqlite::{Connection, OptionalExtension, params};

use super::{
    kinds,
    names::{Query, fold, letters, rank},
    paths,
    search::Says,
    when::FileTime,
};

/// From here on, a name holds the words that were said.
pub const CALLED_SO: f32 = 0.75;
/// So much counts it that a file is also of the kind that was said.
const COMES_FIRST: f32 = 0.1;

/// Something in a folder, as the disk lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub folder: bool,
    /// It is only in the cloud.
    pub cloud: bool,
    pub size: u64,
    pub changed: FileTime,
    pub created: FileTime,
}

/// What somebody looks for.
#[derive(Clone, Default)]
pub struct Wanted {
    /// Words from its name.
    pub name: Option<Query>,
    /// These as well, with those that say what kind of file it is. Whatever has them in its name comes first.
    pub whole: Option<Query>,
    /// What the words say about the kind. Beside a name, these come first, and without one, nothing else is wanted.
    pub says: Vec<Says>,
    /// One of these at the end of the name, in small letters, or one of them behind a dot as all of it.
    pub endings: Vec<String>,
    pub kind: Option<Kind>,
    /// Saved or changed from the first moment on, and before the second one.
    pub when: Option<(FileTime, FileTime)>,
    /// Only in these folders and below them. Everywhere if there are none.
    pub folders: Vec<String>,
    pub sort: Option<Sort>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    pub path: String,
    pub entry: Entry,
    /// How well its name fits, from 0 to 1.
    pub fits: f32,
}

pub struct Index(Mutex<Connection>);

/// A change of this makes the index anew.
const VERSION: i64 = 1;

impl Index {
    /// Opens the index in the folder of the app, and makes it if it is not there or not as it should be.
    pub fn open(folder: &Path) -> Self {
        let file = folder.join("files.db");
        let database = Self::connect(&file).or_else(|_| {
            for ending in ["", "-wal", "-shm"] {
                let _ = fs::remove_file(folder.join(format!("files.db{ending}")));
            }
            Self::connect(&file)
        });
        Self(Mutex::new(
            database
                .or_else(|_| Self::connect(Path::new(":memory:")))
                .expect("a database in memory can always be opened"),
        ))
    }

    /// For tests.
    #[cfg(test)]
    pub fn in_memory() -> Self {
        Self(Mutex::new(Self::connect(Path::new(":memory:")).unwrap()))
    }

    #[cfg(test)]
    pub fn folder_number(&self, path: &str) -> i64 {
        known(&self.database(), path).unwrap().unwrap()
    }

    fn connect(file: &Path) -> rusqlite::Result<Connection> {
        let database = Connection::open(file)?;
        database.pragma_update(None, "journal_mode", "WAL")?;
        // Whatever is lost when the power fails is found again at the next start.
        database.pragma_update(None, "synchronous", "OFF")?;
        let version: i64 = database.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version != VERSION {
            database.execute_batch(
                "DROP TABLE IF EXISTS folder; DROP TABLE IF EXISTS file; DROP TABLE IF EXISTS used; DROP TABLE IF EXISTS looked;
                 CREATE TABLE folder (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, path TEXT NOT NULL);
                 CREATE TABLE file (
                     folder INTEGER NOT NULL, name TEXT NOT NULL, folded TEXT NOT NULL, letters INTEGER NOT NULL, is_folder INTEGER NOT NULL,
                     cloud INTEGER NOT NULL, size INTEGER NOT NULL, changed INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (folder, name)
                 ) WITHOUT ROWID;
                 CREATE TABLE used (key TEXT PRIMARY KEY, at INTEGER NOT NULL, times INTEGER NOT NULL) WITHOUT ROWID;
                 CREATE TABLE looked (key TEXT PRIMARY KEY) WITHOUT ROWID;",
            )?;
            database.pragma_update(None, "user_version", VERSION)?;
        }
        Ok(database)
    }

    fn database(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().expect("no other thread has failed with the index")
    }

    /// Takes over a folder with everything that lies directly in it. Only what differs is written, so a look through all folders costs
    /// next to nothing if nothing has changed. Returns the number of the folder, for `finish`.
    pub fn folder(&self, path: &str, entries: &[Entry]) -> rusqlite::Result<i64> {
        let mut database = self.database();
        let work = database.transaction()?;
        let id = number_of(&work, path)?;
        {
            let mut known = work
                .prepare_cached("SELECT name, size, changed, created, is_folder, cloud FROM file WHERE folder = ?1")?;
            let mut left = known
                .query_map([id], |row| {
                    let facts: (i64, i64, i64, bool, bool) =
                        (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?);
                    Ok((row.get::<_, String>(0)?, facts))
                })?
                .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()?;
            for entry in entries {
                let facts = (entry.size.cast_signed(), entry.changed, entry.created, entry.folder, entry.cloud);
                if left.remove(&entry.name) != Some(facts) {
                    write(&work, id, entry)?;
                }
            }
            for name in left.into_keys() {
                work.prepare_cached("DELETE FROM file WHERE folder = ?1 AND name = ?2")?.execute(params![id, name])?;
            }
        }
        work.commit()?;
        Ok(id)
    }

    /// Takes over what lies in a folder right now, before anybody says that something is not there. Nothing is forgotten here: what has
    /// gone is found out when it is asked for by itself.
    pub fn learn(&self, folder: &str, entries: &[Entry]) -> rusqlite::Result<()> {
        let mut database = self.database();
        let work = database.transaction()?;
        let id = number_of(&work, folder)?;
        {
            let mut known = work.prepare_cached(
                "SELECT 1 FROM file WHERE folder = ?1 AND name = ?2 AND size = ?3 AND changed = ?4 AND created = ?5 AND is_folder = ?6 AND cloud = ?7",
            )?;
            for entry in entries {
                let size = entry.size.cast_signed();
                let facts = params![id, entry.name, size, entry.changed, entry.created, entry.folder, entry.cloud];
                if !known.exists(facts)? {
                    write(&work, id, entry)?;
                }
            }
        }
        work.commit()
    }

    /// A look through `root` is over. Folders in it that it did not come by are gone.
    pub fn finish(&self, root: &str, seen: &HashSet<i64>) -> rusqlite::Result<()> {
        let mut database = self.database();
        let work = database.transaction()?;
        let (key, from, to) = below(root);
        let gone: Vec<i64> = {
            let mut all = work.prepare_cached("SELECT id FROM folder WHERE key = ?1 OR (key >= ?2 AND key < ?3)")?;
            all.query_map(params![key, from, to], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for id in gone.iter().filter(|id| !seen.contains(id)) {
            forget(&work, *id)?;
        }
        work.execute("INSERT OR IGNORE INTO looked VALUES (?1)", [key])?;
        work.commit()
    }

    /// Whether all of these folders were looked through at least once. Until then, what is not found may still be there.
    pub fn is_complete(&self, roots: &[String]) -> bool {
        let database = self.database();
        let looked =
            |root: &String| database.query_row("SELECT 1 FROM looked WHERE key = ?1", [key(root)], |_| Ok(())).is_ok();
        roots.iter().all(looked)
    }

    /// How many files lie in a folder and everything below it, as far as is known.
    pub fn files_in(&self, folder: &str) -> usize {
        let (key, from, to) = below(folder);
        let all = "SELECT count(*) FROM file JOIN folder ON folder.id = file.folder
                   WHERE is_folder = 0 AND (folder.key = ?1 OR (folder.key >= ?2 AND folder.key < ?3))";
        let count: rusqlite::Result<i64> = self.database().query_row(all, params![key, from, to], |row| row.get(0));
        count.ok().and_then(|count| usize::try_from(count).ok()).unwrap_or(0)
    }

    /// Something is new or different.
    pub fn put(&self, folder: &str, entry: &Entry) -> rusqlite::Result<()> {
        let mut database = self.database();
        let work = database.transaction()?;
        let id = number_of(&work, folder)?;
        write(&work, id, entry)?;
        work.commit()
    }

    /// Something is gone, with everything in it if it was a folder.
    pub fn gone(&self, path: &str) -> rusqlite::Result<()> {
        let mut database = self.database();
        let work = database.transaction()?;
        if let Some((folder, name)) = paths::split(path)
            && let Some(id) = known(&work, folder)?
        {
            // The disk may write the name in other letters than it was first seen in.
            work.prepare_cached("DELETE FROM file WHERE folder = ?1 AND lower(name) = lower(?2)")?
                .execute(params![id, name])?;
        }
        let (key, from, to) = below(path);
        let inside: Vec<i64> = {
            let mut all = work.prepare_cached("SELECT id FROM folder WHERE key = ?1 OR (key >= ?2 AND key < ?3)")?;
            all.query_map(params![key, from, to], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for id in inside {
            forget(&work, id)?;
        }
        work.commit()
    }

    /// Forgets everything that is not in one of these folders, because the user does not allow it any more.
    pub fn keep_only(&self, roots: &[String]) -> rusqlite::Result<()> {
        let mut database = self.database();
        let work = database.transaction()?;
        let all: Vec<(i64, String)> = {
            let mut all = work.prepare_cached("SELECT id, path FROM folder")?;
            all.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (id, _) in all.iter().filter(|(_, path)| !roots.iter().any(|root| paths::holds(root, path))) {
            forget(&work, *id)?;
        }
        // If it is allowed again, it has to be looked through again. Until then, nobody may say that something is not there.
        let looked: Vec<String> = {
            let mut all = work.prepare_cached("SELECT key FROM looked")?;
            all.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for key in looked.iter().filter(|key| !roots.iter().any(|root| paths::holds(root, key))) {
            work.execute("DELETE FROM looked WHERE key = ?1", [key])?;
        }
        work.commit()
    }

    /// The user has opened a file. What is used lately and often comes first among equals.
    pub fn used(&self, path: &str, at: FileTime) -> rusqlite::Result<()> {
        self.database().execute(
            "INSERT INTO used VALUES (?1, ?2, 1) ON CONFLICT (key) DO UPDATE SET at = max(at, excluded.at), times = times + (excluded.at > at)",
            params![key(path), at],
        )?;
        Ok(())
    }

    /// How many files and folders are known.
    pub fn count(&self) -> i64 {
        self.database().query_row("SELECT count(*) FROM file", [], |row| row.get(0)).unwrap_or(0)
    }

    /// Everything that fits, the best first.
    pub fn find(&self, wanted: &Wanted, now: FileTime) -> rusqlite::Result<Vec<Hit>> {
        const DAY: f32 = 864_000_000_000.0;
        let database = self.database();
        let mut hits: Vec<(f32, Hit)> = Vec::new();
        let mut spare = Vec::new();
        let (from, to) = wanted.when.unwrap_or((i64::MIN, i64::MAX));
        let mut all = database.prepare_cached(
            "SELECT folder.path, name, folded, letters, is_folder, cloud, size, changed, created FROM file JOIN folder ON folder.id = file.folder
             WHERE (changed >= ?1 AND changed < ?2) OR (created >= ?1 AND created < ?2)",
        )?;
        let mut used = database.prepare_cached("SELECT at, times FROM used WHERE key = ?1")?;
        let mut rows = all.query(params![from, to])?;
        while let Some(row) = rows.next()? {
            let folded = row.get_ref(2)?.as_str()?;
            let mask = row.get::<_, i64>(3)?.cast_unsigned();
            let mut score = |query: &Option<Query>| {
                query
                    .as_ref()
                    .filter(|query| query.can(mask))
                    .map_or(0.0, |query| query.score(folded, mask, &mut spare))
            };
            let whole = score(&wanted.whole);
            let mut fits = if wanted.name.is_some() { score(&wanted.name).max(whole) } else { 1.0 };
            if fits <= 0.0 {
                continue;
            }
            let (folder, name) = (row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?);
            let is_folder: bool = row.get(4)?;
            let is_said = wanted.says.is_empty() || wanted.says.iter().any(|says| says.fits(name, is_folder));
            let is_called_so = whole >= CALLED_SO;
            if wanted.name.is_some() {
                fits += if is_said && !wanted.says.is_empty() { COMES_FIRST } else { 0.0 };
            } else if is_called_so {
                fits += COMES_FIRST;
            } else if !is_said {
                continue;
            }
            if !wanted.kind.is_none_or(|kind| kinds::is_a(name, is_folder, kind))
                || !(wanted.endings.is_empty() || (!is_folder && ends_with_one(name, &wanted.endings)))
                || !(wanted.folders.is_empty() || wanted.folders.iter().any(|root| paths::holds(root, folder)))
            {
                continue;
            }
            let entry = Entry {
                name: name.to_owned(),
                folder: is_folder,
                cloud: row.get(5)?,
                size: row.get::<_, i64>(6)?.cast_unsigned(),
                changed: row.get(7)?,
                created: row.get(8)?,
            };
            let path = paths::join(folder, name);
            let known: Option<(i64, u16)> =
                used.query_row([key(&path)], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
            let (at, times) = known.unwrap_or((0, 0));
            #[expect(clippy::cast_precision_loss, reason = "a day more or less makes no difference")]
            let days = (now - entry.changed.max(entry.created).max(at)) as f32 / DAY;
            hits.push((rank(fits, days, times), Hit { path, entry, fits }));
        }
        let newest = |hit: &Hit| hit.entry.changed.max(hit.entry.created);
        match wanted.sort {
            Some(Sort::Oldest) => hits.sort_by_key(|(_, hit)| newest(hit)),
            Some(Sort::Largest) => hits.sort_by_key(|(_, hit)| std::cmp::Reverse(hit.entry.size)),
            Some(Sort::Name) => hits.sort_by_cached_key(|(_, hit)| {
                let mut folded = String::new();
                fold(&hit.entry.name, &mut folded);
                folded
            }),
            // Without any words, there is no best match.
            None if wanted.name.is_some() || wanted.whole.is_some() => hits.sort_by(|a, b| b.0.total_cmp(&a.0)),
            Some(Sort::Newest) | None => hits.sort_by_key(|(_, hit)| std::cmp::Reverse(newest(hit))),
        }
        Ok(hits.into_iter().map(|(_, hit)| hit).collect())
    }
}

/// ".env" is a whole name, and ".tar.gz" the end of one.
fn ends_with_one(name: &str, endings: &[String]) -> bool {
    let name = name.to_lowercase();
    endings.iter().any(|ending| name.strip_suffix(ending.as_str()).is_some_and(|rest| rest.ends_with('.')))
}

/// How paths are compared: Windows does not tell small letters from capitals.
fn key(path: &str) -> String {
    path.trim_end_matches('\\').to_lowercase()
}

/// The key of a folder, and the range in which the keys of all folders below it lie.
fn below(path: &str) -> (String, String, String) {
    let key = key(path);
    // "]" is the sign after "\".
    let (from, to) = (format!(r"{key}\"), format!("{key}]"));
    (key, from, to)
}

fn known(work: &Connection, folder: &str) -> rusqlite::Result<Option<i64>> {
    work.prepare_cached("SELECT id FROM folder WHERE key = ?1")?.query_row([key(folder)], |row| row.get(0)).optional()
}

fn number_of(work: &Connection, folder: &str) -> rusqlite::Result<i64> {
    if let Some(id) = known(work, folder)? {
        return Ok(id);
    }
    work.prepare_cached("INSERT INTO folder (key, path) VALUES (?1, ?2)")?.execute(params![key(folder), folder])?;
    Ok(work.last_insert_rowid())
}

fn write(work: &Connection, folder: i64, entry: &Entry) -> rusqlite::Result<()> {
    let mut folded = String::new();
    fold(&entry.name, &mut folded);
    let mask = letters(&folded).cast_signed();
    work.prepare_cached("INSERT OR REPLACE INTO file VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")?.execute(
        params![
            folder,
            entry.name,
            folded,
            mask,
            entry.folder,
            entry.cloud,
            entry.size.cast_signed(),
            entry.changed,
            entry.created
        ],
    )?;
    Ok(())
}

fn forget(work: &Connection, folder: i64) -> rusqlite::Result<()> {
    work.prepare_cached("DELETE FROM file WHERE folder = ?1")?.execute([folder])?;
    work.prepare_cached("DELETE FROM folder WHERE id = ?1")?.execute([folder])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret::random_text;

    const DAY: i64 = 864_000_000_000;
    const NOW: i64 = 400_000 * DAY;

    fn file(name: &str, days_ago: i64, size: u64) -> Entry {
        Entry {
            name: name.to_owned(),
            folder: false,
            cloud: false,
            size,
            changed: NOW - days_ago * DAY,
            created: NOW - days_ago * DAY,
        }
    }

    fn folder(name: &str) -> Entry {
        Entry { folder: true, ..file(name, 100, 0) }
    }

    fn index() -> Index {
        let index = Index::in_memory();
        index
            .folder(
                r"C:\Docs",
                &[
                    folder("Invoices"),
                    file("Budget 2026.xlsx", 3, 9_000),
                    file("Budget 2025.xlsx", 300, 8_000),
                    file("Notes.txt", 0, 10),
                ],
            )
            .unwrap();
        index
            .folder(r"C:\Docs\Invoices", &[file("Invoice 0412.pdf", 1, 500), file("Invoice 0418.pdf", 2, 700)])
            .unwrap();
        index
            .folder(r"C:\Down", &[file("setup.exe", 1, 90_000), file("बिजली बिल.pdf", 1, 400), folder("Photos")])
            .unwrap();
        index
    }

    fn names(index: &Index, wanted: &Wanted) -> Vec<String> {
        index.find(wanted, NOW).unwrap().into_iter().map(|hit| hit.entry.name).collect()
    }

    fn named(name: &str) -> Wanted {
        Wanted { name: Some(Query::of(name)), ..Wanted::default() }
    }

    #[test]
    fn a_file_is_found_by_what_people_say_of_it() {
        let index = index();
        assert_eq!(names(&index, &named("budget 2026"))[0], "Budget 2026.xlsx");
        assert_eq!(names(&index, &named("bijli bill")), ["बिजली बिल.pdf"]);
        // "The PDF I downloaded yesterday"
        let yesterday = Some((NOW - DAY, NOW));
        let pdf = Wanted {
            kind: Some(Kind::Pdf),
            when: yesterday,
            folders: vec![r"c:\DOWN".to_owned()],
            ..Wanted::default()
        };
        assert_eq!(names(&index, &pdf), ["बिजली बिल.pdf"]);
        assert_eq!(names(&index, &Wanted { when: yesterday, ..Wanted::default() }).len(), 3);
        assert_eq!(names(&index, &Wanted { endings: vec!["exe".to_owned()], ..Wanted::default() }), ["setup.exe"]);
        assert_eq!(
            names(&index, &Wanted { kind: Some(Kind::Folder), sort: Some(Sort::Name), ..Wanted::default() }),
            ["Invoices", "Photos"]
        );
        assert_eq!(names(&index, &Wanted { sort: Some(Sort::Largest), ..Wanted::default() })[0], "setup.exe");
        assert_eq!(
            names(&index, &Wanted { sort: Some(Sort::Oldest), kind: Some(Kind::Spreadsheet), ..Wanted::default() }),
            ["Budget 2025.xlsx", "Budget 2026.xlsx"]
        );
        assert_eq!(names(&index, &Wanted::default())[0], "Notes.txt", "the newest one comes first");
        assert!(names(&index, &named("passport")).is_empty());
        let hit = &index.find(&named("invoice 0418"), NOW).unwrap()[0];
        assert_eq!((hit.path.as_str(), hit.entry.size), (r"C:\Docs\Invoices\Invoice 0418.pdf", 700));
    }

    #[test]
    fn what_is_used_comes_first_among_equals() {
        let index = index();
        assert_eq!(names(&index, &named("invoice"))[0], "Invoice 0412.pdf", "the newer one");
        index.used(r"c:\docs\invoices\invoice 0418.pdf", NOW).unwrap();
        assert_eq!(names(&index, &named("invoice"))[0], "Invoice 0418.pdf");
    }

    #[test]
    fn it_follows_what_happens_on_the_disk() {
        let index = index();
        assert_eq!(index.count(), 9);
        index.put(r"C:\Docs", &file("New.txt", 0, 1)).unwrap();
        index.put(r"C:\Docs", &file("New.txt", 0, 2)).unwrap();
        assert_eq!(index.find(&named("new"), NOW).unwrap()[0].entry.size, 2);
        index.gone(r"C:\Docs\NEW.TXT").unwrap();
        assert!(names(&index, &named("new")).is_empty());
        // A folder goes with everything in it, and one whose name only begins like it stays.
        index.folder(r"C:\Docs\Invoices old", &[file("Invoice 0001.pdf", 900, 1)]).unwrap();
        index.gone(r"C:\Docs\Invoices").unwrap();
        assert_eq!(names(&index, &named("invoice")), ["Invoice 0001.pdf"]);

        // The next look through everything finds one folder less, and a file that was renamed.
        let mut seen = HashSet::from([index.folder(r"C:\Docs", &[file("Budget final.xlsx", 0, 9_000)]).unwrap()]);
        index.finish(r"C:\Docs", &seen).unwrap();
        assert_eq!(
            names(&index, &Wanted { folders: vec![r"C:\Docs".to_owned()], ..Wanted::default() }),
            ["Budget final.xlsx"]
        );
        assert!(
            names(&index, &Wanted::default()).contains(&"setup.exe".to_owned()),
            "the other folder was not looked at"
        );
        assert!(
            index.is_complete(&[r"c:\docs".to_owned()])
                && !index.is_complete(&[r"C:\Docs".to_owned(), r"C:\Down".to_owned()])
        );
        seen.clear();
        index.keep_only(&[r"C:\Docs".to_owned()]).unwrap();
        assert_eq!(index.count(), 1);
    }

    #[test]
    fn a_broken_index_is_made_anew() {
        let place = std::env::temp_dir().join(format!("beckon-index-{}", random_text(6)));
        fs::create_dir_all(&place).unwrap();
        fs::write(
            place.join("files.db"),
            "this is no database, and it is long enough to be taken for one at first sight",
        )
        .unwrap();
        let index = Index::open(&place);
        index.folder(r"C:\Docs", &[file("a.txt", 0, 1)]).unwrap();
        drop(index);
        assert_eq!(Index::open(&place).count(), 1, "it is there after a restart");
        fs::remove_dir_all(place).unwrap();
    }
}
