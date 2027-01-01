//! What the app remembers on this PC, in a small database in the user's own folder (spec 13.9). Secrets are not in it: they
//! are kept in the [`Vault`](crate::session::Vault).

use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
};

use rusqlite::{Connection, OptionalExtension, params};

use crate::secret::random_text;

/// All clones are the same database.
#[derive(Clone)]
pub struct Settings(Arc<Mutex<Connection>>);

impl Settings {
    /// Opens the database, and makes it if it is not there. A broken one is put aside, because nothing in it is worth more
    /// than an app that starts. If even that does not work, the settings count until the app ends.
    pub fn open(folder: &Path) -> Self {
        let _ = fs::create_dir_all(folder);
        let file = folder.join("beckon.db");
        let database = Self::connect(&file)
            .or_else(|_| {
                let _ = fs::rename(&file, folder.join("beckon-broken.db"));
                Self::connect(&file)
            })
            .or_else(|_| Self::connect(Path::new(":memory:")))
            .expect("a database in memory can always be opened");
        Self(Arc::new(Mutex::new(database)))
    }

    /// Only until the app ends, for tests.
    pub fn in_memory() -> Self {
        Self(Arc::new(Mutex::new(
            Self::connect(Path::new(":memory:")).expect("a database in memory can always be opened"),
        )))
    }

    /// For what else is kept in this database.
    pub(crate) fn database(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().expect("no other thread has failed with the database")
    }

    fn connect(file: &Path) -> rusqlite::Result<Connection> {
        let database = Connection::open(file)?;
        database.pragma_update(None, "journal_mode", "WAL")?;
        database.execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS undo (number INTEGER PRIMARY KEY AUTOINCREMENT, whose TEXT NOT NULL, at INTEGER NOT NULL, items TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS made (number INTEGER PRIMARY KEY, whose TEXT NOT NULL, at INTEGER NOT NULL, path TEXT NOT NULL);",
        )?;
        Ok(database)
    }

    pub fn get(&self, key: &str) -> Option<String> {
        let database = self.database();
        database
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |row| row.get(0))
            .optional()
            .ok()
            .flatten()
    }

    /// Returns whether it was saved. If not, the present value simply counts until the next start.
    pub fn set(&self, key: &str, value: &str) -> bool {
        let database = self.database();
        database
            .execute(
                "INSERT INTO settings VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .is_ok()
    }

    pub fn remove(&self, key: &str) {
        let database = self.database();
        let _ = database.execute("DELETE FROM settings WHERE key = ?1", params![key]);
    }

    /// Tells this installation from all others, so that the server knows the same PC again (12.3).
    pub fn installation(&self) -> String {
        self.get("installation").unwrap_or_else(|| {
            let new = random_text(16);
            self.set("installation", &new);
            new
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("beckon-settings-{name}-{}", random_text(6)));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn what_is_saved_is_there_after_a_restart() {
        let folder = folder("restart");
        let settings = Settings::open(&folder);
        assert_eq!(settings.get("talk"), None);
        assert!(settings.set("talk", "alt+shift+Space") && settings.set("talk", "ctrl+alt+KeyT"));
        let installation = settings.installation();
        drop(settings);
        let again = Settings::open(&folder);
        assert_eq!(again.get("talk").as_deref(), Some("ctrl+alt+KeyT"));
        assert_eq!(again.installation(), installation);
        assert!(installation.len() >= 16);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_broken_file_does_not_keep_the_app_from_starting() {
        let folder = folder("broken");
        fs::write(
            folder.join("beckon.db"),
            "this is no database, and it is long enough to be taken for one at first sight",
        )
        .unwrap();
        let settings = Settings::open(&folder);
        assert!(settings.set("talk", "alt+shift+Space"));
        assert!(folder.join("beckon-broken.db").exists());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn without_a_place_on_the_disk_the_settings_count_until_the_end() {
        let folder = folder("no-place");
        let file = folder.join("a-file");
        fs::write(&file, "").unwrap();
        let settings = Settings::open(&file.join("inside-a-file"));
        assert!(settings.set("talk", "alt+shift+Space"));
        assert_eq!(settings.get("talk").as_deref(), Some("alt+shift+Space"));
        fs::remove_dir_all(folder).unwrap();
    }
}
