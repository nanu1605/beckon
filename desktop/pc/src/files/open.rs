//! Opening with the program that the user has chosen, showing in File Explorer, and what opening something would do (action 14).

use std::{
    env,
    fs::File,
    io::Read,
    ptr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use beckon_core::act::{
    kinds::{self, Opens},
    paths::{self, same},
    pc::{Item, Opening},
    results::{Or, not, short},
    scope::{Folders, Refused},
};
use beckon_protocol::protocol::ResultCode;
use windows::{
    Win32::{
        Foundation::ERROR_NO_ASSOCIATION,
        Security::AppLocker::SaferiIsExecutableFileType,
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree, IPersistFile, STGM_READ},
        UI::{
            Shell::{
                ASSOCSTR_APPID, ASSOCSTR_COMMAND, ASSOCSTR_EXECUTABLE, ASSOCSTR_PROGID, AssocIsDangerous,
                Common::ITEMIDLIST, FOLDERID_RecycleBinFolder, IShellItem, IShellLinkW, KF_FLAG_DEFAULT,
                SEE_MASK_CLASSNAME, SEE_MASK_FLAG_LOG_USAGE, SEE_MASK_FLAG_NO_UI, SEE_MASK_IDLIST, SEE_MASK_NOASYNC,
                SHELLEXECUTEINFOW, SHGetIDListFromObject, SHGetKnownFolderItem, SHOpenFolderAndSelectItems,
                SLGP_RAWPATH, ShellExecuteExW, ShellLink,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
    core::{HSTRING, Interface, PCWSTR, Result, w},
};

use super::{
    disk::exact,
    name_of,
    programs::{asked, let_the_next_come_forward, reason},
    scope::{Grounds, Held, Use},
    why::{is_offline, trouble, why},
};
use crate::shell;

/// Windows may ask how to open something and wait for the user, and File Explorer may take its time.
const PATIENCE: Duration = Duration::from_secs(10);

/// What opening something would do: our lists, and then everything that Windows can say. A yes from any of them counts, and so does no
/// answer.
pub fn opening(item: &Item) -> Opening {
    let (path, folder) = (item.path.clone(), item.folder);
    shell::with_shell(Duration::from_secs(5), move || look_into(&path, folder)).unwrap_or(Opening::Runs)
}

fn look_into(path: &str, folder: bool) -> Opening {
    let name = name_of(path);
    let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending).to_ascii_lowercase();
    match kinds::opens(name) {
        // "x.{…}" is a program in disguise, also as a folder.
        _ if folder => {
            if ending.starts_with('{') {
                Opening::Runs
            } else {
                Opening::Shows
            }
        }
        Opens::Runs => Opening::Runs,
        Opens::Points if ending == "lnk" => follow(path),
        Opens::Points if ending == "url" => web_page(path).map_or(Opening::Runs, Opening::Web),
        Opens::Points => Opening::Runs,
        // Office asks before it runs what is inside. A document from the internet is another matter.
        Opens::Macros if is_from_the_internet(path) => Opening::Runs,
        Opens::Macros => Opening::Shows,
        Opens::Shows if !ending.is_empty() && runs_in_windows(&ending) => Opening::Runs,
        Opens::Shows => Opening::Shows,
    }
}

fn runs_in_windows(ending: &str) -> bool {
    let ending = format!(".{ending}");
    // SAFETY: the texts live until the calls return.
    let is_marked = unsafe {
        AssocIsDangerous(&HSTRING::from(&ending)).as_bool()
            || SaferiIsExecutableFileType(&HSTRING::from(format!("x{ending}")), false).as_bool()
    };
    // PATHEXT gets .PY and others when somebody installs a language.
    let is_command = || {
        env::var("PATHEXT").is_ok_and(|list| list.split(';').any(|other| other.trim().eq_ignore_ascii_case(&ending)))
    };
    // The program that would open it runs its files, or the file is started itself.
    let has_a_runner = || {
        asked(ASSOCSTR_EXECUTABLE, &ending).is_some_and(|program| kinds::runner(&program))
            || asked(ASSOCSTR_COMMAND, &ending).is_some_and(|line| line.trim_start_matches('"').starts_with("%1"))
    };
    is_marked || is_command() || has_a_runner()
}

/// A shortcut to a document or a folder leads there, and that one is looked at from the start. One that starts a program runs, and so
/// does everything that is more than a plain path.
fn follow(path: &str) -> Opening {
    match shortcut(path) {
        Ok((target, words))
            if words.trim().is_empty()
                && paths::clean(&target).is_ok()
                && kinds::opens(name_of(&target)) != Opens::Runs =>
        {
            Opening::Instead(target)
        }
        _ => Opening::Runs,
    }
}

/// Reads where a shortcut leads, and what it says to the program there. Nobody looks whether that is there, so no server is asked and
/// no question appears. For a thread of the shell.
pub fn shortcut(path: &str) -> Result<(String, String)> {
    let (mut target, mut words) = ([0; 1024], [0; 1024]);
    // SAFETY: the texts live until the calls return, and Windows writes no more than there is room for.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.cast::<IPersistFile>()?.Load(&HSTRING::from(path), STGM_READ)?;
        link.GetPath(&mut target, ptr::null_mut(), SLGP_RAWPATH.0.cast_unsigned())?;
        link.GetArguments(&mut words)?;
    }
    Ok((shell::until_zero(&target), shell::until_zero(&words)))
}

/// Where a file ending in .url leads, if that is a web page.
fn web_page(path: &str) -> Option<String> {
    let text = small_text(&exact(path))?;
    let is_page = |address: &&str| {
        let address = address.to_ascii_lowercase();
        address.starts_with("https://") || address.starts_with("http://")
    };
    kinds::address(&text).filter(is_page).map(str::to_owned)
}

/// Browsers leave a mark on what they download: a second content beside the file. On a USB stick it gets lost.
fn is_from_the_internet(path: &str) -> bool {
    let mark = small_text(&format!("{}:Zone.Identifier", exact(path)));
    mark.and_then(|mark| kinds::zone(&mark)).is_some_and(|zone| zone >= 3)
}

fn small_text(path: &str) -> Option<String> {
    let mut text = Vec::new();
    File::open(path).ok()?.take(64 * 1024).read_to_end(&mut text).ok()?;
    Some(String::from_utf8_lossy(&text).into_owned())
}

/// Opens something, or shows it in its folder.
pub fn open(allowed: &Folders, path: &str, show: bool) -> Or<()> {
    let is_begun = Arc::new(AtomicBool::new(false));
    let (begun, allowed, path) = (Arc::clone(&is_begun), allowed.clone(), path.to_owned());
    let name = name_of(&path).to_owned();
    let work = move || {
        let name = name_of(&path);
        let held = Grounds::now(&allowed).existing(&path, Use::Look).map_err(|why| why.result(name))?;
        // Whether the user has to be asked was decided for the thing at this very place. If it leads elsewhere by now, that may be a
        // program.
        if !paths::clean(&path).is_ok_and(|asked| same(&asked, &held.item.path)) {
            return Err(Refused::Link.result(name));
        }
        begun.store(true, Ordering::Relaxed);
        let_the_next_come_forward();
        if show { reveal(&held).map_err(|error| why(error).result(name)) } else { start(&held, name) }
    };
    shell::with_shell(PATIENCE, work).unwrap_or_else(|| {
        Err(if is_begun.load(Ordering::Relaxed) {
            let name = short(&name);
            let summary = format!("{name} is not open yet. Perhaps Windows is asking something on the screen.");
            not(ResultCode::WaitingForUser, summary)
        } else {
            Refused::Silent.result(&name)
        })
    })
}

fn start(held: &Held, name: &str) -> Or<()> {
    let is_known = held.item.folder || has_a_program(name);
    // Without a program for it, Windows would open a window of its own and wait there for the user.
    let started = if is_known { run(held) } else { Err(ERROR_NO_ASSOCIATION.into()) };
    started.map_err(|error| {
        if error.code() == ERROR_NO_ASSOCIATION.to_hresult() {
            let ending = kinds::ending(name);
            let kind = if ending.is_empty() { "such files".to_owned() } else { format!(".{ending} files") };
            let instead = if reveal(held).is_ok() { ", so the file is shown in its folder instead" } else { "" };
            not(ResultCode::NotSupported, format!("This PC has no program for {kind}{instead}."))
        } else if is_offline(&error) {
            trouble(error, &held.item.path)
        } else {
            reason(&error, &short(name))
        }
    })
}

/// Whether Windows knows what to do with such a file. Shortcuts and saved searches have no program: Windows itself opens them.
fn has_a_program(name: &str) -> bool {
    let is_known = |ending: String| {
        [ASSOCSTR_COMMAND, ASSOCSTR_APPID, ASSOCSTR_PROGID].iter().any(|what| asked(*what, &ending).is_some())
    };
    let ending = name.rsplit_once('.').map(|(_, ending)| format!(".{ending}"));
    kinds::opens(name) == Opens::Points || ending.is_some_and(is_known)
}

/// Something as the shell calls it. With a path "report", Windows would start a "report.exe" beside it. With this, it can't.
struct List(*mut ITEMIDLIST);

impl List {
    fn of(path: &str) -> Result<Self> {
        Self::from(&shell::item(path)?)
    }

    fn from(item: &IShellItem) -> Result<Self> {
        // SAFETY: the shell makes the list for the caller, and it is freed once, in `drop`.
        unsafe { SHGetIDListFromObject(item) }.map(Self)
    }
}

impl Drop for List {
    fn drop(&mut self) {
        // SAFETY: see `from`.
        unsafe { CoTaskMemFree(Some(self.0.cast_const().cast())) };
    }
}

fn order(list: &List) -> SHELLEXECUTEINFOW {
    SHELLEXECUTEINFOW {
        cbSize: u32::try_from(size_of::<SHELLEXECUTEINFOW>()).unwrap_or_default(),
        fMask: SEE_MASK_IDLIST | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI | SEE_MASK_FLAG_LOG_USAGE,
        lpIDList: list.0.cast(),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    }
}

/// Opens it as a double-click would. Windows' own warning for programs from the internet stays on.
fn run(held: &Held) -> Result<()> {
    let list = List::of(&held.item.path)?;
    let folder = HSTRING::from(paths::split(&held.item.path).map_or("", |(folder, _)| folder));
    let mut order = order(&list);
    order.lpDirectory = PCWSTR(folder.as_ptr());
    if held.item.folder {
        // Always as a folder, also when its name ends with something that means a program to the shell.
        order.fMask |= SEE_MASK_CLASSNAME;
        order.lpClass = w!("folder");
        order.lpVerb = w!("explore");
    }
    // SAFETY: everything that the order points to lives until the call returns.
    unsafe { ShellExecuteExW(&raw mut order) }
}

/// Opens the folder and marks the file in it.
fn reveal(held: &Held) -> Result<()> {
    let list = List::of(&held.item.path)?;
    // SAFETY: the list lives until the call returns. Without a second one, it stands for the file itself.
    unsafe { SHOpenFolderAndSelectItems(list.0, None, 0) }
}

/// Opens the Recycle Bin.
pub fn show_bin() -> Or<()> {
    let open = || -> Result<()> {
        // SAFETY: the item frees itself.
        let bin: IShellItem = unsafe { SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)? };
        let list = List::from(&bin)?;
        let mut order = order(&list);
        let_the_next_come_forward();
        // SAFETY: everything that the order points to lives until the call returns.
        unsafe { ShellExecuteExW(&raw mut order) }
    };
    match shell::with_shell(PATIENCE, open) {
        Some(Ok(())) => Ok(()),
        Some(Err(_)) => Err(not(ResultCode::Failed, "Windows could not open the Recycle Bin.")),
        None => Err(not(ResultCode::Timeout, "Windows has not opened the Recycle Bin in time.")),
    }
}
