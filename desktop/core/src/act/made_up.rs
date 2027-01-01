//! A made-up PC for the tests: a disk, a few apps and windows, and a list of everything that was done. It keeps to the same rules for
//! allowed folders as the real one.

use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::AtomicBool,
        mpsc::{Receiver, channel},
    },
    time::Duration,
};

use beckon_protocol::{
    actions::{
        BeckonControlParameters, SystemBluetoothParameters, SystemBrightnessParameters, SystemMediaParameters,
        SystemScreenshotParametersArea as Area, SystemVolumeParameters,
    },
    protocol::{ActionRequestMessage, ActionResult, AppToServer, ResultCode, Source},
};
use serde_json::{Value, json};

use super::{
    documents::{Limits, Text},
    hands::{Card, Content, Given, Hands, Order, Orders, Outside, Shown},
    index::{Entry, Index},
    kinds::{self, Opens},
    paths::{holds, join, same, split},
    pc::{App, Back, Closed, Identity, Item, Look, Move, Moved, NoBin, Opening, Pc, Program, Size, Window},
    results::{Or, With, done, not},
    scope::{Folders, Known, Place, Refused, Scope},
    when::{FileTime, from_unix},
};
use crate::settings::Settings;

/// Monday, 28 December 2026, 15:30 in India.
pub const NOW: i64 = 1_798_452_000;
const INDIA: i64 = 19_800;
pub const HOME: &str = r"C:\Users\asha";
const BIN: &str = r"C:\$Recycle.Bin\S-1\";

#[derive(Clone, Debug, Default)]
pub struct Thing {
    pub folder: bool,
    pub size: u64,
    pub changed: FileTime,
    pub created: FileTime,
    pub number: u128,
    pub hidden: bool,
    /// It only stands for this.
    pub link: Option<String>,
    pub text: String,
    /// A program has it open.
    pub in_use: bool,
}

#[derive(Default)]
pub struct World {
    pub clock: Duration,
    pub disk: BTreeMap<String, Thing>,
    pub apps: Vec<App>,
    pub windows: Vec<Window>,
    /// What each window does when it is asked to close.
    pub closing: BTreeMap<isize, Closed>,
    /// Closing the first window takes the second one along.
    pub goes_along: Option<(isize, isize)>,
    /// A window of a program with administrator rights.
    pub out_of_reach: Option<isize>,
    pub mail: Option<Program>,
    pub copied: String,
    /// Everything that was done, in short words.
    pub done: Vec<String>,
    /// The ids of the apps that were started. Two can have the same name.
    pub started: Vec<String>,
    pub sent: Vec<AppToServer>,
    pub card: Option<Card>,
    pub found: Vec<Shown>,
    pub told: Vec<String>,
    pub front: Option<String>,
    /// The requests that are being worked on now, and how many there were in all.
    pub at_work: Vec<String>,
    pub worked: usize,
    pub uploads: Vec<(String, Content, Vec<u8>)>,
    /// The glow is on.
    pub glows: bool,
    /// What `move_all` fails with.
    pub breaks: Option<ActionResult>,
    /// What happens while the PC looks what makes it slow, which takes a while.
    pub meanwhile: Option<Box<dyn FnOnce() + Send>>,
    /// Whatever begins like this lies on a disk that does not answer.
    pub silent: Option<String>,
    /// There is so much in this folder that a short look sees nothing of what cannot go into the bin.
    pub deep: Option<String>,
    /// Moving, deleting and putting back wait until the test says something or lets go of the other end.
    pub far: Option<Receiver<()>>,
    numbers: u128,
}

#[derive(Clone)]
pub struct MadeUp(pub Arc<Mutex<World>>);

struct AtWork(MadeUp);

impl Drop for AtWork {
    fn drop(&mut self) {
        let mut world = self.0.world();
        world.at_work.pop();
        world.worked += 1;
    }
}

pub struct Desk {
    pub pc: MadeUp,
    pub hands: Hands<MadeUp, MadeUp>,
    pub orders: Orders,
    given: Receiver<Given>,
    pub index: Arc<Index>,
    pub settings: Settings,
    requests: u32,
}

impl World {
    /// `at` is how many days ago it was made.
    pub fn put(&mut self, path: &str, folder: bool, size: u64, days: i64) {
        self.numbers += 1;
        let at = from_unix(NOW - days * 86_400);
        self.disk.insert(
            path.to_owned(),
            Thing { folder, size, changed: at, created: at, number: self.numbers, ..Thing::default() },
        );
    }

    fn at(&self, path: &str) -> Option<(&String, &Thing)> {
        self.disk.iter().find(|(known, _)| same(known, path))
    }

    /// Where a path really leads.
    fn real(&self, path: &str) -> String {
        for (link, thing) in &self.disk {
            if let Some(target) = thing.link.as_ref().filter(|_| holds(link, path)) {
                return self.real(&format!("{target}{}", &path[link.len()..]));
            }
        }
        path.to_owned()
    }

    fn move_to(&mut self, from: &str, to: &str) {
        let inside: Vec<String> = self.disk.keys().filter(|path| holds(from, path)).cloned().collect();
        for path in inside {
            if let Some(thing) = self.disk.remove(&path) {
                self.disk.insert(format!("{to}{}", &path[from.len()..]), thing);
            }
        }
    }
}

impl MadeUp {
    pub fn world(&self) -> MutexGuard<'_, World> {
        self.0.lock().unwrap()
    }

    fn note(&self, what: impl Into<String>) {
        self.world().done.push(what.into());
    }

    /// It is a long way to another disk.
    fn go_there(&self) {
        let far = self.world().far.take();
        if let Some(far) = far {
            let _ = far.recv();
        }
    }

    fn scope(&self, allowed: &Folders) -> Scope {
        let place = |path: &str| Place { path: path.to_owned(), real: path.to_owned() };
        let known = Known::ALL.into_iter().filter(|which| !allowed.removed.contains(which));
        Scope {
            allowed: known
                .map(|which| place(&format!(r"{HOME}\{}", which.name())))
                .chain(allowed.added.iter().map(|path| place(path)))
                .collect(),
            never: [r"C:\Windows", r"C:\Program Files", r"C:\Users\asha\AppData"].map(place).to_vec(),
            kept: Known::ALL.map(|which| place(&format!(r"{HOME}\{}", which.name()))).to_vec(),
            profiles: Some(place(r"C:\Users")),
            own: vec![place(HOME)],
        }
    }

    fn look_at(&self, allowed: &Folders, path: &str) -> Result<Item, Refused> {
        let scope = self.scope(allowed);
        let path = scope.starts_inside(path)?;
        let world = self.world();
        if world.silent.as_ref().is_some_and(|silent| holds(silent, &path)) {
            return Err(Refused::Silent);
        }
        let real = world.real(&path);
        let (known, thing) = world.at(&real).ok_or(Refused::Gone)?;
        scope.depth(known)?;
        let mut above = Some(known.as_str());
        while let Some(path) = above.filter(|path| path.len() > HOME.len()) {
            if world.disk.get(path).is_some_and(|thing| thing.hidden) {
                return Err(Refused::Hidden);
            }
            above = split(path).map(|(folder, _)| folder);
        }
        Ok(item(known, thing))
    }
}

/// What is not hidden in a folder, as Windows lists it.
fn entries_in(world: &World, folder: &str) -> Vec<Entry> {
    let inside = world
        .disk
        .iter()
        .filter(|(path, thing)| !thing.hidden && split(path).is_some_and(|(above, _)| above == folder));
    inside
        .map(|(path, thing)| Entry {
            name: split(path).unwrap().1.to_owned(),
            folder: thing.folder,
            cloud: false,
            size: thing.size,
            changed: thing.changed,
            created: thing.created,
        })
        .collect()
}

fn item(path: &str, thing: &Thing) -> Item {
    Item {
        path: path.to_owned(),
        folder: thing.folder,
        size: thing.size,
        changed: thing.changed,
        created: thing.created,
        identity: Some(Identity { volume: 1, file: thing.number }),
        cloud: false,
    }
}

struct Glow(MadeUp);

impl Look for Glow {
    fn jpeg(&mut self) -> Vec<u8> {
        b"picture".to_vec()
    }
    fn about(&self) -> String {
        "Screen 1 of 1.".to_owned()
    }
}

impl Drop for Glow {
    fn drop(&mut self) {
        self.0.world().glows = false;
    }
}

impl Pc for MadeUp {
    fn now(&self) -> FileTime {
        from_unix(NOW)
    }
    fn offset(&self, _: FileTime) -> i64 {
        INDIA
    }
    fn apps(&self) -> Vec<App> {
        self.world().apps.clone()
    }
    fn windows(&self) -> Vec<Window> {
        self.world().windows.clone()
    }
    fn in_use(&self) -> Option<Window> {
        self.world().windows.first().cloned()
    }
    fn start(&self, app: &App, target: Option<&str>) -> Or<()> {
        self.world().started.push(app.id.clone());
        self.note(format!("start {}{}", app.name, target.map(|target| format!(" with {target}")).unwrap_or_default()));
        if app.as_admin {
            Err(not(ResultCode::NeedsAdmin, format!("{} wants administrator rights.", app.name)))
        } else {
            Ok(())
        }
    }
    fn to_front(&self, window: &Window) -> Or<()> {
        self.note(format!("front {}", window.handle));
        Ok(())
    }
    fn step(&self, back: bool) -> Or<Option<Window>> {
        self.note(format!("step {back}"));
        Ok(self.world().windows.get(1).cloned())
    }
    fn close(&self, window: &Window) -> Or<Closed> {
        self.note(format!("close {}", window.handle));
        let mut world = self.world();
        if world.windows.iter().all(|other| other.handle != window.handle) {
            return Err(not(ResultCode::NotFound, "That window is not open any more."));
        }
        if world.out_of_reach == Some(window.handle) {
            let why = "That window belongs to a program with administrator rights.";
            return Err(not(ResultCode::NeedsAdmin, why));
        }
        let became = world.closing.get(&window.handle).cloned().unwrap_or(Closed::Gone);
        if matches!(became, Closed::Gone | Closed::Hidden) {
            let along = world.goes_along.filter(|(first, _)| *first == window.handle).map(|(_, other)| other);
            world.windows.retain(|other| other.handle != window.handle && Some(other.handle) != along);
        }
        Ok(became)
    }
    fn resize(&self, window: &Window, to: Size) -> Or<()> {
        self.note(format!("{to:?} {}", window.handle));
        Ok(())
    }
    fn show_desktop(&self, on: bool) -> Or<()> {
        self.note(format!("desktop {on}"));
        Ok(())
    }
    fn volume(&self, wish: &SystemVolumeParameters) -> ActionResult {
        self.note(format!("volume {:?} {:?} {:?}", wish.level, wish.change, wish.mute));
        done("The volume is now 30 percent.").with("level", 30)
    }
    fn media(&self, _: &SystemMediaParameters) -> ActionResult {
        done("It is paused.")
    }
    fn brightness(&self, _: &SystemBrightnessParameters) -> ActionResult {
        done("The brightness is now 50 percent.")
    }
    fn bluetooth(&self, _: &SystemBluetoothParameters) -> ActionResult {
        done("Bluetooth is off.")
    }
    fn lock(&self) -> ActionResult {
        self.note("lock");
        done("The PC is locked.")
    }
    fn can_sleep(&self) -> Or<()> {
        Ok(())
    }
    fn sleep(&self) -> ActionResult {
        self.note("sleep");
        done("The PC has slept.")
    }
    fn shut_down(&self, restart: bool) -> ActionResult {
        self.note(if restart { "restart" } else { "shut down" });
        not(ResultCode::Cancelled, "The PC did not shut down, because Word asked whether to save.")
    }
    fn screenshot(&self, _: Area, folder: &str, name: &str) -> Or<String> {
        let path = join(folder, name);
        self.world().put(&path, false, 1, 0);
        Ok(path)
    }
    fn known(&self, which: Known) -> Option<String> {
        Some(format!(r"{HOME}\{}", which.name()))
    }
    fn may_allow(&self, path: &str) -> Result<String, Refused> {
        if self.scope(&Folders::default()).may_add(path, r"C:\") { Ok(path.to_owned()) } else { Err(Refused::Outside) }
    }
    fn item(&self, allowed: &Folders, path: &str) -> Result<Item, Refused> {
        self.look_at(allowed, path)
    }
    fn inside(&self, allowed: &Folders, folder: &str) -> Result<Vec<Entry>, Refused> {
        let folder = self.look_at(allowed, folder)?.path;
        Ok(entries_in(&self.world(), &folder))
    }
    fn could_move(&self, allowed: &Folders, path: &str) -> Result<Item, Refused> {
        let item = self.look_at(allowed, path)?;
        if !self.scope(allowed).may_move(&item.path) {
            return Err(Refused::Kept);
        }
        if self.world().disk[&item.path].in_use { Err(Refused::InUse(vec!["Excel".to_owned()])) } else { Ok(item) }
    }
    fn taken(&self, folder: &str, name: &str) -> bool {
        self.world().at(&join(folder, name)).is_some()
    }
    fn opening(&self, item: &Item) -> Opening {
        let text = self.world().disk[&item.path].text.clone();
        match kinds::opens(&item.path) {
            Opens::Points if text.starts_with("http") => Opening::Web(text),
            Opens::Points => Opening::Instead(text),
            Opens::Runs if !item.folder => Opening::Runs,
            _ => Opening::Shows,
        }
    }
    fn open(&self, allowed: &Folders, path: &str, show: bool) -> Or<()> {
        self.look_at(allowed, path).map_err(|refused| refused.result(path))?;
        self.note(format!("{} {}", if show { "show" } else { "open" }, path.trim_start_matches(HOME)));
        Ok(())
    }
    fn new_folder(&self, allowed: &Folders, parent: &str, name: &str) -> Result<(Item, bool), Refused> {
        let parent = self.look_at(allowed, parent)?;
        let path = join(&parent.path, name);
        let new = self.world().at(&path).is_none();
        if new {
            self.world().put(&path, true, 0, 0);
        }
        self.look_at(allowed, &path).map(|item| (item, new))
    }
    fn move_all(&self, allowed: &Folders, moves: &[Move]) -> Or<Vec<Moved>> {
        self.go_there();
        if let Some(result) = self.world().breaks.clone() {
            return Err(result);
        }
        let mut all = Vec::new();
        for one in moves {
            self.look_at(allowed, &one.from).map_err(|refused| refused.result(&one.from))?;
            let to = join(&one.folder, &one.name);
            assert!(self.world().at(&to).is_none() || same(&to, &one.from), "nothing is overwritten: {to}");
            self.world().move_to(&one.from, &to);
            all.push(Moved { from: one.from.clone(), now: item(&to, &self.world().disk[&to]) });
        }
        Ok(all)
    }
    fn no_bin(&self, item: &Item, within: Duration) -> Option<NoBin> {
        let is_seen = within > Duration::from_secs(10) || self.world().deep.as_ref() != Some(&item.path);
        let is_large = |thing: &Thing| thing.size > 1_000_000_000;
        let holds_one = self.world().disk.iter().any(|(path, thing)| holds(&item.path, path) && is_large(thing));
        (is_seen && holds_one).then_some(NoBin::TooLarge)
    }
    fn recycle(&self, allowed: &Folders, path: &str) -> Or<Moved> {
        self.go_there();
        let from = self.could_move(allowed, path).map_err(|refused| refused.result(split(path).unwrap().1))?;
        let to = format!("{BIN}$R{}", from.identity.unwrap().file);
        self.world().move_to(&from.path, &to);
        Ok(Moved { from: from.path, now: item(&to, &self.world().disk[&to]) })
    }
    fn put_back(&self, _: &Folders, moved: &Moved) -> Back {
        self.go_there();
        let mut world = self.world();
        let Some(thing) = world.disk.get(&moved.now.path).cloned() else { return Back::Gone };
        if thing.in_use {
            return Back::Failed;
        }
        if Some(thing.number) != moved.now.identity.map(|identity| identity.file) {
            return Back::Another;
        }
        if world.at(&moved.from).is_some() {
            let (folder, name) = split(&moved.from).unwrap();
            let free = super::paths::free_name(name, thing.folder, |name| world.at(&join(folder, name)).is_some());
            let path = join(folder, &free.unwrap());
            world.move_to(&moved.now.path, &path);
            return Back::Renamed(path);
        }
        world.move_to(&moved.now.path, &moved.from);
        if thing.changed == moved.now.changed { Back::Done } else { Back::Changed }
    }
    fn show_bin(&self) -> Or<()> {
        self.note("show the bin");
        Ok(())
    }
    fn read(&self, allowed: &Folders, path: &str, most: u64) -> Or<Vec<u8>> {
        let item = self.look_at(allowed, path).map_err(|refused| refused.result(path))?;
        if item.size > most {
            return Err(not(ResultCode::NotSupported, "This file is too large to be read."));
        }
        Ok(self.world().disk[&item.path].text.clone().into_bytes())
    }
    fn text_of(&self, _: &str, content: Vec<u8>, _: Limits) -> Or<Text> {
        Ok(Text { text: String::from_utf8(content).unwrap(), parts: 1, ..Text::default() })
    }
    fn save(&self, allowed: &Folders, folder: &str, name: &str, content: &[u8]) -> Or<String> {
        self.look_at(allowed, folder).map_err(|refused| refused.result(folder))?;
        let free = super::paths::free_name(name, false, |name| self.taken(folder, name)).unwrap();
        let path = join(folder, &free);
        let mut world = self.world();
        world.put(&path, false, content.len() as u64, 0);
        world.disk.get_mut(&path).unwrap().text = String::from_utf8_lossy(content).into_owned();
        Ok(path)
    }
    fn append(&self, _: &Folders, path: &str, text: &str) -> Or<()> {
        self.world().disk.get_mut(path).unwrap().text += text;
        Ok(())
    }
    fn open_address(&self, address: &str) -> Or<()> {
        self.note(format!("browse {address}"));
        Ok(())
    }
    fn program_for(&self, kind: &str) -> Option<Program> {
        match kind {
            "mailto" => self.world().mail.clone(),
            "https" => Some(Program {
                name: "Google Chrome".to_owned(),
                path: r"C:\chrome.exe".to_owned(),
                id: "Chrome".to_owned(),
            }),
            _ => None,
        }
    }
    fn open_draft(&self, content: &[u8]) -> Or<()> {
        self.note(format!("draft of {} bytes", content.len()));
        Ok(())
    }
    fn plays_soon(&self, _: Duration) -> bool {
        true
    }
    fn look(&self, window: bool) -> Or<Box<dyn Look>> {
        self.note(format!("look {window}"));
        self.world().glows = true;
        Ok(Box::new(Glow(self.clone())))
    }
    fn copied(&self) -> Or<(String, bool)> {
        let copied = self.world().copied.clone();
        let more = copied.chars().count() > 20_000;
        Ok((copied.chars().take(20_000).collect(), more))
    }
    fn copy(&self, text: &str) -> Or<()> {
        text.clone_into(&mut self.world().copied);
        Ok(())
    }
    fn type_text(&self, text: &str, enter: bool, _: &AtomicBool) -> ActionResult {
        self.note(format!("type {text}{}", if enter { " and Enter" } else { "" }));
        done("Typed it.")
    }
    fn status(&self) -> ActionResult {
        done("The PC is fine.")
    }
    fn slow(&self) -> ActionResult {
        let meanwhile = self.world().meanwhile.take();
        if let Some(meanwhile) = meanwhile {
            meanwhile();
        }
        self.note("slow");
        done("Chrome uses the most.")
    }
}

impl Outside for MadeUp {
    fn clock(&self) -> Duration {
        self.world().clock
    }
    fn send(&self, message: AppToServer) {
        self.world().sent.push(message);
    }
    fn upload(&self, request: &str, kind: Content, content: Vec<u8>, _: &str) -> bool {
        assert!(kind == Content::Text || self.world().glows, "nobody looks without a glow");
        self.world().uploads.push((request.to_owned(), kind, content));
        true
    }
    fn show(&self, card: Option<Card>) {
        self.world().card = card;
    }
    fn found(&self, items: Vec<Shown>) {
        self.world().found = items;
    }
    fn working(&self, request: Option<&str>) -> Box<dyn Send> {
        self.world().at_work.push(request.unwrap_or("a click").to_owned());
        Box::new(AtWork(self.clone()))
    }
    fn front(&self, app: Option<String>) {
        self.world().front = app;
    }
    fn tell(&self, text: &str) {
        self.world().told.push(text.to_owned());
    }
    fn control(&self, wish: &BeckonControlParameters) -> ActionResult {
        self.note(format!("control {:?}", wish.op));
        done("Done.")
    }
}

impl Desk {
    /// A PC with the usual folders, some files, three apps and two windows.
    pub fn new() -> Self {
        let mut world = World::default();
        world.put(HOME, true, 0, 900);
        for which in Known::ALL {
            world.put(&format!(r"{HOME}\{}", which.name()), true, 0, 900);
        }
        for (path, size, days) in [
            (r"Downloads\Invoice 0412.pdf", 52_000, 1),
            (r"Downloads\Invoice 0418.pdf", 61_000, 2),
            (r"Downloads\setup-printer.exe", 9_000_000, 1),
            (r"Downloads\holiday.mp4", 2_000_000_000, 5),
            (r"Documents\Budget 2026.xlsx", 12_000, 3),
            (r"Documents\Notes.txt", 40, 0),
            (r"Desktop\Chrome.lnk", 2, 100),
        ] {
            world.put(&format!(r"{HOME}\{path}"), false, size, days);
        }
        world.put(&format!(r"{HOME}\Documents\Invoices"), true, 0, 30);
        world.put(r"C:\Windows", true, 0, 900);
        world.put(r"C:\Windows\win.ini", false, 1, 900);
        world.put(r"C:\Program Files", true, 0, 900);
        world.put(r"C:\Program Files\chrome.exe", false, 1, 900);
        world.disk.get_mut(&format!(r"{HOME}\Desktop\Chrome.lnk")).unwrap().text =
            r"C:\Program Files\chrome.exe".to_owned();
        let app = |name: &str, program: &str| App {
            id: name.to_owned(),
            name: name.to_owned(),
            target: program.to_owned(),
            ..App::default()
        };
        world.apps = vec![
            app("Google Chrome", r"C:\chrome.exe"),
            app("Word", r"C:\winword.exe"),
            app("Excel", r"C:\excel.exe"),
            app("Notepad", r"C:\notepad.exe"),
        ];
        let window = |handle, title: &str, program: &str| Window {
            handle,
            title: title.to_owned(),
            program: program.to_owned(),
            ..Window::default()
        };
        world.windows = vec![
            window(1, "Letter - Word", r"C:\winword.exe"),
            window(2, "YouTube - Google Chrome", r"C:\chrome.exe"),
            window(3, "Mail - Google Chrome", r"C:\chrome.exe"),
        ];

        let pc = MadeUp(Arc::new(Mutex::new(world)));
        let index = Arc::new(Index::in_memory());
        let settings = Settings::in_memory();
        let (hands, orders, given) = Hands::new(pc.clone(), pc.clone(), Arc::clone(&index), settings.clone());
        let desk = Self { pc, hands, orders, given, index, settings, requests: 0 };
        desk.list();
        desk
    }

    /// The app ends and starts again. What it has in its database stays.
    pub fn start_again(&mut self) {
        let (pc, index) = (self.pc.clone(), Arc::clone(&self.index));
        (self.hands, self.orders, self.given) = Hands::new(pc.clone(), pc, index, self.settings.clone());
    }

    /// The list of files learns what is on the disk.
    pub fn list(&self) {
        let world = self.pc.world();
        let roots = Known::ALL.map(|which| format!(r"{HOME}\{}", which.name()));
        // Only what lies in the allowed folders, as on a real PC: these themselves are in no folder that is looked through.
        let is_in = |path: &str| roots.iter().any(|root| holds(root, path));
        for (path, _) in world.disk.iter().filter(|(path, thing)| thing.folder && is_in(path)) {
            let entries = entries_in(&world, path);
            self.index.folder(path, &entries).unwrap();
        }
        for which in Known::ALL {
            let root = format!(r"{HOME}\{}", which.name());
            let seen = world
                .disk
                .iter()
                .filter(|(path, thing)| thing.folder && holds(&root, path))
                .map(|(path, _)| self.index.folder_number(path));
            self.index.finish(&root, &seen.collect()).unwrap();
        }
    }

    /// Everything that was given, one after the other, as the thread of the hands does it.
    pub fn work_off(&mut self) {
        while let Ok(given) = self.given.try_recv() {
            self.hands.turn(Some(given));
        }
        self.hands.turn(None);
    }

    /// Gives a request that waits for its turn, and returns its id.
    pub fn give(&mut self, action: &str, parameters: Value) -> String {
        let request = self.request(action, parameters);
        let id = request.id.clone();
        self.orders.give(Order::Request(Box::new(request)));
        id
    }

    pub fn request(&mut self, action: &str, parameters: Value) -> ActionRequestMessage {
        self.requests += 1;
        serde_json::from_value(json!({
            "id": format!("r-{}", self.requests), "v": 1, "ts": "2026-12-28T10:00:00.000Z", "action": action, "parameters": parameters, "source": "voice", "untrusted_content": false,
            "conversation_id": "0b6b7e2e-6c1e-4b0e-9a65-0f4f6f1f2a10",
        }))
        .unwrap()
    }

    /// Sends a request as the server does, and returns its id.
    pub fn ask(&mut self, action: &str, parameters: Value) -> String {
        self.ask_with(action, parameters, |_| {})
    }

    pub fn ask_with(
        &mut self,
        action: &str,
        parameters: Value,
        change: impl FnOnce(&mut ActionRequestMessage),
    ) -> String {
        let mut request = self.request(action, parameters);
        let id = request.id.clone();
        change(&mut request);
        self.hands.follow(Order::Request(Box::new(request)));
        id
    }

    /// A click on Undo in the page, and what the page says then.
    pub fn undo(&mut self, id: &str) -> ActionResult {
        let (tell, hear) = channel();
        self.hands.follow(Order::Undo { id: id.to_owned(), tell });
        hear.try_recv().expect("it is over by now")
    }

    /// The result of an everyday action.
    pub fn does(&mut self, action: &str, parameters: Value) -> ActionResult {
        let id = self.ask(action, parameters);
        self.result(&id).unwrap_or_else(|| panic!("{action} has no result yet"))
    }

    pub fn result(&self, id: &str) -> Option<ActionResult> {
        let world = self.pc.world();
        let mut results = world.sent.iter().filter_map(|message| match message {
            AppToServer::ActionResult(message) if message.request_id == id => Some(message.result.clone()),
            _ => None,
        });
        let first = results.next();
        assert!(results.next().is_none(), "one request has one result");
        first
    }

    pub fn pass(&mut self, seconds: u64) {
        self.pc.world().clock += Duration::from_secs(seconds);
        self.hands.look_at_the_clock();
    }

    /// The reference of a file by its name.
    pub fn find(&mut self, name: &str) -> String {
        let result = self.does("files.find", json!({ "query": name }));
        result.data["files"][0]["ref"].as_str().unwrap_or_else(|| panic!("{name}: {}", result.summary)).to_owned()
    }

    pub fn done(&self) -> Vec<String> {
        std::mem::take(&mut self.pc.world().done)
    }

    pub fn has(&self, path: &str) -> bool {
        self.pc.world().disk.contains_key(&format!(r"{HOME}\{path}"))
    }
}

/// The question on the card.
pub fn question(card: Option<&Card>) -> &super::approval::Question {
    match card {
        Some(Card::Question(question)) => question,
        other => panic!("no question: {other:?}"),
    }
}

pub fn from_routine(request: &mut ActionRequestMessage) {
    request.source = Source::Routine;
}

pub fn from_task(request: &mut ActionRequestMessage) {
    request.source = Source::Task;
}
