//! Files and folders as Windows knows them: where a path really leads, and the number that stays with a file.

use std::{
    ffi::c_void,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, ErrorKind},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
};

use beckon_core::act::{
    index::Entry,
    paths,
    pc::{Identity, Item},
};
use windows::{
    Win32::{
        Foundation::{ERROR_INVALID_NAME, HANDLE},
        Storage::FileSystem::{
            COPYPROGRESSROUTINE_PROGRESS, CreateDirectoryExW, FILE_ACCESS_RIGHTS, FILE_ATTRIBUTE_HIDDEN,
            FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
            FILE_ATTRIBUTE_SYSTEM, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
            FILE_NAME_OPENED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_MODE, FILE_SHARE_READ,
            FILE_SHARE_WRITE, FileIdInfo, GETFINALPATHNAMEBYHANDLE_FLAGS, GetFileInformationByHandleEx,
            GetFinalPathNameByHandleW, LPPROGRESS_ROUTINE_CALLBACK_REASON, MOVE_FILE_FLAGS, MOVEFILE_COPY_ALLOWED,
            MOVEFILE_WRITE_THROUGH, MoveFileExW, MoveFileWithProgressW, PROGRESS_CONTINUE, VOLUME_NAME_DOS,
            VOLUME_NAME_NT,
        },
    },
    core::{Error, HSTRING, Result},
};

use crate::shell::Pulse;

/// Others may do with it whatever they like meanwhile.
pub const ALL: FILE_SHARE_MODE = FILE_SHARE_MODE(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0);

/// A path that Windows takes as it stands: any length, and nothing in it means something else.
pub fn exact(path: &str) -> String {
    match path.strip_prefix(r"\\") {
        Some(share) => format!(r"\\?\UNC\{share}"),
        None => format!(r"\\?\{path}"),
    }
}

/// Opens what is there. `follow` goes through a link at the end of the path. Links in the folders above are always followed. Nothing is
/// read, so a file that is only in the cloud stays there.
pub fn open(path: &str, access: FILE_ACCESS_RIGHTS, share: FILE_SHARE_MODE, follow: bool) -> io::Result<File> {
    let link = if follow { 0 } else { FILE_FLAG_OPEN_REPARSE_POINT.0 };
    let how = FILE_FLAG_BACKUP_SEMANTICS.0 | link;
    OpenOptions::new().access_mode(access.0).share_mode(share.0).custom_flags(how).open(exact(path))
}

pub fn handle(file: &File) -> HANDLE {
    HANDLE(file.as_raw_handle())
}

fn final_path(file: &File, form: GETFINALPATHNAMEBYHANDLE_FLAGS) -> Result<String> {
    let mut text = vec![0; 512];
    loop {
        // SAFETY: the file is open, and Windows writes no more than there is room for.
        let length = unsafe { GetFinalPathNameByHandleW(handle(file), &mut text, form) } as usize;
        match length {
            0 => return Err(Error::from_thread()),
            _ if length < text.len() => {
                return String::from_utf16(&text[..length]).map_err(|_| ERROR_INVALID_NAME.into());
            }
            // Now it is the room that is needed.
            _ => text.resize(length + 1, 0),
        }
    }
}

/// Where something really is, as the kernel sees it: `\Device\HarddiskVolume5\Docs`. This is the same whichever drive letter or link
/// leads there, and short names are long in it.
pub fn kernel_path(file: &File) -> Result<String> {
    let path = final_path(file, VOLUME_NAME_NT).or_else(|error| {
        // A server may keep the names of the folders above a share to itself. Then the path counts as it was opened, unless it may
        // hold a short name, behind which another folder could hide.
        let opened = final_path(file, GETFINALPATHNAMEBYHANDLE_FLAGS(VOLUME_NAME_NT.0 | FILE_NAME_OPENED.0));
        opened.ok().filter(|path| !path.contains('~')).ok_or(error)
    })?;
    Ok(path.trim_end_matches('\\').to_owned())
}

/// The same with a drive letter or a share, and without any link in it. Disks whose drivers know no letters have none.
pub fn plain_path(file: &File) -> Option<String> {
    let path = final_path(file, VOLUME_NAME_DOS).ok()?;
    let path = match path.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => path.strip_prefix(r"\\?\")?.to_owned(),
    };
    paths::clean(&path).ok()
}

/// NTFS keeps this number until the file is deleted, also when it is renamed or moved on its disk. FAT has none, and a server without such
/// numbers says 0 for every file, or the highest one.
fn identity(file: &File) -> Option<Identity> {
    const NONE: [u128; 3] = [0, u64::MAX as u128, u128::MAX];
    let mut id = FILE_ID_INFO::default();
    let size = u32::try_from(size_of_val(&id)).ok()?;
    // SAFETY: the memory has the size that is given, and holds only numbers.
    unsafe { GetFileInformationByHandleEx(handle(file), FileIdInfo, (&raw mut id).cast(), size) }.ok()?;
    let number = u128::from_le_bytes(id.FileId.Identifier);
    (!NONE.contains(&number)).then_some(Identity { volume: id.VolumeSerialNumber, file: number })
}

/// `path` is how it is called from here on.
pub fn item(path: String, file: &File) -> io::Result<Item> {
    let facts = file.metadata()?;
    let Entry { folder, cloud, size, changed, created, .. } = entry(String::new(), &facts);
    Ok(Item { path, folder, size, changed, created, identity: identity(file), cloud })
}

/// What lies at a place now, with its name as it is written on the disk. A link stands for itself.
pub fn item_at(path: &str) -> Option<Item> {
    let file = open(path, FILE_READ_ATTRIBUTES, ALL, false).ok()?;
    let real = kernel_path(&file).ok()?;
    let (folder, name) = (paths::split(path)?.0, paths::split(&real)?.1);
    item(paths::join(folder, name), &file).ok()
}

/// Something in a folder, as the disk lists it.
pub struct Found {
    pub entry: Entry,
    /// It is hidden, or it belongs to the system.
    pub hidden: bool,
    /// It only stands for something elsewhere: a symbolic link, a junction or a mounted disk. A file of OneDrive is none of them,
    /// although Windows keeps a mark of the same kind on it.
    pub link: bool,
}

impl Found {
    fn new(name: String, facts: &Metadata) -> Self {
        Self {
            entry: entry(name, facts),
            hidden: is_hidden(facts.file_attributes()),
            link: facts.file_type().is_symlink(),
        }
    }

    pub fn at(path: &str) -> io::Result<Self> {
        let name = paths::split(path).map_or("", |(_, name)| name);
        Ok(Self::new(name.to_owned(), &fs::symlink_metadata(exact(path))?))
    }
}

fn entry(name: String, facts: &Metadata) -> Entry {
    let folder = facts.is_dir();
    Entry {
        name,
        folder,
        cloud: is_in_the_cloud(facts.file_attributes()),
        size: if folder { 0 } else { facts.file_size() },
        changed: facts.last_write_time().cast_signed(),
        created: facts.creation_time().cast_signed(),
    }
}

pub fn is_hidden(attributes: u32) -> bool {
    attributes & (FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0) != 0
}

/// All of it or a part of it would have to be fetched first.
pub fn is_in_the_cloud(attributes: u32) -> bool {
    const AWAY: u32 =
        FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0 | FILE_ATTRIBUTE_RECALL_ON_OPEN.0 | FILE_ATTRIBUTE_OFFLINE.0;
    attributes & AWAY != 0
}

/// Everything directly in a folder, also what is hidden. It opens no file, so nothing is fetched from the cloud. Whoever gets half a
/// list would take the rest for deleted, so an error in the middle is an error.
pub fn list(folder: &str) -> io::Result<Vec<Found>> {
    let mut all = Vec::new();
    for entry in fs::read_dir(exact(folder))? {
        let entry = entry?;
        // A name that is no proper text can be said by nobody, and nothing here could open it.
        if let Ok(name) = entry.file_name().into_string() {
            all.push(Found::new(name, &entry.metadata()?));
        }
    }
    Ok(all)
}

/// Whether a name is taken. An error that is not "there is none" counts as taken.
pub fn is_there(path: &str) -> bool {
    !fs::symlink_metadata(exact(path)).is_err_and(|error| error.kind() == ErrorKind::NotFound)
}

/// Makes a folder that is like another one, for example hidden, as far as the disk can do that.
pub fn make_folder_like(other: &str, path: &str) -> io::Result<()> {
    // SAFETY: both texts live until the call returns.
    let made = unsafe { CreateDirectoryExW(&HSTRING::from(exact(other)), &HSTRING::from(exact(path)), None) };
    made.or_else(|_| fs::create_dir(exact(path)))
}

/// Removes a folder, and fails if there is anything in it. Windows marks folders as read-only when they have a picture of their own.
#[expect(clippy::permissions_set_readonly_false, reason = "only on other systems, everybody could write into it then")]
pub fn remove_empty_folder(path: &str) -> io::Result<()> {
    let path = exact(path);
    fs::remove_dir(&path).or_else(|error| {
        let mut marks = fs::metadata(&path)?.permissions();
        if !marks.readonly() {
            return Err(error);
        }
        marks.set_readonly(false);
        fs::set_permissions(&path, marks)?;
        fs::remove_dir(&path)
    })
}

/// Renames something, or moves it to another folder of its disk, in one step. It never overwrites: if the name is taken, it fails, and
/// nothing has happened.
pub fn rename(from: &str, to: &str) -> Result<()> {
    move_with(from, to, MOVE_FILE_FLAGS(0))
}

/// The same for a single file that goes to another disk. Windows copies it, and then it deletes the old one if it can.
pub fn carry(from: &str, to: &str, pulse: &Pulse) -> Result<()> {
    unsafe extern "system" fn goes_on(
        _: i64,
        _: i64,
        _: i64,
        _: i64,
        _: u32,
        _: LPPROGRESS_ROUTINE_CALLBACK_REASON,
        _: HANDLE,
        _: HANDLE,
        pulse: *const c_void,
    ) -> COPYPROGRESSROUTINE_PROGRESS {
        // SAFETY: this is the address that was given to the call below, which has not returned yet.
        unsafe { &*pulse.cast::<Pulse>() }.beat();
        PROGRESS_CONTINUE
    }
    let (from, to, how) = (exact(from), exact(to), MOVEFILE_COPY_ALLOWED | MOVEFILE_WRITE_THROUGH);
    let pulse = (&raw const *pulse).cast();
    // SAFETY: the texts and what `pulse` points to live until the call returns, and the function above has the form that Windows wants.
    unsafe { MoveFileWithProgressW(&HSTRING::from(from), &HSTRING::from(to), Some(goes_on), Some(pulse), how) }
}

fn move_with(from: &str, to: &str, how: MOVE_FILE_FLAGS) -> Result<()> {
    // SAFETY: both texts live until the call returns.
    unsafe { MoveFileExW(&HSTRING::from(exact(from)), &HSTRING::from(exact(to)), how) }
}
