//! The list of apps. It comes from the folder that the Start menu itself shows (`shell:AppsFolder`). The shortcuts of the two Start
//! menus only add the English names and "Run as administrator", and the registry adds what has no shortcut.

use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, PoisonError,
        mpsc::{Sender, channel},
    },
    thread,
    time::Duration,
};

use beckon_core::act::pc::App;
use windows::{
    ApplicationModel::PackageCatalog,
    Foundation::TypedEventHandler,
    Win32::{
        Foundation::{HANDLE, PROPERTYKEY, WAIT_OBJECT_0},
        Storage::{
            EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Link_Arguments, PKEY_Link_TargetParsingPath},
            FileSystem::{
                FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
                FindFirstChangeNotificationW, FindNextChangeNotification, GetLongPathNameW,
            },
        },
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile, STGM_READ},
            Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY},
            Threading::{INFINITE, WaitForMultipleObjects},
        },
        UI::Shell::{
            BHID_EnumItems, FOLDERID_AppsFolder, FOLDERID_CommonStartMenu, FOLDERID_StartMenu, IEnumShellItems,
            IShellItem, IShellItem2, IShellLinkDataList, IShellLinkW, KF_FLAG_DEFAULT, SHCNE_UPDATEDIR, SHCNF_PATHW,
            SHChangeNotify, SHCreateItemFromParsingName, SHGetKnownFolderItem, SHGetKnownFolderPath, SIGDN,
            SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SLDF_RUNAS_USER, ShellLink,
        },
    },
    core::{GUID, HSTRING, Interface, Result},
};

use crate::{
    app_rules::{add_registered, add_usual_names, is_app, load, save},
    registry,
    shell::{take, until_zero, with_com, with_shell},
};

/// The full name of the package. Windows knows it as System.AppUserModel.PackageFullName, but no header names it.
const PACKAGE: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 21 };
const APP_PATHS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths";

/// How long somebody waits who asks before anything is known. That happens only in the first seconds after the very first start.
const PATIENCE: Duration = Duration::from_secs(5);
const NOT_AT_ONCE: Duration = Duration::from_secs(10);
/// How long the shell may take for all of it.
const READING: Duration = Duration::from_secs(120);
/// One installation changes many things one after the other, and reading a shortcut that is being written has disturbed an installer.
const QUIET: Duration = Duration::from_secs(5);
/// When to try again after the shell had nothing to say: twice as long each time, up to the second one.
const AGAIN: Duration = Duration::from_secs(20);
const SELDOM: Duration = Duration::from_secs(3_600);

#[derive(Default)]
pub struct List {
    apps: Mutex<Vec<App>>,
    has_come: Condvar,
}

impl List {
    /// Begins to follow the apps, and returns at once. What was known at the last start is there first, before Windows is asked.
    pub fn follow(folder: &Path) -> Arc<Self> {
        let (list, file) = (Arc::new(Self::default()), folder.join("apps.json"));
        let keeper = Arc::clone(&list);
        let _ = thread::Builder::new().name("apps".to_owned()).spawn(move || keeper.keep(&file));
        list
    }

    /// All apps that are known. Waits a moment if there are none yet.
    pub fn all(&self) -> Vec<App> {
        let apps = self.apps.lock().unwrap_or_else(PoisonError::into_inner);
        let waited = self.has_come.wait_timeout_while(apps, PATIENCE, |apps| apps.is_empty());
        waited.unwrap_or_else(PoisonError::into_inner).0.clone()
    }

    /// Takes a new list, and says whether it is another one than before. An empty one is an error of the shell, and never counts.
    fn set(&self, new: Vec<App>) -> bool {
        let mut apps = self.apps.lock().unwrap_or_else(PoisonError::into_inner);
        let is_new = !new.is_empty() && *apps != new;
        if is_new {
            *apps = new;
            self.has_come.notify_all();
        }
        is_new
    }

    fn keep(&self, file: &Path) {
        // What is known from the last start is enough for the first moment. Right after signing in, everybody wants the disk.
        if self.set(load(file)) {
            thread::sleep(NOT_AT_ONCE);
        }
        // One end of it stays here. Otherwise the waiting below would end at once if Windows could not be asked to tell.
        let (tell, changes) = channel();
        let hear = tell.clone();
        with_com(Duration::ZERO, move || watch(&hear));
        let mut again = AGAIN;
        loop {
            let apps = with_shell(READING, read).and_then(Result::ok).unwrap_or_default();
            if apps.is_empty() {
                let _ = changes.recv_timeout(again);
                again = (again * 2).min(SELDOM);
            } else {
                if self.set(apps.clone()) {
                    save(file, &apps);
                }
                again = AGAIN;
                let _ = changes.recv();
            }
            while changes.recv_timeout(QUIET).is_ok() {}
        }
    }
}

/// Reads the whole list. The names, the ids and the shortcuts of a few hundred apps take a second or two.
fn read() -> Result<Vec<App>> {
    let menus = start_menus();
    for menu in &menus {
        let path = HSTRING::from(menu.as_os_str());
        // The shell keeps the list for a while. Without this, a shortcut that is a few seconds old is missing.
        // SAFETY: the path outlives the call, and the flag says that it is one.
        unsafe { SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, Some(path.as_ptr().cast()), None) };
    }
    let mut apps = apps_folder()?;
    apps.retain(|app| is_app(app) && !is_gone(app));
    for shortcut in menus.iter().flat_map(|menu| shortcuts(menu)) {
        add_shortcut(&mut apps, &shortcut);
    }
    // First what people call the apps, so that the registry does not add one of them again under such a name.
    add_usual_names(&mut apps);
    for (short, path) in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().flat_map(app_paths) {
        add_registered(&mut apps, short, path);
    }
    Ok(apps)
}

fn text(item: &IShellItem2, key: &PROPERTYKEY) -> String {
    // SAFETY: the item is alive, and the shell only reads the key. An item without this property gives an error.
    unsafe { item.GetString(key) }.map(take).unwrap_or_default()
}

fn name(item: &IShellItem, which: SIGDN) -> String {
    // SAFETY: the item is alive.
    unsafe { item.GetDisplayName(which) }.map(take).unwrap_or_default()
}

/// All that the Start menu lists, also what is no app.
fn apps_folder() -> Result<Vec<App>> {
    let mut apps = Vec::new();
    // SAFETY: the calls make objects that free themselves. `Next` writes no more than there is room for.
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let all: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        loop {
            let (mut some, mut count) = (<[Option<IShellItem>; 16]>::default(), 0);
            // It says "yes" at the end too. Only the number tells that nothing has come.
            all.Next(&mut some, Some(&raw mut count))?;
            if count == 0 {
                return Ok(apps);
            }
            for item in some.iter().flatten() {
                let Ok(more) = item.cast::<IShellItem2>() else { continue };
                apps.push(App {
                    id: name(item, SIGDN_PARENTRELATIVEPARSING),
                    name: name(item, SIGDN_NORMALDISPLAY),
                    target: text(&more, &PKEY_Link_TargetParsingPath),
                    arguments: text(&more, &PKEY_Link_Arguments),
                    package: text(&more, &PACKAGE),
                    ..App::default()
                });
            }
        }
    }
}

/// Removing a program often leaves its shortcut behind, and the shell goes on listing it. If Windows does not say whether the program
/// is there, it stays in the list.
pub fn is_gone(app: &App) -> bool {
    let is_path = app.target.get(1..3) == Some(r":\");
    app.package.is_empty() && is_path && matches!(Path::new(&app.target).try_exists(), Ok(false))
}

fn start_menus() -> Vec<PathBuf> {
    [&FOLDERID_StartMenu, &FOLDERID_CommonStartMenu]
        .into_iter()
        // SAFETY: the ids are constants, and the text is taken over.
        .filter_map(|id| unsafe { SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) }.ok())
        .map(|path| PathBuf::from(take(path)))
        .collect()
}

/// All shortcuts below a folder. Links to other folders are not followed, so it cannot go round in circles.
fn shortcuts(folder: &Path) -> Vec<PathBuf> {
    let (mut found, mut folders) = (Vec::new(), vec![folder.to_owned()]);
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let (path, Ok(kind)) = (entry.path(), entry.file_type()) else { continue };
            if kind.is_dir() {
                folders.push(path);
            } else if path.extension().is_some_and(|ending| ending.eq_ignore_ascii_case("lnk")) {
                found.push(path);
            }
        }
    }
    found
}

/// Whether "Run as administrator" is ticked in a shortcut.
fn runs_as_admin(shortcut: &HSTRING) -> Result<bool> {
    // SAFETY: the path outlives the calls, and the file is only read.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.cast::<IPersistFile>()?.Load(shortcut, STGM_READ)?;
        Ok(link.cast::<IShellLinkDataList>()?.GetFlags()? & SLDF_RUNAS_USER.0.cast_unsigned() != 0)
    }
}

/// Finds the entry that a shortcut stands for, and adds what only the shortcut knows. In a German Windows, the entry is called
/// "Eingabeaufforderung", and the file is still called "Command Prompt.lnk".
fn add_shortcut(apps: &mut [App], path: &Path) -> Option<()> {
    let file = HSTRING::from(path.as_os_str());
    // SAFETY: the path outlives the call.
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(&file, None) }.ok()?;
    let more: IShellItem2 = item.cast().ok()?;
    let id = text(&more, &PKEY_AppUserModel_ID);
    let what = (text(&more, &PKEY_Link_TargetParsingPath), text(&more, &PKEY_Link_Arguments));
    let app = apps.iter_mut().find(|app| {
        !id.is_empty() && app.id == id || !what.0.is_empty() && (&app.target, &app.arguments) == (&what.0, &what.1)
    })?;
    let english = path.file_stem().map(OsStr::to_string_lossy)?.into_owned();
    if english != app.name && !app.also.contains(&english) {
        app.also.push(english);
    }
    app.as_admin |= runs_as_admin(&file).unwrap_or(false);
    Some(())
}

/// Old installers write `C:\PROGRA~1\…`. This gives the name that all others use.
fn long(path: &str) -> String {
    let mut full = [0; 1024];
    // SAFETY: the text outlives the call, and Windows writes no more than there is room for.
    let length = unsafe { GetLongPathNameW(&HSTRING::from(path), Some(&mut full)) } as usize;
    if (1..full.len()).contains(&length) { until_zero(&full) } else { path.to_owned() }
}

/// The programs that are registered under "App Paths": the name that one can type into "Run", and where the program is.
fn app_paths(root: HKEY) -> Vec<(String, String)> {
    let program = |file: String| {
        let path = registry::text(root, &format!(r"{APP_PATHS}\{file}"), "")?;
        let short = file.rsplit_once('.').map_or(file.as_str(), |(stem, _)| stem).to_owned();
        Some((short, long(path.trim_matches('"'))))
    };
    // Packages register their short names here too, such as "wt" and on every Windows 11 "notepad": in the folder of the user or in that of
    // all packages. The list has them already, with their real name.
    let is_new = |path: &str| Path::new(path).is_file() && !path.to_lowercase().contains(r"\windowsapps\");
    let programs = registry::keys(root, APP_PATHS, KEY_WOW64_64KEY).into_iter().filter_map(program);
    programs.filter(|(_, path)| is_new(path)).collect()
}

/// Tells whenever an app may have come or gone, which is many times for one installation. It never ends, because Windows tells of
/// packages only as long as somebody keeps the catalogue.
fn watch(tell: &Sender<()>) {
    let _packages = watch_packages(tell);
    watch_start_menus(tell);
    loop {
        thread::park();
    }
}

fn watch_packages(tell: &Sender<()>) -> Result<PackageCatalog> {
    let (installing, updating, removing) = (tell.clone(), tell.clone(), tell.clone());
    let catalogue = PackageCatalog::OpenForCurrentUser()?;
    catalogue.PackageInstalling(&TypedEventHandler::new(move |_, _| {
        let _ = installing.send(());
        Ok(())
    }))?;
    catalogue.PackageUpdating(&TypedEventHandler::new(move |_, _| {
        let _ = updating.send(());
        Ok(())
    }))?;
    catalogue.PackageUninstalling(&TypedEventHandler::new(move |_, _| {
        let _ = removing.send(());
        Ok(())
    }))?;
    Ok(catalogue)
}

/// Returns only if Windows cannot watch the two folders any more.
fn watch_start_menus(tell: &Sender<()>) {
    let what = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE;
    let watched: Vec<HANDLE> = start_menus()
        .iter()
        // SAFETY: the path outlives the call. The handles live as long as the app.
        .filter_map(|menu| unsafe { FindFirstChangeNotificationW(&HSTRING::from(menu.as_os_str()), true, what) }.ok())
        .collect();
    while !watched.is_empty() {
        // SAFETY: the handles are open.
        let which = unsafe { WaitForMultipleObjects(&watched, false, INFINITE) };
        let Some(menu) = watched.get(which.0.wrapping_sub(WAIT_OBJECT_0.0) as usize) else { return };
        // SAFETY: as above.
        if unsafe { FindNextChangeNotification(*menu) }.is_err() || tell.send(()).is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{env, process, time::Instant};

    use super::{
        super::{rights::wants_admin, tests::alone},
        *,
    };
    use crate::shell::wait;

    /// A shortcut as an installer makes it.
    fn make_shortcut(at: PathBuf, program: &'static str, as_admin: bool) {
        let make = move || -> Result<()> {
            // SAFETY: all texts live until the calls return.
            unsafe {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.SetPath(&HSTRING::from(program))?;
                if as_admin {
                    let more: IShellLinkDataList = link.cast()?;
                    more.SetFlags(more.GetFlags()? | SLDF_RUNAS_USER.0.cast_unsigned())?;
                }
                link.cast::<IPersistFile>()?.Save(&HSTRING::from(at.as_os_str()), true)
            }
        };
        with_shell(Duration::from_secs(10), make).unwrap().unwrap();
    }

    #[test]
    fn a_new_app_is_in_the_list_soon_and_goes_again() {
        let Some(_alone) = alone() else { return };
        let folder = env::temp_dir().join(format!("list-trial-{}", process::id()));
        let file = folder.join("apps.json");
        let (begin, list) = (Instant::now(), List::follow(&folder));
        assert!(wait(Duration::from_secs(90), || !list.all().is_empty()));
        println!("{} apps after {} ms", list.all().len(), begin.elapsed().as_millis());
        for app in list.all() {
            println!("  {app:?}, asks for an administrator: {}", wants_admin(&app));
        }

        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            for file in registry::keys(root, APP_PATHS, KEY_WOW64_64KEY) {
                println!("  registered: {file} is {:?}", registry::text(root, &format!(r"{APP_PATHS}\{file}"), ""));
            }
        }

        let menu = start_menus()[0].join("Programs");
        let new = ["Trial one.lnk", "Trial two.lnk", "Trial game.url", "Trial site.url"].map(|name| menu.join(name));
        make_shortcut(new[0].clone(), r"C:\Windows\System32\whoami.exe", false);
        make_shortcut(new[1].clone(), r"C:\Windows\System32\where.exe", true);
        fs::write(&new[2], "[InternetShortcut]\r\nURL=steam://rungameid/730\r\n").unwrap();
        fs::write(&new[3], "[InternetShortcut]\r\nURL=https://example.com/\r\n").unwrap();
        let find = |name: &str| list.all().into_iter().find(|app| app.name == name);
        let begin = Instant::now();
        let has_come = wait(Duration::from_secs(60), || find("Trial one").is_some());
        println!("new ones are there: {has_come}, after {} ms", begin.elapsed().as_millis());
        let raw = with_shell(Duration::from_secs(60), apps_folder).unwrap().unwrap();
        for app in raw.iter().filter(|app| app.name.starts_with("Trial")) {
            println!("  Windows lists {app:?}");
        }
        let found = ["Trial one", "Trial two", "Trial game", "Trial site"].map(find);
        new.iter().for_each(|file| fs::remove_file(file).unwrap());

        let [plain, with_rights, game, site] = found;
        assert!(!plain.unwrap().as_admin && with_rights.unwrap().as_admin);
        assert_eq!(game.expect("a game is an app").id, "steam://rungameid/730");
        assert_eq!(site, None, "a website is none");
        let begin = Instant::now();
        let has_gone = wait(Duration::from_secs(60), || find("Trial one").is_none());
        println!("they are gone: {has_gone}, after {} ms", begin.elapsed().as_millis());
        // The next start begins with what is in the file.
        let is_saved = || !load(&file).is_empty() && load(&file).iter().all(|app| app.name != "Trial one");
        assert!(has_gone && wait(Duration::from_secs(5), is_saved));
        let _ = fs::remove_dir_all(&folder);
    }
}
