//! What the actions need from Windows. `desktop/pc` does it with direct calls (spec 10.1), and the tests have a made-up PC.
//!
//! Every call may take a moment, so nothing of this runs on the main thread. A call that Windows never answers ends after its own
//! limit with the code `timeout`.

use std::{sync::atomic::AtomicBool, time::Duration};

use beckon_protocol::{
    actions::{
        SystemBluetoothParameters, SystemBrightnessParameters, SystemMediaParameters,
        SystemScreenshotParametersArea as Area, SystemVolumeParameters,
    },
    protocol::ActionResult,
};

use super::{
    index::Entry,
    results::Or,
    scope::{Folders, Known, Refused},
    when::FileTime,
};

/// An entry of the list of apps. The list is kept on the disk, so that it is there at the next start.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct App {
    /// Windows starts it under this name, `shell:AppsFolder\<id>`. It is the same in every language.
    pub id: String,
    /// What the Start menu shows, in the language of Windows.
    pub name: String,
    /// The program behind it, an address such as `steam://rungameid/730`, or nothing.
    pub target: String,
    pub arguments: String,
    /// The package it comes from: every app of the Store, and desktop apps that come as a package, such as Notepad.
    pub package: String,
    /// More names for it. The file of its shortcut has an English name on every Windows.
    pub also: Vec<String>,
    /// Whether its shortcut says "Run as administrator".
    pub as_admin: bool,
}

/// A window that the user can see in Alt + Tab. To anybody but Windows, its handle is only a number.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Window {
    pub handle: isize,
    pub title: String,
    /// The id of its app, if the window or its process has one.
    pub id: String,
    pub program: String,
    pub process: u32,
    pub minimised: bool,
}

/// What came of asking a window to close.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Closed {
    Gone,
    /// It is out of sight, and its app runs on, as some do beside the clock.
    Hidden,
    /// The app asks something first, mostly whether to save.
    Asks,
    /// Nothing happened within two seconds.
    Still,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Size {
    Minimised,
    Maximised,
    Normal,
}

/// The number of a disk, and the number of a file on it. Both stay with a file when it is renamed or moved there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Identity {
    pub volume: u64,
    pub file: u128,
}

/// A file or a folder in the allowed folders, after a look at where it really is.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Item {
    /// The real path, with a drive letter or a share.
    pub path: String,
    pub folder: bool,
    /// Of a file. A folder has none.
    pub size: u64,
    pub changed: FileTime,
    pub created: FileTime,
    /// Some disks have no such numbers.
    pub identity: Option<Identity>,
    /// It is only in the cloud, and would have to be fetched first.
    pub cloud: bool,
}

/// What opening something would do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Opening {
    Shows,
    /// It runs, installs or mounts something, or changes settings: the user holds the button, every time.
    Runs,
    /// A shortcut to a file or a folder. That one is what counts, and it is looked at from the start.
    Instead(String),
    /// A shortcut to a web page.
    Web(String),
}

/// One thing to move or rename. The name is free in the folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: String,
    pub folder: String,
    pub name: String,
}

/// Something that was moved, renamed or sent to the Recycle Bin: what undo needs later.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Moved {
    pub from: String,
    /// Where it is now, also in the Recycle Bin, and as it was left there.
    pub now: Item,
}

/// Why something cannot go into the Recycle Bin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoBin {
    /// A share, a USB stick or a memory card
    Drive,
    /// The user or the company has switched the bin off.
    Off,
    TooLarge,
    TooLong,
    /// It is only in the cloud, so there is nothing here to put into the bin.
    Cloud,
    /// A folder with so much in it that there was no time to see all of it. Something in there may be too large, or only in the cloud.
    TooMuch,
}

/// How something was found that has to go back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Back {
    Done,
    /// It is back, and somebody had worked on it meanwhile. Nothing of that is lost.
    Changed,
    /// The old name is taken by now, so it has a number behind its name. This is where it lies.
    Renamed(String),
    /// Another file has its place now, so nothing was touched.
    Another,
    Gone,
    Failed,
}

/// The program that Windows would use for something.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Program {
    /// To be spoken: "Outlook".
    pub name: String,
    pub path: String,
    /// The id of its app, if it has one.
    pub id: String,
}

/// A picture of the screen. As long as it lives, everybody can see that the assistant looks (17.7).
pub trait Look: Send {
    /// Packed as JPEG, with its longest side as the server wants it.
    fn jpeg(&mut self) -> Vec<u8>;
    /// What a model has to know about it: "screen 1 of 2", and where the pointer is.
    fn about(&self) -> String;
}

/// Something that takes minutes has a thread of its own, so several of them can ask at the same time.
pub trait Pc: Send + Sync + 'static {
    // Time

    fn now(&self) -> FileTime;
    /// How far the clock of the user is ahead of UTC at that time, in seconds.
    fn offset(&self, at: FileTime) -> i64;

    // Apps (actions 1 to 4)

    fn apps(&self) -> Vec<App>;
    /// The one used last comes first. The windows of this app are not among them.
    fn windows(&self) -> Vec<Window>;
    /// The window that the user works in, or did before they turned to the assistant.
    fn in_use(&self) -> Option<Window>;
    /// Starts an app, alone or with one file or address, which have been checked before. When its window is there, it comes to the
    /// front, which may be later than this returns.
    fn start(&self, app: &App, target: Option<&str>) -> Or<()>;
    fn to_front(&self, window: &Window) -> Or<()>;
    /// The next window or the one before in the order of Alt + Tab. Nothing if there is no other.
    fn step(&self, back: bool) -> Or<Option<Window>>;
    /// Asks a window to close, and waits up to two seconds for that. Parts of Windows and this app itself refuse.
    fn close(&self, window: &Window) -> Or<Closed>;
    fn resize(&self, window: &Window, to: Size) -> Or<()>;
    /// Shows the desktop, or brings the windows back. If it is so already, nothing happens.
    fn show_desktop(&self, on: bool) -> Or<()>;

    // Sound, screen and power (5 to 12)

    fn volume(&self, wish: &SystemVolumeParameters) -> ActionResult;
    fn media(&self, wish: &SystemMediaParameters) -> ActionResult;
    fn brightness(&self, wish: &SystemBrightnessParameters) -> ActionResult;
    fn bluetooth(&self, wish: &SystemBluetoothParameters) -> ActionResult;
    fn lock(&self) -> ActionResult;
    /// Whether this PC can sleep at all. Asked before the countdown.
    fn can_sleep(&self) -> Or<()>;
    /// Returns when the PC is awake again, or at once if it did not sleep.
    fn sleep(&self) -> ActionResult;
    /// Never forces an app to close. Waits until Windows has begun, or an app or the user has stopped it.
    fn shut_down(&self, restart: bool) -> ActionResult;
    /// Takes a picture and saves it under a new name in `folder`. A flash confirms it. Returns the path.
    fn screenshot(&self, area: Area, folder: &str, name: &str) -> Or<String>;

    // Files (13 to 18), and what the other actions save

    /// Where one of the folders of Windows is now. The user and OneDrive can move them.
    fn known(&self, which: Known) -> Option<String>;
    /// Whether the user may add this folder to the allowed ones, and the path to keep.
    fn may_allow(&self, path: &str) -> Result<String, Refused>;
    fn item(&self, allowed: &Folders, path: &str) -> Result<Item, Refused>;
    /// Everything that lies directly in a folder now, as the list of files would hold it: without what is hidden or only for programs.
    fn inside(&self, allowed: &Folders, folder: &str) -> Result<Vec<Entry>, Refused>;
    /// Whether it could be moved, renamed or deleted: the rights are there, no program uses it, and it is no folder that Windows
    /// or the user needs as it is.
    fn could_move(&self, allowed: &Folders, path: &str) -> Result<Item, Refused>;
    /// Whether a name is taken in a folder.
    fn taken(&self, folder: &str, name: &str) -> bool;
    /// What opening it would do. It has been looked at with `item` before.
    fn opening(&self, item: &Item) -> Opening;
    /// Opens it with the program that the user has chosen for such files, or shows it in its folder.
    fn open(&self, allowed: &Folders, path: &str, show: bool) -> Or<()>;
    /// Makes a folder. False if it was there already.
    fn new_folder(&self, allowed: &Folders, parent: &str, name: &str) -> Result<(Item, bool), Refused>;
    /// Moves everything, or puts back what was moved if one of them fails. Never overwrites anything.
    fn move_all(&self, allowed: &Folders, moves: &[Move]) -> Or<Vec<Moved>>;
    /// Why it could not go into the Recycle Bin. For a folder, everything in it counts, as far as one can see within this time. Only after a
    /// long look, not to have seen all of it is a reason too.
    fn no_bin(&self, item: &Item, within: Duration) -> Option<NoBin>;
    /// Into the Recycle Bin, and never past it.
    fn recycle(&self, allowed: &Folders, path: &str) -> Or<Moved>;
    /// Puts something back that was moved or recycled. Never overwrites anything.
    fn put_back(&self, allowed: &Folders, moved: &Moved) -> Back;
    /// Opens the Recycle Bin.
    fn show_bin(&self) -> Or<()>;
    /// The content of a file up to `most` bytes. More is `not_supported`.
    fn read(&self, allowed: &Folders, path: &str, most: u64) -> Or<Vec<u8>>;
    /// The text of a document, read in a place where a broken or hostile file can do no harm.
    fn text_of(&self, name: &str, content: Vec<u8>, limits: super::documents::Limits) -> Or<super::documents::Text>;
    /// Saves something new. A name that is taken gets a number behind it. Returns the path.
    fn save(&self, allowed: &Folders, folder: &str, name: &str, content: &[u8]) -> Or<String>;
    /// Adds to the end of a text file.
    fn append(&self, allowed: &Folders, path: &str, text: &str) -> Or<()>;

    // The web and email (22 to 24)

    /// Opens a web address, which was checked before, or one that belongs to an app, such as `spotify:search:x`.
    fn open_address(&self, address: &str) -> Or<()>;
    /// The program that Windows uses for addresses of this kind, such as `mailto`.
    fn program_for(&self, kind: &str) -> Option<Program>;
    /// Opens an email that is ready, with the program for mail. It is kept in a folder of this app for a day.
    fn open_draft(&self, content: &[u8]) -> Or<()>;
    /// Whether something begins to play within this time.
    fn plays_soon(&self, within: Duration) -> bool;

    // The screen and typing (27 to 29)

    /// Takes a picture for the assistant to look at. The screen shows it at the same moment.
    fn look(&self, window: bool) -> Or<Box<dyn Look>>;
    /// The copied text, and whether there was more than the 20,000 letters that are read of it.
    fn copied(&self) -> Or<(String, bool)>;
    fn copy(&self, text: &str) -> Or<()>;
    /// Types into the window that the user works in. Ends in the middle as soon as `stop` is set.
    fn type_text(&self, text: &str, enter: bool, stop: &AtomicBool) -> ActionResult;

    // PC health (33 and 34)

    fn status(&self) -> ActionResult;
    /// Looks for three seconds.
    fn slow(&self) -> ActionResult;
}
