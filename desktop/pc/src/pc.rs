//! Puts the parts together to what `beckon_core::act` wants from a PC.

use std::{path::PathBuf, sync::atomic::AtomicBool, time::Duration};

use beckon_core::act::{
    documents::{Limits, Text},
    index::Entry,
    pc::{App, Back, Closed, Item, Look, Move, Moved, NoBin, Opening, Pc, Program, Size, Window},
    results::Or,
    scope::{Folders, Known, Refused},
    when::FileTime,
};
use beckon_protocol::{
    actions::{
        SystemBluetoothParameters, SystemBrightnessParameters, SystemMediaParameters,
        SystemScreenshotParametersArea as Area, SystemVolumeParameters,
    },
    protocol::ActionResult,
};

use crate::{apps, clipboard, files, screen, shell, system, typing, web};

/// What the actions have to know about the app that they belong to.
pub trait Home: Send + Sync + 'static {
    /// All windows of this app. They are never closed, typed into or seen in a picture.
    fn windows(&self) -> Vec<isize>;
    /// The window that the user worked in before they opened the quick bar. Nothing while the bar is closed.
    fn before(&self) -> Option<isize>;
    /// The colour of the character, for the glow: red, green and blue.
    fn accent(&self) -> [u8; 3];
    /// The user wants nothing to move (15.7).
    fn calm(&self) -> bool;
    /// Whether Windows is locked.
    fn is_locked(&self) -> bool;
    /// The longest side of a picture for the assistant, on an ordinary screen and on one that is wider than 2560 points.
    fn picture_sides(&self) -> (u32, u32);
    /// A folder of this app for emails that are opened in the program for mail.
    fn drafts(&self) -> PathBuf;
    /// Ends the conversation and lets go of the microphone and the loudspeaker. An open one keeps a laptop awake.
    fn be_silent(&self);
    /// Closes the quick bar, so that the window of the user has the keyboard again.
    fn step_aside(&self);
    /// A line in the log, with one simple word. Never a name of an app or a file.
    fn note(&self, what: &'static str, word: &'static str);
}

pub struct Windows<H> {
    home: H,
    apps: apps::Apps,
}

impl<H: Home> Windows<H> {
    /// Begins to read the list of apps, and to follow which window is used. `folder` is that of this app.
    pub fn new(home: H, folder: &std::path::Path) -> Self {
        shell::keep_com();
        Self { home, apps: apps::Apps::new(folder) }
    }
}

impl<H: Home> Pc for Windows<H> {
    fn now(&self) -> FileTime {
        system::now()
    }

    fn offset(&self, at: FileTime) -> i64 {
        system::offset(at)
    }

    fn apps(&self) -> Vec<App> {
        self.apps.all()
    }

    fn windows(&self) -> Vec<Window> {
        self.apps.windows(&self.home.windows())
    }

    fn in_use(&self) -> Option<Window> {
        apps::in_use(self.home.before(), &self.home.windows())
    }

    fn start(&self, app: &App, target: Option<&str>) -> Or<()> {
        self.apps.start(app, target)
    }

    fn to_front(&self, window: &Window) -> Or<()> {
        apps::to_front(window)
    }

    fn step(&self, back: bool) -> Or<Option<Window>> {
        self.apps.step(back, &self.home.windows())
    }

    fn close(&self, window: &Window) -> Or<Closed> {
        apps::close(window, &self.home.windows())
    }

    fn resize(&self, window: &Window, to: Size) -> Or<()> {
        apps::resize(window, to)
    }

    fn show_desktop(&self, on: bool) -> Or<()> {
        apps::show_desktop(on)
    }

    fn volume(&self, wish: &SystemVolumeParameters) -> ActionResult {
        system::volume(wish)
    }

    fn media(&self, wish: &SystemMediaParameters) -> ActionResult {
        system::media(wish)
    }

    fn brightness(&self, wish: &SystemBrightnessParameters) -> ActionResult {
        system::brightness(wish)
    }

    fn bluetooth(&self, wish: &SystemBluetoothParameters) -> ActionResult {
        system::bluetooth(wish)
    }

    fn lock(&self) -> ActionResult {
        system::lock()
    }

    fn can_sleep(&self) -> Or<()> {
        system::can_sleep()
    }

    fn sleep(&self) -> ActionResult {
        self.home.be_silent();
        system::sleep()
    }

    fn shut_down(&self, restart: bool) -> ActionResult {
        system::shut_down(restart)
    }

    fn screenshot(&self, area: Area, folder: &str, name: &str) -> Or<String> {
        screen::screenshot(&self.home, area, folder, name)
    }

    fn known(&self, which: Known) -> Option<String> {
        files::known(which)
    }

    fn may_allow(&self, path: &str) -> Result<String, Refused> {
        files::may_allow(path)
    }

    fn item(&self, allowed: &Folders, path: &str) -> Result<Item, Refused> {
        files::item(allowed, path)
    }

    fn inside(&self, allowed: &Folders, folder: &str) -> Result<Vec<Entry>, Refused> {
        files::inside(allowed, folder)
    }

    fn could_move(&self, allowed: &Folders, path: &str) -> Result<Item, Refused> {
        files::could_move(allowed, path)
    }

    fn taken(&self, folder: &str, name: &str) -> bool {
        files::taken(folder, name)
    }

    fn opening(&self, item: &Item) -> Opening {
        files::opening(item)
    }

    fn open(&self, allowed: &Folders, path: &str, show: bool) -> Or<()> {
        files::open(allowed, path, show)
    }

    fn new_folder(&self, allowed: &Folders, parent: &str, name: &str) -> Result<(Item, bool), Refused> {
        files::new_folder(allowed, parent, name)
    }

    fn move_all(&self, allowed: &Folders, moves: &[Move]) -> Or<Vec<Moved>> {
        files::move_all(allowed, moves)
    }

    fn no_bin(&self, item: &Item, within: Duration) -> Option<NoBin> {
        files::no_bin(item, within)
    }

    fn recycle(&self, allowed: &Folders, path: &str) -> Or<Moved> {
        files::recycle(allowed, path)
    }

    fn put_back(&self, allowed: &Folders, moved: &Moved) -> Back {
        files::put_back(allowed, moved)
    }

    fn show_bin(&self) -> Or<()> {
        files::show_bin()
    }

    fn read(&self, allowed: &Folders, path: &str, most: u64) -> Or<Vec<u8>> {
        files::read(allowed, path, most)
    }

    fn text_of(&self, name: &str, content: Vec<u8>, limits: Limits) -> Or<Text> {
        files::text_of(name, content, limits)
    }

    fn save(&self, allowed: &Folders, folder: &str, name: &str, content: &[u8]) -> Or<String> {
        files::save(allowed, folder, name, content)
    }

    fn append(&self, allowed: &Folders, path: &str, text: &str) -> Or<()> {
        files::append(allowed, path, text)
    }

    fn open_address(&self, address: &str) -> Or<()> {
        web::open_address(address)
    }

    fn program_for(&self, kind: &str) -> Option<Program> {
        web::program_for(kind)
    }

    fn open_draft(&self, content: &[u8]) -> Or<()> {
        web::open_draft(content, &self.home.drafts())
    }

    fn plays_soon(&self, within: Duration) -> bool {
        system::plays_soon(within)
    }

    fn look(&self, window: bool) -> Or<Box<dyn Look>> {
        screen::look(&self.home, window)
    }

    fn copied(&self) -> Or<(String, bool)> {
        clipboard::read()
    }

    fn copy(&self, text: &str) -> Or<()> {
        clipboard::write(text)
    }

    fn type_text(&self, text: &str, enter: bool, stop: &AtomicBool) -> ActionResult {
        // While the bar is open, only it knows which window the user means.
        let window = self.in_use();
        if window.is_none() {
            self.home.note("typing.no_window", apps::kind_of_front(&self.home.windows()));
        }
        self.home.step_aside();
        typing::type_text(window, text, enter, stop)
    }

    fn status(&self) -> ActionResult {
        system::status()
    }

    fn slow(&self) -> ActionResult {
        system::slow()
    }
}
