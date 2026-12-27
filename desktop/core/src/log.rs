//! The log of the app, a small file on this PC (spec 5.5, 13.13). A line holds the time, the name of an event and at most a
//! code. There is no way to write anything else into it, so no text, address or token can end up there.

use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use crate::link::now;

/// One old file of this size is kept, so that both together hardly grow beyond a megabyte.
const LARGEST: u64 = 512 * 1024;

pub struct Log {
    file: PathBuf,
    open: Mutex<Option<File>>,
}

impl Log {
    pub fn open(folder: &Path) -> Self {
        let file = folder.join("beckon.log");
        let _ = fs::create_dir_all(folder);
        let log = Self { file, open: Mutex::new(None) };
        log.begin(&mut log.open.lock().expect("nobody else has it yet"));
        log
    }

    /// Opens the file, or a new one if it has grown too large.
    fn begin(&self, open: &mut Option<File>) {
        if fs::metadata(&self.file).is_ok_and(|file| file.len() > LARGEST) {
            // Windows gives no other name to a file that is open.
            *open = None;
            let _ = fs::rename(&self.file, self.file.with_file_name("beckon-old.log"));
        }
        if open.is_none() {
            *open = OpenOptions::new().create(true).append(true).open(&self.file).ok();
        }
    }

    pub fn event(&self, name: &'static str) {
        self.write(name, "");
    }

    /// The code has to be one word of letters, digits and simple signs. Anything else is left out.
    pub fn event_with(&self, name: &'static str, code: &str) {
        let simple = !code.is_empty()
            && code.len() <= 60
            && code.chars().all(|c| c.is_ascii_alphanumeric() || "._- ".contains(c));
        self.write(name, if simple { code } else { "?" });
    }

    fn write(&self, name: &str, code: &str) {
        let open = &mut *self.open.lock().expect("no other thread has failed with the log");
        // The app can run for weeks.
        self.begin(open);
        if let Some(file) = open {
            let _ = writeln!(file, "{} {name}{}{code}", now(), if code.is_empty() { "" } else { " " });
        }
    }

    pub fn file(&self) -> &Path {
        &self.file
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_holds_an_event_and_a_code_and_never_a_text() {
        let folder = std::env::temp_dir().join(format!("beckon-log-{}", crate::secret::random_text(6)));
        let log = Log::open(&folder);
        log.event("app.started");
        log.event_with("api.refused", "401 code_wrong");
        log.event_with("api.refused", "asha@example.com, my secret");
        let text = fs::read_to_string(log.file()).unwrap();
        let lines: Vec<_> = text.lines().map(|line| line.split_once(' ').unwrap().1).collect();
        assert_eq!(lines, ["app.started", "api.refused 401 code_wrong", "api.refused ?"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_log_that_has_grown_too_large_starts_anew() {
        let folder = std::env::temp_dir().join(format!("beckon-log-{}", crate::secret::random_text(6)));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("beckon.log"), vec![b'x'; usize::try_from(LARGEST).unwrap() + 1]).unwrap();
        let log = Log::open(&folder);
        log.event("app.started");
        assert!(fs::metadata(folder.join("beckon.log")).unwrap().len() < 100);
        assert_eq!(fs::metadata(folder.join("beckon-old.log")).unwrap().len(), LARGEST + 1);
        // Also while the app is running.
        for _ in 0..=LARGEST / 40 {
            log.event("speaker.problem");
        }
        let sizes = ["beckon.log", "beckon-old.log"].map(|name| fs::metadata(folder.join(name)).unwrap().len());
        assert!(sizes[0] < 100 * 1024 && (LARGEST..LARGEST + 100).contains(&sizes[1]), "{sizes:?}");
        fs::remove_dir_all(folder).unwrap();
    }
}
