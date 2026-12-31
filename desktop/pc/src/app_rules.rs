//! What can be said about apps and windows without asking Windows: which entries of the Start menu are apps, what people call them, in
//! which order one goes through the windows, and what a program may be handed. Which window belongs to which app stands in
//! `beckon_core::act::windows`.

use std::{
    collections::{HashMap, HashSet},
    fs, iter,
    path::Path,
};

use beckon_core::act::{
    kinds::{Opens, opens, runner},
    pc::{App, Window},
    windows::{is_of, shows_what_it_gets},
};

/// Names that people say and that stand in no list of Windows, by the id of the app. For an app of a package, that is the name of the
/// package. The ids are the same in every language, while Windows shows the names of its own apps in the language of the user.
const USUAL: &[(&str, &[&str])] = &[
    ("Microsoft.VisualStudioCode", &["VS Code", "Code"]),
    ("Microsoft.Office.WINWORD.EXE.15", &["Microsoft Word", "MS Word"]),
    ("Microsoft.Office.EXCEL.EXE.15", &["Microsoft Excel", "MS Excel"]),
    ("Microsoft.Office.POWERPNT.EXE.15", &["Microsoft PowerPoint", "MS PowerPoint", "PPT"]),
    ("Microsoft.Office.OUTLOOK.EXE.15", &["Microsoft Outlook", "MS Outlook"]),
    ("Microsoft.Office.ONENOTE.EXE.15", &["Microsoft OneNote", "MS OneNote"]),
    ("Microsoft.Office.MSACCESS.EXE.15", &["Microsoft Access", "MS Access"]),
    ("Microsoft.OutlookForWindows", &["Microsoft Outlook", "MS Outlook"]),
    ("5319275A.WhatsAppDesktop", &["WhatsApp"]),
    ("Microsoft.Windows.Explorer", &["Explorer", "My Computer"]),
    (r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\cmd.exe", &["CMD"]),
    (r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\mspaint.exe", &["MS Paint"]),
    ("windows.immersivecontrolpanel", &["Settings"]),
    ("Microsoft.ScreenSketch", &["Snipping Tool"]),
    ("Microsoft.WindowsAlarms", &["Clock", "Alarm"]),
    ("Microsoft.WindowsCalculator", &["Calculator"]),
    ("Microsoft.WindowsCamera", &["Camera"]),
    ("Microsoft.WindowsNotepad", &["Notepad"]),
    ("Microsoft.WindowsSoundRecorder", &["Sound Recorder", "Voice Recorder"]),
    ("Microsoft.WindowsStore", &["Microsoft Store", "Store"]),
    ("Microsoft.WindowsTerminal", &["Terminal"]),
    ("Microsoft.Windows.Photos", &["Photos"]),
    ("Microsoft.Paint", &["Paint", "MS Paint"]),
    ("Microsoft.ZuneMusic", &["Media Player"]),
    ("Microsoft.YourPhone", &["Phone Link"]),
    ("Microsoft.MicrosoftStickyNotes", &["Sticky Notes"]),
    ("Microsoft.BingWeather", &["Weather"]),
];

/// Whether an entry of the Start menu is an app. Programs also put their manual and their website there, and what removes them: that
/// is nothing to be started by a word that was misheard.
pub fn is_app(app: &App) -> bool {
    let (target, id) = (app.target.to_lowercase(), app.id.to_lowercase());
    let is_document = [".url", ".chm", ".txt", ".pdf", ".htm", ".html", ".rtf"].iter().any(|end| target.ends_with(end));
    let is_website = |text: &str| text.starts_with("http://") || text.starts_with("https://");
    // The shortcut of a game is a file ending in .url too, but what stands in it starts the game: `steam://rungameid/730`.
    let is_game = id.contains("://") && !is_website(&id);
    let program = target.rsplit('\\').next().unwrap_or_default();
    // What removes a program is not always a program of its own. Some makers say it to their installer: "Installer.exe /uninstall".
    let removes = program.starts_with("unins")
        || program == "msiexec.exe"
        || app.name.to_lowercase().starts_with("uninstall")
        || app.arguments.to_lowercase().contains("uninstall");
    !app.name.is_empty() && (is_game || !is_document) && !is_website(&target) && !is_website(&id) && !removes
}

/// Adds what people call an app, unless some app is called so already: on Windows 10, "Snipping Tool" is another app than the one that
/// has this name on Windows 11.
pub fn add_usual_names(apps: &mut [App]) {
    let known: HashSet<String> = apps.iter().flat_map(names).map(|name| name.to_lowercase()).collect();
    let mut in_package: HashMap<String, usize> = HashMap::new();
    for app in &*apps {
        *in_package.entry(app.package.clone()).or_default() += 1;
    }
    for app in apps {
        let id = app.id.split('_').next().unwrap_or_default();
        let usual =
            USUAL.iter().filter(|(of, _)| of.eq_ignore_ascii_case(id)).flat_map(|(_, names)| names.iter().copied());
        // A package has an English name, such as "Microsoft.WindowsCalculator". With several apps in it, it is the name of none.
        let is_alone = in_package.get(&app.package) == Some(&1);
        let package = app.package.split('_').next().and_then(|name| name.rsplit('.').next()).filter(|_| is_alone);
        let new = usual.chain(package).filter(|name| !name.is_empty() && !known.contains(&name.to_lowercase()));
        let new: Vec<String> = new.map(str::to_owned).collect();
        app.also.extend(new);
    }
}

/// Adds a program that is registered under "App Paths", with the short name that one can type into "Run". Mostly it is in the list already, and
/// then this is one more name for it: "winword" for Word. Today's browsers have an argument in the Start menu that only says where the
/// click came from. So the only entry with this program counts too. Otherwise "open Chrome" would mean an app that is never open. If an app
/// has this name already, nothing is added: Notepad comes as a package today, and the list does not say where its program is.
pub fn add_registered(apps: &mut Vec<App>, short: String, path: String) {
    let is_it = |app: &App| app.target.eq_ignore_ascii_case(&path);
    let plain = apps.iter().position(|app| app.arguments.is_empty() && is_it(app));
    let only_one = || {
        let mut all = apps.iter().enumerate().filter(|(_, app)| is_it(app));
        all.next().filter(|_| all.next().is_none() && !shows_what_it_gets(&path)).map(|(at, _)| at)
    };
    let known = plain.or_else(only_one);
    let spoken = |name: &str| name.split_whitespace().collect::<String>().to_lowercase();
    let is_taken = apps.iter().flat_map(names).any(|name| spoken(name) == spoken(&short));
    match known.and_then(|at| apps.get_mut(at)) {
        Some(app) if app.also.contains(&short) => {}
        Some(app) => app.also.push(short),
        None if is_taken => {}
        None => apps.extend(Some(App { name: short, target: path, ..App::default() }).filter(is_app)),
    }
}

fn names(app: &App) -> impl Iterator<Item = &String> {
    iter::once(&app.name).chain(&app.also)
}

/// The list as it was saved. A broken file is as good as none, because the list is read anew anyway.
pub fn load(file: &Path) -> Vec<App> {
    fs::read(file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default()
}

pub fn save(file: &Path, apps: &[App]) {
    if let (Some(folder), Ok(text)) = (file.parent(), serde_json::to_vec(apps)) {
        // Without the file, the next start only takes longer.
        let _ = fs::create_dir_all(folder).and_then(|()| fs::write(file, text));
    }
}

/// Whether a window is a part of Windows itself: the desktop, the taskbar, the Start menu, and what Explorer shows besides its folders.
/// The window of a copy belongs to these too. Closing it would stop the copy.
pub fn is_part_of_windows(class: &str, program: &str) -> bool {
    const PARTS: [&str; 5] =
        ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow"];
    let of_explorer = program.to_lowercase().ends_with(r"\explorer.exe");
    PARTS.contains(&class) || of_explorer && class != "CabinetWClass"
}

/// Whether the apps with such windows draw their questions inside them, so that no other window appears: Notepad and Paint in Windows
/// 11, the Terminal, and the apps of the Store. All others are not asked about their inside, because browsers would switch on their help for
/// screen readers then.
pub fn asks_inside(class: &str) -> bool {
    const INSIDE: [&str; 5] = [
        "Notepad",
        "MSPaintApp",
        "CASCADIA_HOSTING_WINDOW_CLASS",
        "ApplicationFrameWindow",
        "WinUIDesktopWin32WindowClass",
    ];
    INSIDE.contains(&class)
}

/// The window that has come with the start of an app: one that was not there before. Some apps only show again what they have open, such as
/// a browser that gets an address. So if nothing new comes for a while, `or_old` lets the foremost of its windows count.
pub fn opened<'a>(app: &App, apps: &[App], before: &[Window], now: &'a [Window], or_old: bool) -> Option<&'a Window> {
    let is_new = |window: &&Window| !before.iter().any(|old| old.handle == window.handle);
    let its = |window: &&Window| is_of(window, app, apps);
    now.iter().filter(is_new).find(its).or_else(|| now.iter().filter(|_| or_old).find(its))
}

/// What the user does at one moment, as far as Windows tells it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Doing {
    /// When the last key, click or movement came, on the clock of Windows.
    pub input: u32,
    pub pointer: (i32, i32),
    /// The window in front, or nothing if it says nothing about the user: the quick bar goes away by itself, and the picture that a big
    /// app shows while it loads comes and goes too.
    pub front: Option<isize>,
}

/// Whether `one` is later on the clock of Windows. It counts milliseconds and begins again after 49 days.
pub fn is_later(one: u32, other: u32) -> bool {
    one.wrapping_sub(other).cast_signed() > 0
}

/// What is to become of the window of an app that has just been started.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// It is in front, or may still come by itself.
    Wait,
    Bring,
    /// The user is somewhere else by now.
    Leave,
}

/// Whether the user has begun something else while an app starts. Then its window does not come in between, because nobody wants to
/// lose the keyboard in the middle of a word.
#[derive(Debug)]
pub struct Busy {
    last: Doing,
    keys: u32,
    has_gone: bool,
}

impl Busy {
    pub fn new(now: Doing) -> Self {
        Self { last: now, keys: 0, has_gone: false }
    }

    pub fn look(&mut self, now: Doing) -> bool {
        let last = self.last;
        // A mouse that only moves says nothing: a hand often lies on it while somebody speaks. And one key alone can be the one with
        // which the wish was sent.
        self.keys += u32::from(now.input != last.input && now.pointer == last.pointer);
        self.has_gone |= last.front.zip(now.front).is_some_and(|(last, now)| last != now);
        self.last = Doing { front: now.front.or(last.front), ..now };
        self.keys > 1 || self.has_gone
    }

    /// The window is open now. `is_there`: it is in front. `came`: when it has come there since the start, if it has. `looks`: how often
    /// somebody has looked before.
    pub fn next(&mut self, now: Doing, is_there: bool, came: Option<u32>, looks: u32) -> Next {
        /// Nobody sees a window and clicks elsewhere within these milliseconds.
        const NOBODY_IS_SO_QUICK: u32 = 300;
        let is_still = now.pointer == self.last.pointer;
        let is_busy = self.look(now);
        // Some windows come and lose their place again by themselves, such as that of Edge. But if somebody has pressed something since then,
        // they have left it. A mouse that has moved can only have been on its way to something else if there was time for it.
        let was_left = came.is_some_and(|came| {
            !is_later(if is_still { came } else { came.wrapping_add(NOBODY_IS_SO_QUICK) }, now.input)
        });
        if is_there {
            Next::Wait
        } else if is_busy || was_left {
            Next::Leave
        } else if came.is_some() || looks > 1 {
            Next::Bring
        } else {
            Next::Wait
        }
    }
}

/// The order of Alt + Tab: what was used last comes first. Windows that were not used since this app runs follow as they lie on the
/// desktop. The order on the desktop alone is not enough: what always stays on top is always first there.
pub fn order(front_to_back: &[isize], used_last_first: &[isize]) -> Vec<isize> {
    let used = used_last_first.iter().filter(|window| front_to_back.contains(window));
    let rest = front_to_back.iter().filter(|window| !used_last_first.contains(window));
    used.chain(rest).copied().collect()
}

/// Going through the windows. "The previous window" is the one that was used before this one, and "the next window" is the same one, as with
/// Alt + Tab. Whoever says it twice wants the third one, although the second one is now the one used last. So the order stays as it was
/// for as long as nobody else brings a window to the front, and the other word leads back.
#[derive(Debug, Default)]
pub struct Trail {
    order: Vec<isize>,
    at: usize,
    /// With which word it has begun.
    back: bool,
}

impl Trail {
    /// The window to go to. `now` is the present order, and `goes_on` says whether the last step was a moment ago.
    pub fn step(&mut self, now: Vec<isize>, front: isize, goes_on: bool, back: bool) -> Option<isize> {
        if goes_on && self.order.get(self.at) == Some(&front) {
            self.order.retain(|window| now.contains(window));
        } else {
            (self.order, self.back) = (now, back);
        }
        let count = self.order.len();
        self.at = match self.order.iter().position(|window| *window == front) {
            // Something else is in front, such as the desktop.
            None => 0,
            Some(at) if back == self.back => (at + 1) % count,
            Some(at) => (at + count - 1) % count,
        };
        self.order.get(self.at).copied().filter(|window| *window != front)
    }
}

/// Whether an app runs whatever it is handed, as shells and script languages do. A batch file in the Start menu gets it from a shell, and
/// there the name of a file can be a command. For an app from the Store, Windows names no program. But its package has a name, such as
/// `PythonSoftwareFoundation.Python.3.13`.
pub fn runs_what_it_gets(app: &App) -> bool {
    let package = app.package.split('_').next().unwrap_or_default();
    let is_script = opens(&app.target) == Opens::Runs && !app.target.to_lowercase().ends_with(".exe");
    is_script || runner(&app.target) || package.split('.').any(runner)
}

/// What a program gets on its command line: one file or folder, or one address of a website. A whole path or address can never be taken
/// for an option, and neither can hold a quotation mark. Whether it may be opened at all has been checked before.
pub fn parameter(target: &str) -> Option<String> {
    let bytes = target.as_bytes();
    let on_a_drive = bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1..3] == *b":\\";
    let on_a_share = target.strip_prefix(r"\\").is_some_and(|share| share.starts_with(char::is_alphanumeric));
    let is_path = on_a_drive || on_a_share;
    let address = target.to_ascii_lowercase();
    let is_address = (address.starts_with("https://") || address.starts_with("http://")) && !target.contains(' ');
    let is_clean = !target.chars().any(|letter| letter == '"' || letter.is_control());
    // A backslash at the end would swallow the quotation mark behind it, unless it stands there twice.
    let end = if target.ends_with('\\') { "\\\"" } else { "\"" };
    (is_clean && (is_path || is_address)).then(|| format!("\"{target}{end}"))
}

#[cfg(test)]
mod tests {
    use beckon_core::act::names::{Meant, Query, pick};

    use super::*;

    fn app(id: &str, name: &str, target: &str) -> App {
        App { id: id.into(), name: name.into(), target: target.into(), ..App::default() }
    }

    fn package(name: &str, id: &str, shown: &str) -> App {
        App {
            package: format!("{name}_1.2.3.0_x64__8wekyb3d8bbwe"),
            ..app(&format!("{name}_8wekyb3d8bbwe!{id}"), shown, "")
        }
    }

    fn window(handle: isize, id: &str, program: &str) -> Window {
        Window { handle, id: id.into(), program: program.into(), ..Window::default() }
    }

    #[test]
    fn apps_are_found_by_what_people_call_them() {
        // As on a German Windows. "Notepad++" stands for all apps whose name only begins like the one that is meant.
        let mut apps = [
            app("Microsoft.VisualStudioCode", "Visual Studio Code", r"C:\Code\Code.exe"),
            app("Chrome", "Google Chrome", r"C:\Chrome\chrome.exe"),
            app("Microsoft.Office.WINWORD.EXE.15", "Word", r"C:\Office\WINWORD.EXE"),
            app("Microsoft.Windows.Explorer", "Explorer", ""),
            app("Notepad++", "Notepad++", r"C:\Notepad++\notepad++.exe"),
            app("QrCode", "QR Code Reader", r"C:\Qr\qr.exe"),
            package("Microsoft.WindowsNotepad", "App", "Editor"),
            package("Microsoft.WindowsCalculator", "App", "Rechner"),
            package("Microsoft.ScreenSketch", "App", "Ausschneiden"),
            package("windows.immersivecontrolpanel", "microsoft.windows.immersivecontrolpanel", "Einstellungen"),
            package("Contoso.PhotoBooth", "App", "Fotokabine"),
        ];
        add_usual_names(&mut apps);
        let means =
            |said: &str| match pick(&Query::of_an_app(said), &apps, |app| names(app).map(String::as_str).collect()) {
                Meant::One(app) => app.name.clone(),
                _ => String::new(),
            };
        for (said, name) in [
            ("code", "Visual Studio Code"),
            ("vs code", "Visual Studio Code"),
            ("MS Word", "Word"),
            ("microsoft word", "Word"),
            ("notepad", "Editor"),
            ("calculator", "Rechner"),
            ("snipping tool", "Ausschneiden"),
            ("settings", "Einstellungen"),
            ("my computer", "Explorer"),
            ("photo booth", "Fotokabine"),
        ] {
            assert_eq!(means(said), name, "{said}");
        }
    }

    #[test]
    fn a_browser_is_in_the_list_once() {
        // As in the list of a real Windows.
        let from_menu = |id: &str, name: &str, target: &str| App {
            arguments: "--source-shortcut-location=start-menu".into(),
            ..app(id, name, target)
        };
        let (chrome, cmd) = (r"C:\Google\Chrome\Application\chrome.exe", r"C:\Windows\System32\cmd.exe");
        let mut apps = vec![
            from_menu("Chrome", "Google Chrome", chrome),
            app("Word", "Word", r"C:\Office\WINWORD.EXE"),
            App { arguments: "/k tools.bat".into(), ..app("Tools", "Tools prompt", cmd) },
        ];
        for (short, path) in [
            ("chrome", r"C:\GOOGLE\Chrome\Application\chrome.exe"),
            ("chrome", chrome),
            ("Winword", r"C:\Office\winword.exe"),
            ("cmd", cmd),
            ("7zFM", r"C:\7-Zip\7zFM.exe"),
        ] {
            add_registered(&mut apps, short.into(), path.into());
        }
        let names: Vec<_> = apps.iter().map(|app| (app.name.as_str(), app.also.join(" "))).collect();
        let none = String::new;
        assert_eq!(
            names,
            [
                ("Google Chrome", "chrome".into()),
                ("Word", "Winword".into()),
                ("Tools prompt", none()),
                ("cmd", none()),
                ("7zFM", none())
            ]
        );
    }

    #[test]
    fn a_registered_name_does_not_make_a_second_app() {
        let mut apps = vec![
            package("Microsoft.WindowsNotepad", "App", "Editor"),
            app("Excel", "Excel", ""),
            package("Microsoft.ScreenSketch", "App", "Snipping Tool"),
        ];
        add_usual_names(&mut apps);
        for (short, path) in [
            (
                "notepad",
                r"C:\Program Files\WindowsApps\Microsoft.WindowsNotepad_11_x64__8wekyb3d8bbwe\Notepad\Notepad.exe",
            ),
            ("excel", r"C:\Office\EXCEL.EXE"),
            ("SnippingTool", r"C:\Windows\SnippingTool.exe"),
            ("wordpad", r"C:\Accessories\wordpad.exe"),
        ] {
            add_registered(&mut apps, short.into(), path.into());
        }
        assert_eq!(
            apps.iter().map(|app| app.name.as_str()).collect::<Vec<_>>(),
            ["Editor", "Excel", "Snipping Tool", "wordpad"]
        );
    }

    #[test]
    fn a_name_that_an_app_has_is_not_given_to_another_one() {
        let sketch = || package("Microsoft.ScreenSketch", "App", "Snip & Sketch");
        let mut apps = [sketch(), app(r"{1AC1}\SnippingTool.exe", "Snipping Tool", r"C:\Windows\SnippingTool.exe")];
        add_usual_names(&mut apps);
        assert_eq!(apps[0].also, ["ScreenSketch"]);
        assert!(apps[1].also.is_empty());
        // Two apps in one package: its name says nothing about either of them.
        let mut apps = [package("Microsoft.Post", "mail", "Mail"), package("Microsoft.Post", "calendar", "Kalender")];
        add_usual_names(&mut apps);
        assert!(apps.iter().all(|app| app.also.is_empty()));
    }

    #[test]
    fn manuals_websites_and_what_removes_a_program_are_no_apps() {
        assert!(is_app(&app("Chrome", "Google Chrome", r"C:\Chrome\chrome.exe")));
        assert!(is_app(&app("steam://rungameid/730", "Counter-Strike 2", "steam://rungameid/730")));
        assert!(is_app(&app("steam://rungameid/730", "Counter-Strike 2", r"C:\Menu\Steam\Counter-Strike 2.url")));
        assert!(is_app(&app("Microsoft.Windows.ControlPanel", "Control Panel", "")));
        for (id, target) in [
            ("Manual", r"C:\Tool\Manual.PDF"),
            ("Faq", r"C:\Tool\faq.url"),
            ("https://example.com/", ""),
            ("Site", "https://example.com/"),
            ("Away", r"C:\Tool\unins000.exe"),
            ("Away", r"C:\Tool\Uninstall.exe"),
            ("Away", r"C:\Windows\System32\msiexec.exe"),
        ] {
            assert!(!is_app(&app(id, "Tool", target)), "{id} {target}");
        }
        assert!(!is_app(&app("Away", "Uninstall Tool", r"C:\Tool\Remove.exe")));
        let installer =
            App { arguments: "/Uninstall".into(), ..app("Away", "Tool entfernen", r"C:\Tool\Installer.exe") };
        assert!(!is_app(&installer) && is_app(&App { arguments: "/update".into(), ..installer }));
    }

    #[test]
    fn the_list_is_there_at_the_next_start() {
        let folder = std::env::temp_dir().join(format!("app-list-{}", std::process::id()));
        let file = folder.join("apps.json");
        assert!(load(&file).is_empty());
        let apps =
            [App { also: vec!["Code".into()], as_admin: true, ..app("id", "Name", r"C:\ü\x.exe") }, app("b", "B", "")];
        save(&file, &apps);
        assert_eq!(load(&file), apps);
        // Another version has written it, or the PC was switched off in the middle.
        fs::write(&file, r#"[{"id":"x","name":"X","colour":"red"}]"#).unwrap();
        assert_eq!(load(&file), [app("x", "X", "")]);
        fs::write(&file, r#"[{"id":"x""#).unwrap();
        assert!(load(&file).is_empty());
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn only_folders_of_explorer_are_windows_of_an_app() {
        let explorer = r"C:\Windows\explorer.exe";
        assert!(!is_part_of_windows("CabinetWClass", explorer) && !is_part_of_windows("Notepad", r"C:\x\Notepad.exe"));
        assert!(is_part_of_windows("OperationStatusWindow", explorer) && is_part_of_windows("Progman", ""));
        assert!(is_part_of_windows("Windows.UI.Core.CoreWindow", r"C:\Windows\SearchHost.exe"));
    }

    #[test]
    fn the_new_window_of_an_app_is_known() {
        let apps =
            [app("Chrome", "Google Chrome", r"C:\Chrome\chrome.exe"), app("Word", "Word", r"C:\Word\WINWORD.EXE")];
        let before = [window(1, "", r"C:\Word\WINWORD.EXE")];
        let now =
            [window(1, "", r"C:\Word\WINWORD.EXE"), window(2, "", r"C:\Chrome\chrome.exe"), window(3, "Word", "")];
        let which =
            |app: &App, before: &[Window], or_old| opened(app, &apps, before, &now, or_old).map(|one| one.handle);
        assert_eq!([which(&apps[1], &before, false), which(&apps[1], &before, true)], [Some(3), Some(3)]);
        // Nothing new has come, so in the end it is the one that lies in front.
        assert_eq!([which(&apps[1], &now, false), which(&apps[1], &now, true)], [None, Some(1)]);
        // The list was read anew meanwhile.
        let older = App { also: vec!["Browser".into()], ..apps[0].clone() };
        assert_eq!(which(&older, &before, false), Some(2));
        assert_eq!(which(&app("Notes", "Notes", r"C:\Notes\notes.exe"), &before, true), None);
    }

    #[test]
    fn a_script_language_is_known_wherever_it_comes_from() {
        assert!(runs_what_it_gets(&app("Python", "Python 3.13", r"C:\Python313\python.exe")));
        assert!(runs_what_it_gets(&package("PythonSoftwareFoundation.Python.3.13", "Python", "Python 3.13")));
        assert!(runs_what_it_gets(&package("Microsoft.PowerShell", "App", "PowerShell 7")));
        assert!(runs_what_it_gets(&app("Backup", "Backup", r"C:\Tools\Backup.CMD")));
        assert!(!runs_what_it_gets(&package("Microsoft.WindowsNotepad", "App", "Notepad")));
        assert!(!runs_what_it_gets(&app("Microsoft.VisualStudioCode", "Visual Studio Code", r"C:\Code\Code.exe")));
    }

    #[test]
    fn an_app_does_not_come_in_between() {
        let still = Doing { input: 1, pointer: (5, 5), front: Some(7) };
        let looks = |start: Doing, all: &[Doing]| {
            let mut busy = Busy::new(start);
            all.iter().map(|now| busy.look(*now)).collect::<Vec<_>>()
        };
        // Nothing, a hand on the mouse, and the key with which the wish was sent.
        let moved = Doing { input: 2, pointer: (6, 5), ..still };
        assert_eq!(looks(still, &[still, moved, Doing { input: 3, ..moved }]), [false, false, false]);
        // Somebody types.
        assert_eq!(looks(still, &[Doing { input: 2, ..still }, Doing { input: 3, ..still }]), [false, true]);
        // Somebody goes to another window, and stays there.
        let elsewhere = Doing { front: Some(8), ..moved };
        assert_eq!(looks(still, &[elsewhere, elsewhere]), [true, true]);
        // The quick bar closes. Then the app shows a picture while it loads, and afterwards the window from before is in front again.
        let nobody = Doing { front: None, ..still };
        assert_eq!(looks(nobody, &[still, nobody, still]), [false, false, false]);
        // Somebody goes to another window while the picture is there.
        assert_eq!(looks(still, &[nobody, elsewhere]), [false, true]);
    }

    #[test]
    fn a_new_window_is_brought_back_only_if_nobody_has_left_it() {
        use Next::{Bring, Leave, Wait};
        let still = Doing { input: 100, pointer: (5, 5), front: Some(7) };
        let next = |came: Option<u32>, all: &[(Doing, bool)]| {
            let mut busy = Busy::new(still);
            all.iter()
                .zip(0..)
                .map(|((now, is_there), looks)| busy.next(*now, *is_there, came, looks))
                .collect::<Vec<_>>()
        };
        // Windows leaves it behind. It gets a moment to come by itself.
        assert_eq!(next(None, &[(still, false); 3]), [Wait, Wait, Bring]);
        // It has come, and is behind again although nobody has touched anything.
        assert_eq!(next(Some(150), &[(still, true), (still, false), (still, true)]), [Wait, Bring, Wait]);
        // The user has opened the bar since then, even if nobody has seen the window in front.
        let types = Doing { input: 160, front: None, ..still };
        assert_eq!(next(Some(150), &[(still, true), (types, false)]), [Wait, Leave]);
        assert_eq!(next(Some(150), &[(types, false)]), [Leave]);
        assert_eq!(next(Some(160), &[(types, false)]), [Leave], "the clock is not that exact");
        assert_eq!(
            next(Some(u32::MAX - 5), &[(Doing { input: 3, ..types }, false)]),
            [Leave],
            "the clock begins again"
        );
        // A hand lies on the mouse. Later, it can have clicked on what was there before.
        let moves = Doing { input: 160, pointer: (6, 5), ..still };
        assert_eq!(next(Some(150), &[(moves, false)]), [Bring]);
        assert_eq!(next(Some(150), &[(Doing { input: 600, ..moves }, false)]), [Leave]);
    }

    #[test]
    fn the_one_used_last_comes_first() {
        // 9 always stays on top, but was used long ago. 4 is new. 7 is closed.
        assert_eq!(order(&[9, 1, 2, 3, 4], &[2, 7, 1, 9]), [2, 1, 9, 3, 4]);
        assert_eq!(order(&[], &[1]), [] as [isize; 0]);
    }

    #[test]
    fn next_and_previous_begin_with_the_window_before_and_go_on() {
        let mut trail = Trail::default();
        for back in [false, true] {
            assert_eq!(trail.step(vec![1, 2, 3], 1, false, back), Some(2));
            assert_eq!(trail.step(vec![2, 1, 3], 2, true, back), Some(3));
            // The other word leads back, and the first one goes round.
            assert_eq!(trail.step(vec![3, 2, 1], 3, true, !back), Some(2));
            assert_eq!(trail.step(vec![2, 3, 1], 2, true, !back), Some(1));
        }
        // Somebody has clicked on 1 meanwhile, so it begins anew.
        assert_eq!(trail.step(vec![1, 2, 3], 1, false, false), Some(2));
        assert_eq!(trail.step(vec![1, 2, 3], 1, true, true), Some(2));
        // The desktop is in front.
        assert_eq!(trail.step(vec![1, 2, 3], 0, false, false), Some(1));
        assert_eq!(trail.step(vec![1], 1, false, false), None);
        assert_eq!(trail.step(vec![], 0, false, true), None);
        // One was closed on the way.
        assert_eq!(trail.step(vec![1, 2, 3, 4], 1, false, false), Some(2));
        assert_eq!(trail.step(vec![2, 1, 4], 2, true, false), Some(4));
    }

    #[test]
    fn only_paths_and_websites_are_handed_over() {
        for (target, expected) in [
            (r"C:\Users\a b\note.txt", r#""C:\Users\a b\note.txt""#),
            (r"D:\", r#""D:\\""#),
            (r"\\server\share\a.pdf", r#""\\server\share\a.pdf""#),
            ("https://example.com/a?b=c", r#""https://example.com/a?b=c""#),
        ] {
            assert_eq!(parameter(target).as_deref(), Some(expected), "{target}");
        }
        for bad in [
            "--proxy-server=x",
            "/e",
            "file:///c:/x",
            "https://a\" --x",
            "https://a --x",
            "C:\\a\" --x",
            r"\\?\C:\x",
            r"\\.\x",
            "",
            "C:x",
            "C:",
        ] {
            assert_eq!(parameter(bad), None, "{bad}");
        }
    }
}
