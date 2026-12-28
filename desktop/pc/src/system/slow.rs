//! Action 34, `pc.slow`: which apps used the PC most in a few seconds.

use std::{
    collections::HashMap,
    thread::sleep,
    time::{Duration, Instant},
};

use beckon_core::act::results::short;
use beckon_protocol::protocol::ActionResult;
use windows::{
    Wdk::System::SystemInformation::{NtQuerySystemInformation, SystemProcessInformation},
    Win32::{
        Foundation::STATUS_INFO_LENGTH_MISMATCH,
        Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW},
        System::WindowsProgramming::SYSTEM_PROCESS_INFORMATION,
        UI::Shell::{IShellItem, SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY},
    },
    core::{HSTRING, PCWSTR, w},
};

use super::{
    startup,
    status::{Counter, drives, memory, processor_times},
};
use crate::{
    apps::open_windows::{id_of_process, look_into, program_of},
    health::{self, Load, Process, Processes, busiest, by_program, joined_by_name, processor_load, without_ending},
    readings::percent,
    shell::{take, until_zero},
};

const FOR_SO_LONG: Duration = Duration::from_secs(3);
/// After this, no more names are looked up. On a slow PC, each of them can take a while, and whoever asks about it has waited enough.
const NO_LONGER: Duration = Duration::from_millis(3_400);

pub fn look() -> Option<ActionResult> {
    let (times, start, before) = (processor_times(), Instant::now(), processes()?);
    // All else is asked meanwhile, so that it takes no time of its own.
    let idle = Counter::open(w!(r"\PhysicalDisk(*)\% Idle Time"));
    let (starters, drives) = (startup::names(), drives());
    sleep(FOR_SO_LONG.saturating_sub(start.elapsed()));
    let (after, passed) = (processes()?, start.elapsed());
    let processor = times.zip(processor_times()).and_then(|(before, after)| processor_load(before, after));
    // One disk that is always busy slows everything, although the others have nothing to do.
    let disk = idle.and_then(|idle| idle.values().iter().map(|(_, idle)| percent(1.0 - idle / 100.0)).max());

    let processors = std::thread::available_parallelism().map_or(1, usize::from);
    let mut apps = busiest(&by_program(&before, &after, passed, processors));
    for app in apps.iter_mut().filter(|app| !app.is_named) {
        let has_time = start.elapsed() < NO_LONGER;
        let name = if has_time { name_of(app.process, &app.name) } else { without_ending(&app.name).to_owned() };
        // The makers may write what they like into their programs, also whole paragraphs.
        app.name = short(&name);
    }
    Some(health::slow(&Load {
        processor_percent: processor,
        memory: memory(),
        disk_busy_percent: disk,
        apps: joined_by_name(apps),
        starters,
        drives,
    }))
}

// All processes at one moment.

/// Every process of the PC in one call, also those of Windows and of other users, which this app may not open. The Task Manager does
/// the same. Microsoft documents the call, but calls some fields "reserved" that are read here. They have been in the same places since
/// Windows 7.
fn processes() -> Option<Processes> {
    let mut memory = vec![0_u64; 128 * 1024];
    for _ in 0..8 {
        let (room, mut needed) = (u32::try_from(size_of_val(memory.as_slice())).ok()?, 0);
        // SAFETY: Windows writes no more than there is room for.
        let result = unsafe {
            NtQuerySystemInformation(SystemProcessInformation, memory.as_mut_ptr().cast(), room, &raw mut needed)
        };
        if result.is_ok() {
            return Some(parse(&memory));
        }
        if result != STATUS_INFO_LENGTH_MISMATCH {
            return None;
        }
        // More processes can begin until the next try.
        memory = vec![0; (needed as usize + 128 * 1024).div_ceil(8)];
    }
    None
}

fn parse(memory: &[u64]) -> Processes {
    let mut all = HashMap::new();
    let mut at = memory.as_ptr().cast::<u8>();
    loop {
        // SAFETY: Windows puts one structure behind the other and says in each how far it is to the next one, and 0 in the last. The
        // names stand in the same memory. All of it is still there, because the slice is borrowed.
        let (entry, file) = unsafe {
            let entry = at.cast::<SYSTEM_PROCESS_INFORMATION>().read_unaligned();
            let name = entry.ImageName;
            let length = usize::from(name.Length) / 2;
            let is_there = !name.Buffer.is_null() && length > 0;
            let file = is_there.then(|| String::from_utf16_lossy(std::slice::from_raw_parts(name.Buffer.0, length)));
            (entry, file)
        };
        // Private memory, page faults, most threads, cycles, then three times: when it began, in programs, and in the kernel.
        let reserved = |from: usize| -> i64 {
            entry.Reserved1.get(from..from + 8).and_then(|bytes| bytes.try_into().ok()).map_or(0, i64::from_le_bytes)
        };
        let id = entry.UniqueProcessId.0 as usize;
        // Number 0 is no program, but the time in which nothing is done.
        if id != 0 {
            let process = Process {
                parent: entry.Reserved2 as usize,
                born: reserved(24),
                file: file.unwrap_or_else(|| "System".to_owned()),
                time: reserved(32).saturating_add(reserved(40)),
                memory: reserved(0).cast_unsigned(),
                // The bytes that were read, and those that were written.
                read_and_written: entry.Reserved7[3].saturating_add(entry.Reserved7[4]),
            };
            all.insert(id, process);
        }
        if entry.NextEntryOffset == 0 {
            return all;
        }
        // SAFETY: as above.
        at = unsafe { at.add(entry.NextEntryOffset as usize) };
    }
}

// The names that a user knows.

/// What the maker calls the program. Without an answer, the name of the file is enough.
fn name_of(process: usize, file: &str) -> String {
    let process = u32::try_from(process).unwrap_or(0);
    let opened = look_into(process).ok();
    let id = opened.as_ref().map(|process| id_of_process(**process)).filter(|id| !id.is_empty());
    let shown = id.and_then(|id| name_in_the_start_menu(&id));
    let described = || description(&program_of(process, opened.as_deref().copied()));
    shown.or_else(described).unwrap_or_else(|| without_ending(file).to_owned())
}

fn name_in_the_start_menu(id: &str) -> Option<String> {
    let place = HSTRING::from(format!(r"shell:AppsFolder\{id}"));
    // SAFETY: the text lives until the call returns, and `take` frees what Windows has made.
    let name = unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&place, None).ok()?;
        item.GetDisplayName(SIGDN_NORMALDISPLAY).ok().map(take)?
    };
    Some(name).filter(|name| !name.is_empty())
}

/// The description that the maker has written into the file, such as "Google Chrome" in `chrome.exe`.
fn description(path: &str) -> Option<String> {
    let path = HSTRING::from(path);
    // SAFETY: Windows writes no more than the size that it has named itself, and gives back places inside of that memory, each with its
    // length.
    unsafe {
        let bytes = GetFileVersionInfoSizeW(&path, None);
        if bytes == 0 {
            return None;
        }
        let mut memory = vec![0_u32; (bytes as usize).div_ceil(4)];
        GetFileVersionInfoW(&path, None, bytes, memory.as_mut_ptr().cast()).ok()?;
        let memory = memory.as_ptr().cast();
        let find = |what: PCWSTR| {
            let (mut at, mut length) = (std::ptr::null_mut(), 0);
            (VerQueryValueW(memory, what, &raw mut at, &raw mut length).as_bool() && length > 0).then_some((at, length))
        };
        // The languages that the file has, each as two numbers.
        let (languages, length) = find(w!(r"\VarFileInfo\Translation"))?;
        let languages = std::slice::from_raw_parts(languages.cast::<[u16; 2]>(), length as usize / 4);
        languages.iter().find_map(|[language, page]| {
            let place = HSTRING::from(format!(r"\StringFileInfo\{language:04x}{page:04x}\FileDescription"));
            let (text, length) = find(PCWSTR(place.as_ptr()))?;
            let text = until_zero(std::slice::from_raw_parts(text.cast::<u16>(), length as usize));
            Some(text.trim().to_owned()).filter(|text| !text.is_empty())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_is_among_them() {
        let us = std::process::id() as usize;
        let all = processes().expect("Windows lists its processes");
        let process = all.get(&us).expect("this one runs");
        let file = std::env::current_exe().unwrap().to_string_lossy().to_lowercase();
        assert!(file.ends_with(&process.file.to_lowercase()) && process.memory > 0 && process.born > 0);
    }

    #[test]
    fn nearly_every_program_has_a_file() {
        let all = processes().expect("Windows lists its processes");
        let has_none = |id: usize, process: &Process| {
            let path = program_of(u32::try_from(id).unwrap(), None).to_lowercase();
            !path.ends_with(&process.file.to_lowercase())
        };
        let without: Vec<&str> =
            all.iter().filter(|(id, process)| has_none(**id, process)).map(|(_, process)| &*process.file).collect();
        println!("{} programs run. These have no file: {without:?}", all.len());
        // Only the parts of Windows that are no program, such as "Registry".
        assert!(without.len() * 5 < all.len());
    }

    #[test]
    fn a_program_says_what_it_is() {
        assert!(description(r"C:\Windows\System32\cmd.exe").is_some_and(|name| !name.is_empty()));
        assert_eq!((description(r"C:\No such file.exe"), description("")), (None, None));
    }
}
