//! Fills the rules of `beckon_core::act::scope` with the folders as they are now, and is the only way to a file: check the text, hold
//! the thing, look where it really is, and let go only after the action. As long as something is open, Windows renames none of the
//! folders above it, so nobody can put a link in their place between the look and the action.

use std::{
    fs::{self, File},
    io::ErrorKind,
    iter,
};

use beckon_core::act::{
    index::Entry,
    paths::{self, LONGEST_FOR_THE_SHELL, holds, join, same, split},
    pc::Item,
    scope::{Folders, Known, Place, Refused, Scope},
};
use windows::{
    Win32::{
        Storage::FileSystem::{
            DELETE, FILE_ACCESS_RIGHTS, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ,
            FILE_SHARE_WRITE, GetDriveTypeW,
        },
        System::WindowsProgramming::DRIVE_REMOTE,
        UI::Shell::{
            FOLDERID_AppCaptures, FOLDERID_CameraRoll, FOLDERID_Contacts, FOLDERID_Desktop, FOLDERID_Documents,
            FOLDERID_Downloads, FOLDERID_Favorites, FOLDERID_Links, FOLDERID_LocalAppData, FOLDERID_LocalAppDataLow,
            FOLDERID_Music, FOLDERID_Objects3D, FOLDERID_OneDrive, FOLDERID_Pictures, FOLDERID_Profile,
            FOLDERID_ProgramData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_Public,
            FOLDERID_PublicDesktop, FOLDERID_PublicDocuments, FOLDERID_PublicDownloads, FOLDERID_PublicMusic,
            FOLDERID_PublicPictures, FOLDERID_PublicVideos, FOLDERID_RoamingAppData, FOLDERID_SavedGames,
            FOLDERID_SavedPictures, FOLDERID_SavedSearches, FOLDERID_Screenshots, FOLDERID_UserProfiles,
            FOLDERID_Videos, FOLDERID_Windows, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath,
        },
    },
    core::{GUID, HSTRING},
};

use super::{
    disk::{self, ALL, Found, exact},
    scan::is_for_programs,
    why::{why, why_not_changed},
};
use crate::{file_rules::below, shell};

/// Where nothing is ever allowed (10.5).
const NEVER: [GUID; 7] = [
    FOLDERID_Windows,
    FOLDERID_ProgramFiles,
    FOLDERID_ProgramFilesX86,
    FOLDERID_ProgramData,
    FOLDERID_RoamingAppData,
    FOLDERID_LocalAppData,
    FOLDERID_LocalAppDataLow,
];

/// Folders of Windows that stay where they are, besides those that are allowed from the start.
const KEPT: [GUID; 20] = [
    FOLDERID_Profile,
    FOLDERID_Contacts,
    FOLDERID_Favorites,
    FOLDERID_Links,
    FOLDERID_Objects3D,
    FOLDERID_SavedGames,
    FOLDERID_SavedSearches,
    FOLDERID_OneDrive,
    FOLDERID_CameraRoll,
    FOLDERID_SavedPictures,
    FOLDERID_Screenshots,
    FOLDERID_AppCaptures,
    FOLDERID_UserProfiles,
    FOLDERID_Public,
    FOLDERID_PublicDesktop,
    FOLDERID_PublicDocuments,
    FOLDERID_PublicDownloads,
    FOLDERID_PublicMusic,
    FOLDERID_PublicPictures,
    FOLDERID_PublicVideos,
];

/// Where a folder of Windows is now. No disk is touched for it.
pub fn folder_of_windows(id: &GUID) -> Option<String> {
    // SAFETY: the number is one of Windows' own. `take` frees the text once.
    let path = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DONT_VERIFY, None) }.map(shell::take).ok()?;
    paths::clean(&path).ok()
}

pub fn known(which: Known) -> Option<String> {
    folder_of_windows(&match which {
        Known::Desktop => FOLDERID_Desktop,
        Known::Documents => FOLDERID_Documents,
        Known::Downloads => FOLDERID_Downloads,
        Known::Pictures => FOLDERID_Pictures,
        Known::Music => FOLDERID_Music,
        Known::Videos => FOLDERID_Videos,
    })
}

/// The allowed folders, as Windows and the user call them.
pub fn names(allowed: &Folders) -> Vec<String> {
    let from_the_start = Known::ALL.into_iter().filter(|which| !allowed.removed.contains(which)).filter_map(known);
    from_the_start.chain(allowed.added.iter().filter_map(|path| paths::clean(path).ok())).collect()
}

/// Windows, the programs, what programs keep for the user, and the two folders from which PowerShell runs a script each time it starts.
fn never() -> Vec<String> {
    let app_data = folder_of_windows(&FOLDERID_Profile).map(|profile| join(&profile, "AppData"));
    let documents = known(Known::Documents);
    let scripts = ["WindowsPowerShell", "PowerShell"].into_iter();
    let scripts = scripts.filter_map(|name| Some(join(documents.as_ref()?, name)));
    NEVER.iter().filter_map(folder_of_windows).chain(app_data).chain(scripts).collect()
}

/// Whether another computer has to answer for it. One that is switched off can hold everything up for a long time, so nobody asks for
/// such a folder without need.
fn is_far(path: &str) -> bool {
    let is_remote = |drive: &str| {
        // SAFETY: the text lives until the call returns.
        unsafe { GetDriveTypeW(&HSTRING::from(drive)) == DRIVE_REMOTE }
    };
    path.starts_with(r"\\") || path.get(..3).is_some_and(is_remote)
}

/// The same for a place as the kernel sees it.
pub fn is_really_far(real: &str) -> bool {
    holds(r"\Device\Mup", real)
}

/// Where a folder really is. Nothing if it is not there.
pub fn real_place(path: &str) -> Option<String> {
    disk::kernel_path(&disk::open(path, FILE_READ_ATTRIBUTES, ALL, true).ok()?).ok()
}

/// Where a folder is, or would be as soon as somebody makes it.
fn place(path: String) -> Option<Place> {
    let real = real_place(&path).or_else(|| {
        let (folder, name) = split(&path)?;
        Some(join(&place(folder.to_owned())?.real, name))
    })?;
    Some(Place { path, real })
}

fn places(paths: Vec<String>, far: bool) -> Vec<Place> {
    paths.into_iter().filter(|path| far || !is_far(path)).filter_map(place).collect()
}

/// What nobody may touch, whatever is allowed. Folders on other computers are in it only if `far` is set.
pub fn bars(far: bool) -> Scope {
    let at = |id: &GUID| folder_of_windows(id).and_then(place);
    Scope {
        never: places(never(), far),
        profiles: at(&FOLDERID_UserProfiles),
        own: [FOLDERID_Profile, FOLDERID_Public].iter().filter_map(at).collect(),
        ..Scope::default()
    }
}

/// The top of the drive that Windows is on. It is never allowed as a whole.
pub fn system_drive() -> Option<String> {
    real_place(folder_of_windows(&FOLDERID_Windows)?.get(..3)?)
}

/// Something that is there, held until the action is over.
pub struct Held {
    pub file: File,
    /// Its path begins like that of the allowed folder, and has no link after that.
    pub item: Item,
    /// Where it really is, as the kernel sees it.
    pub real: String,
}

impl Held {
    /// The place without any link in it, for the shell: whether something goes to another disk, or into which Recycle Bin, must not
    /// depend on a link above it.
    pub fn plain_path(&self) -> String {
        disk::plain_path(&self.file).unwrap_or_else(|| self.item.path.clone())
    }
}

/// What the action wants with it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Use {
    /// Open or show it. A link is followed, and what it leads to is checked.
    Look,
    /// The same, and `Held::file` can read it.
    Read,
    /// Move, rename or delete it. This also finds out whether the rights are there and whether it is in use.
    Move,
}

/// What counts for one request. Everything is looked up anew each time, because the user and OneDrive can move their folders.
pub struct Grounds {
    names: Vec<String>,
    bars: Scope,
    system_drive: Option<String>,
}

impl Grounds {
    pub fn now(allowed: &Folders) -> Self {
        Self { names: names(allowed), bars: bars(false), system_drive: system_drive() }
    }

    /// The first look, at the text alone.
    fn starts_inside(&self, path: &str) -> Result<String, Refused> {
        let allowed = self.names.iter().map(|name| Place { path: name.clone(), real: name.clone() }).collect();
        Scope { allowed, ..Scope::default() }.starts_inside(path)
    }

    /// The rules with these allowed folders. Those that are not there now can hold nothing.
    fn scope<'a>(&self, names: impl Iterator<Item = &'a String>, far: bool) -> Scope {
        let mut scope = if far { bars(true) } else { self.bars.clone() };
        let places = names.filter_map(|name| Some(Place { path: name.clone(), real: real_place(name)? }));
        // A folder that was allowed once may lead somewhere else by now.
        let is_right = |place: &Place| self.system_drive.as_ref().is_some_and(|top| scope.may_add(&place.real, top));
        let allowed = places.filter(is_right).collect();
        scope.allowed = allowed;
        scope
    }

    /// The second look, at where it really is.
    fn look(&self, file: File, path: &str) -> Result<Held, Refused> {
        if file.metadata().map_err(why)?.file_type().is_symlink() {
            return Err(Refused::Link);
        }
        let real = disk::kernel_path(&file).map_err(why)?;
        let far = is_really_far(&real);
        // The other allowed folders are asked for only if a link leads into one of them: their disks may be asleep.
        let mut scope = self.scope(self.names.iter().filter(|name| holds(name, path)), far);
        if scope.depth(&real).is_err() && !scope.barred(&real) {
            scope = self.scope(self.names.iter().filter(|name| far || !is_far(name)), far);
        }
        let depth = scope.depth(&real)?;
        let around = scope.allowed.iter().filter(|place| holds(&place.real, &real));
        let around = around.max_by_key(|place| place.real.len()).ok_or(Refused::Outside)?;
        let mut path = around.path.clone();
        // The allowed folder itself is not asked: the top of a disk is always hidden.
        for name in real.split('\\').skip(real.split('\\').count() - depth) {
            // Other programs can make a folder "Bills ", and a link or a short name leads there. For the shell, that is "Bills".
            paths::check_name(name).map_err(Refused::Path)?;
            path = join(&path, name);
            if is_hidden(&path)? {
                return Err(Refused::Hidden);
            }
        }
        Ok(Held { item: disk::item(path, &file).map_err(why)?, file, real })
    }

    pub fn existing(&self, path: &str, what_for: Use) -> Result<Held, Refused> {
        let path = self.starts_inside(path)?;
        let access = if what_for == Use::Read { FILE_READ_ATTRIBUTES | FILE_READ_DATA } else { FILE_READ_ATTRIBUTES };
        let held = self.look(disk::open(&path, access, ALL, what_for != Use::Move).map_err(why)?, &path)?;
        if what_for == Use::Move {
            if held.item.folder && !self.may_move(&held.real) {
                return Err(Refused::Kept);
            }
            // This asks for the right and changes nothing. It is let go at once, because it would be in the way of the action.
            drop(disk::open(&path, DELETE, ALL, false).map_err(why_not_changed)?);
        }
        Ok(held)
    }

    /// Everything directly in a folder that the index may know of.
    pub fn inside(&self, path: &str) -> Result<Vec<Entry>, Refused> {
        let Held { item, real, file } = self.existing(path, Use::Look)?;
        let around = self.names.iter().find(|name| holds(name, &item.path)).map_or("", String::as_str);
        // To list a folder that is only in the cloud, a server would have to be asked.
        if item.cloud || below(around, &item.path).split('\\').any(is_for_programs) {
            return Ok(Vec::new());
        }
        let bars = if is_really_far(&real) { bars(true) } else { self.bars.clone() };
        let found = disk::list(&item.path).map_err(why)?;
        drop(file);
        let is_shown = |found: &Found| {
            let name = &found.entry.name;
            !(found.hidden || found.link)
                && !(found.entry.folder && (is_for_programs(name) || bars.barred(&join(&real, name))))
        };
        Ok(found.into_iter().filter(is_shown).map(|found| found.entry).collect())
    }

    /// Whether a folder may go somewhere else as a whole. Only for this, all folders that somebody needs are asked for.
    fn may_move(&self, real: &str) -> bool {
        let far = is_really_far(real);
        let mut scope = self.scope(self.names.iter().filter(|name| far || !is_far(name)), far);
        let kept = Known::ALL.into_iter().filter_map(known).chain(KEPT.iter().filter_map(folder_of_windows));
        scope.kept = places(kept.collect(), far);
        scope.may_move(real)
    }

    /// A folder that something new goes into. Nobody can rename or delete it until it is let go. For that, it is opened with the right
    /// to list: whoever only reads attributes does not count for Windows.
    pub fn folder(&self, path: &str) -> Result<Held, Refused> {
        const LIST: FILE_ACCESS_RIGHTS = FILE_ACCESS_RIGHTS(FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0);
        let path = self.starts_inside(path)?;
        let file = disk::open(&path, LIST, FILE_SHARE_READ | FILE_SHARE_WRITE, true).map_err(why)?;
        let held = self.look(file, &path)?;
        if held.item.folder { Ok(held) } else { Err(Refused::Other) }
    }

    /// The path of something that is to come into a folder.
    pub fn path_in(&self, folder: &Held, name: &str) -> Result<String, Refused> {
        paths::check_name(name).map_err(Refused::Path)?;
        // Nobody may give a folder a name under which Windows or PowerShell looks for scripts.
        if self.scope(iter::empty(), is_really_far(&folder.real)).barred(&join(&folder.real, name)) {
            return Err(Refused::Outside);
        }
        let path = join(&folder.item.path, name);
        if path.encode_utf16().count() > LONGEST_FOR_THE_SHELL {
            return Err(Refused::Path(paths::Refused::TooLong));
        }
        Ok(path)
    }

    /// Makes a folder. One that is there already is as good as a new one, and then the second part is false.
    pub fn new_folder(&self, parent: &Held, name: &str) -> Result<(Held, bool), Refused> {
        paths::check_new_name(name).map_err(Refused::Path)?;
        let path = self.path_in(parent, name)?;
        // Explorer and old programs count on room for a short name in it.
        if path.encode_utf16().count() + 12 > LONGEST_FOR_THE_SHELL {
            return Err(Refused::Path(paths::Refused::TooLong));
        }
        let is_new = match fs::create_dir(exact(&path)) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => false,
            Err(error) => return Err(why_not_changed(error)),
        };
        Ok((self.folder(&path)?, is_new))
    }

    /// The same as `folder`, and makes what is missing. The allowed folder itself has to be there.
    pub fn folder_or_new(&self, path: &str) -> Result<Held, Refused> {
        let path = self.starts_inside(path)?;
        match self.folder(&path) {
            Err(Refused::Gone) if !self.names.iter().any(|name| same(name, &path)) => {
                let (above, name) = split(&path).ok_or(Refused::Gone)?;
                Ok(self.new_folder(&self.folder_or_new(above)?, name)?.0)
            }
            there => there,
        }
    }
}

/// Whether the user may add this folder to the allowed ones, and the path to keep.
pub fn may_allow(path: &str) -> Result<String, Refused> {
    let path = paths::clean(path).map_err(Refused::Path)?;
    let file = disk::open(&path, FILE_READ_ATTRIBUTES, ALL, true).map_err(why)?;
    if !file.metadata().map_err(why)?.is_dir() {
        return Err(Refused::Other);
    }
    let real = disk::kernel_path(&file).map_err(why)?;
    let system_drive = system_drive().ok_or(Refused::Other)?;
    if !bars(is_really_far(&real)).may_add(&real, &system_drive) {
        return Err(Refused::Outside);
    }
    // The top of a disk is always hidden, and is allowed all the same.
    if split(&path).is_some() && is_hidden(&path)? {
        return Err(Refused::Hidden);
    }
    // The user knows it by this name, whatever it leads to. Only the letters are taken from the disk.
    Ok(disk::plain_path(&file).filter(|plain| same(plain, &path)).unwrap_or(path))
}

fn is_hidden(path: &str) -> Result<bool, Refused> {
    disk::Found::at(path).map(|found| found.hidden).map_err(why)
}
