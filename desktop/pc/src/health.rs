//! How the PC is doing, and what slows it (actions 33 and 34): what the numbers mean, and the sentences that are made of them. Nothing here
//! asks Windows.

use std::{cmp::Ordering, collections::HashMap, iter, time::Duration};

use beckon_core::act::results::{With, count, done, listed, short};
use beckon_protocol::protocol::ActionResult;
use serde_json::{Value, json};

use crate::readings::percent;

fn tenths(number: f64) -> f64 {
    (number * 10.0).round() / 10.0
}

/// Windows counts 1024 megabytes as one gigabyte, and this has to give the same numbers.
#[expect(clippy::cast_precision_loss, reason = "a tenth of a gigabyte is exact enough")]
fn gigabytes(bytes: u64) -> f64 {
    tenths(bytes as f64 / f64::from(1 << 30))
}

/// "3.4 GB", "120 GB", "1.8 TB"
fn size(bytes: u64) -> String {
    let gigabytes = gigabytes(bytes);
    if gigabytes >= 1000.0 {
        format!("{} TB", tenths(gigabytes / 1024.0))
    } else if gigabytes >= 10.0 {
        format!("{gigabytes:.0} GB")
    } else {
        format!("{gigabytes} GB")
    }
}

/// So little is left on a drive that Windows and its updates get into trouble. What is small from the start, such as the drive with
/// which some laptops are repaired, is full by design.
const FEW_GIGABYTES: f64 = 25.0;
const FEW_PERCENT: f64 = 10.0;
const SMALL_DRIVE: f64 = 32.0;
const FULL_MEMORY: u8 = 90;
const LOW_BATTERY: u8 = 20;
const HOT: f64 = 85.0;
/// With fast startup, only a restart is a real start. The updates of Windows bring one about once a month.
const LONG_AGO: Duration = Duration::from_secs(30 * 86_400);

#[derive(Clone, Debug, Default)]
pub struct Status {
    pub processor_percent: Option<u8>,
    pub memory: Option<Memory>,
    pub drives: Vec<Drive>,
    pub battery: Option<Battery>,
    /// Nothing if Windows does not say.
    pub network: Option<Network>,
    /// Since Windows has really started. With fast startup, shutting down in the evening does not count as an end.
    pub running_for: Duration,
    /// Since the user has signed in. This is what people mean by "since I switched it on".
    pub signed_in_for: Option<Duration>,
    pub cards: Vec<Card>,
}

#[derive(Clone, Copy, Debug)]
pub struct Memory {
    pub used_percent: u8,
    pub total: u64,
    pub free: u64,
}

#[derive(Clone, Copy, Debug)]
pub struct Drive {
    pub letter: char,
    pub total: u64,
    pub free: u64,
}

impl Drive {
    fn is_nearly_full(self) -> bool {
        let (free, total) = (gigabytes(self.free), gigabytes(self.total));
        total >= SMALL_DRIVE && free < FEW_GIGABYTES && free * 100.0 < total * FEW_PERCENT
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Battery {
    pub percent: u8,
    pub plugged_in: bool,
    pub charging: bool,
    pub lasts_for: Option<Duration>,
}

#[derive(Clone, Copy, Debug)]
pub struct Network {
    /// How the PC gets to the internet, such as "Wi-Fi". Nothing if there is no way.
    pub kind: Option<&'static str>,
    /// How strong the signal is, from 0 to 5. A cable has none.
    pub bars: Option<u8>,
    pub internet: bool,
}

#[derive(Clone, Debug)]
pub struct Card {
    pub name: String,
    pub load_percent: Option<u8>,
    pub celsius: Option<f64>,
}

/// How long all processors together did nothing, and how long they did anything. The time of the kernel that Windows gives holds the
/// time in which nothing is done.
pub fn processor_load(before: (u64, u64), after: (u64, u64)) -> Option<u8> {
    let (idle, all) = (after.0.checked_sub(before.0)?, after.1.checked_sub(before.1)?);
    #[expect(clippy::cast_precision_loss, reason = "a few seconds are far below the limit")]
    (all > 0).then(|| percent(1.0 - idle as f64 / all as f64))
}

/// The number that Windows has for a graphics card: its two halves, the one that counts more first.
pub type CardNumber = (i32, u32);

/// How busy each graphics card is, as the Task Manager shows it: the programs on one engine add up, and the busiest engine counts. The
/// names look like `pid_4711_luid_0x00000000_0x0000C7D5_phys_0_eng_3_engtype_VideoDecode`.
pub fn busiest_engines(values: &[(String, f64)]) -> HashMap<CardNumber, u8> {
    let mut engines: HashMap<(CardNumber, &str), f64> = HashMap::new();
    for (name, value) in values {
        let Some((_, rest)) = name.split_once("_luid_0x") else { continue };
        let mut parts = rest.split('_');
        let high = parts.next().and_then(|part| u32::from_str_radix(part, 16).ok());
        let low = parts.next().and_then(|part| u32::from_str_radix(part.trim_start_matches("0x"), 16).ok());
        if let (Some(high), Some(low), Some((_, engine))) = (high, low, rest.split_once("_eng_")) {
            *engines.entry(((high.cast_signed(), low), engine)).or_default() += value;
        }
    }
    let mut cards = HashMap::new();
    for ((card, _), value) in engines {
        let most: &mut u8 = cards.entry(card).or_default();
        *most = percent(value / 100.0).max(*most);
    }
    cards
}

/// "a, b, and c", for parts that hold an "and" themselves.
fn joined(parts: &[String]) -> String {
    match parts {
        [all @ .., last] if !all.is_empty() => format!("{}, and {last}", all.join(", ")),
        _ => parts.concat(),
    }
}

/// With a capital at the beginning and a full stop. Of nothing, it makes nothing.
fn sentence(text: &str) -> String {
    let mut letters = text.chars();
    letters.next().map_or_else(String::new, |first| format!("{}{}.", first.to_uppercase(), letters.as_str()))
}

fn days(time: Duration) -> u64 {
    time.as_secs() / 86_400
}

fn hours(time: Duration) -> f64 {
    tenths(time.as_secs_f64() / 3_600.0)
}

/// Action 33: one sentence with what matters, one with what needs attention, and all values beside them. What the PC does not tell is
/// left out of the sentences, and `null` among the values.
pub fn status(status: &Status) -> ActionResult {
    let attention = match what_needs_attention(status).as_slice() {
        [] => "Nothing needs attention.".to_owned(),
        some => sentence(&joined(some)),
    };
    let memory = status.memory.map(|memory| {
        let (free, total) = (gigabytes(memory.free), gigabytes(memory.total));
        json!({ "used_percent": memory.used_percent, "free_gb": free, "total_gb": total })
    });
    let battery = status.battery.map(|battery| {
        let minutes = battery.lasts_for.map(|time| time.as_secs() / 60);
        let Battery { percent, plugged_in, charging, .. } = battery;
        json!({ "percent": percent, "plugged_in": plugged_in, "charging": charging, "minutes_left": minutes })
    });
    let network = status
        .network
        .map(|Network { kind, bars, internet }| json!({ "kind": kind, "signal_of_5": bars, "internet": internet }));
    let cards = status.cards.iter().map(
        |card| json!({ "name": card.name, "load_percent": card.load_percent, "celsius": card.celsius.map(tenths) }),
    );
    done(format!("{} {attention}", sentence(&joined(&what_matters(status)))).trim_start())
        .with("processor_percent", status.processor_percent)
        .with("memory", memory)
        .with("drives", status.drives.iter().map(drive).collect::<Vec<_>>())
        .with("battery", battery)
        .with("network", network)
        .with("graphics_cards", cards.collect::<Vec<_>>())
        .with("running_hours", hours(status.running_for))
        .with("signed_in_hours", status.signed_in_for.map(hours))
}

fn drive(drive: &Drive) -> Value {
    json!({ "drive": drive.letter.to_string(), "free_gb": gigabytes(drive.free), "total_gb": gigabytes(drive.total) })
}

fn what_matters(status: &Status) -> Vec<String> {
    let mut parts = Vec::new();
    match (status.processor_percent, status.memory) {
        (Some(processor), Some(memory)) => {
            parts
                .push(format!("the processor is at {processor} percent and memory at {} percent", memory.used_percent));
        }
        (Some(processor), None) => parts.push(format!("the processor is at {processor} percent")),
        (None, Some(memory)) => parts.push(format!("memory is at {} percent", memory.used_percent)),
        (None, None) => {}
    }
    let drives: Vec<String> = status
        .drives
        .iter()
        .zip(iter::once(" are free").chain(iter::repeat("")))
        .map(|(drive, are_free)| format!("{}{are_free} on drive {}", size(drive.free), drive.letter))
        .collect();
    if !drives.is_empty() {
        parts.push(listed(&drives));
    }
    if let Some(battery) = status.battery {
        let how = match (battery.charging, battery.plugged_in, battery.lasts_for) {
            (true, ..) => " and charging".to_owned(),
            (_, true, _) => " and plugged in".to_owned(),
            (.., Some(time)) => format!(" and lasts for about {}", duration(time)),
            _ => String::new(),
        };
        parts.push(format!("the battery is at {} percent{how}", battery.percent));
    }
    if let Some(Network { kind: Some(kind), internet: true, .. }) = status.network {
        parts.push(format!("the PC is online over {kind}"));
    }
    parts
}

/// "40 minutes", "3 hours"
fn duration(time: Duration) -> String {
    let minutes = usize::try_from(time.as_secs() / 60).unwrap_or(0);
    if minutes < 90 { count(minutes, "minute", "minutes") } else { count((minutes + 30) / 60, "hour", "hours") }
}

fn what_needs_attention(status: &Status) -> Vec<String> {
    let mut parts: Vec<String> = full_drives(&status.drives).collect();
    if status.memory.is_some_and(|memory| memory.used_percent >= FULL_MEMORY) {
        parts.push("memory is nearly full".to_owned());
    }
    if status.battery.is_some_and(|battery| battery.percent <= LOW_BATTERY && !battery.plugged_in) {
        parts.push("the battery is low and not plugged in".to_owned());
    }
    match status.network {
        Some(Network { kind: None, .. }) => parts.push("there is no connection to the internet".to_owned()),
        Some(Network { kind: Some(kind), internet: false, .. }) => {
            parts.push(format!("the PC is connected over {kind}, but has no internet"));
        }
        _ => {}
    }
    let hot = status.cards.iter().filter_map(|card| card.celsius).fold(0.0, f64::max);
    if hot >= HOT {
        parts.push(format!("the graphics card is hot, at {hot:.0} degrees"));
    }
    if status.running_for >= LONG_AGO {
        parts.push(format!("Windows has not been restarted for {} days", days(status.running_for)));
    }
    parts
}

fn full_drives(drives: &[Drive]) -> impl Iterator<Item = String> {
    drives
        .iter()
        .filter(|drive| drive.is_nearly_full())
        .map(|drive| format!("drive {} has only {} left", drive.letter, size(drive.free)))
}

// What slows the PC.

/// A process at one moment.
#[derive(Clone, Debug, Default)]
pub struct Process {
    pub parent: usize,
    /// When it began. The number of a process can be used again for another one.
    pub born: i64,
    /// The name of its file, such as `chrome.exe`.
    pub file: String,
    /// The time on the processors, in units of 100 ns.
    pub time: i64,
    pub memory: u64,
    /// Everything that it has read and written, in bytes. Windows counts what goes through the network here too.
    pub read_and_written: i64,
}

pub type Processes = HashMap<usize, Process>;

/// What one app has used, with everything that belongs to it.
#[derive(Clone, Debug, PartialEq)]
pub struct Use {
    /// The name that a user knows, or that of the file as long as nobody has looked for a better one.
    pub name: String,
    pub is_named: bool,
    /// One of its processes, to ask for the name.
    pub process: usize,
    /// Of all processors together, as in the Task Manager.
    pub processor_percent: f64,
    pub memory: u64,
    pub bytes_per_second: u64,
}

impl Use {
    fn add(&mut self, other: &Self) {
        self.processor_percent += other.processor_percent;
        self.memory += other.memory;
        self.bytes_per_second += other.bytes_per_second;
    }
}

/// What each program has used between two looks. All its processes count together, because people see one app.
pub fn by_program(before: &Processes, after: &Processes, passed: Duration, processors: usize) -> Vec<Use> {
    let mut all: HashMap<String, Use> = HashMap::new();
    for (&id, process) in after {
        let earlier = before.get(&id).filter(|earlier| earlier.born == process.born);
        // Whoever began in between has done all of it in between.
        let time = process.time - earlier.map_or(0, |earlier| earlier.time);
        let bytes = process.read_and_written - earlier.map_or(0, |earlier| earlier.read_and_written);
        let owner = owner(id, after);
        let file = after.get(&owner).map_or(process.file.as_str(), |owner| owner.file.as_str());
        let part = part_of_windows(file);
        let name = part.unwrap_or(file).to_owned();
        #[expect(clippy::cast_precision_loss, reason = "a few seconds are far below the limit")]
        let share = time.max(0) as f64 * 100.0 / passed.as_nanos().max(1) as f64 / processors.max(1) as f64;
        let milliseconds = u64::try_from(passed.as_millis()).unwrap_or(u64::MAX).max(1);
        let used = Use {
            name: name.clone(),
            is_named: part.is_some(),
            process: owner,
            processor_percent: share * 100.0,
            memory: process.memory,
            bytes_per_second: bytes.max(0).cast_unsigned().saturating_mul(1_000) / milliseconds,
        };
        all.entry(name.to_lowercase()).and_modify(|one| one.add(&used)).or_insert(used);
    }
    all.into_values().collect()
}

/// The process that a user would call the app. The browser part of Windows works for many programs, and its work counts for the one that
/// has started it.
fn owner(id: usize, all: &Processes) -> usize {
    let mut at = id;
    for _ in 0..8 {
        let Some(process) = all.get(&at).filter(|one| one.file.eq_ignore_ascii_case("msedgewebview2.exe")) else {
            break;
        };
        // The number of a parent that has ended can belong to somebody else by now, but nobody is older than his parent.
        match all.get(&process.parent) {
            Some(parent) if parent.born <= process.born => at = process.parent,
            _ => break,
        }
    }
    at
}

/// Parts of Windows with names that say nothing. A normal account may not even ask for the file of most of them.
fn part_of_windows(file: &str) -> Option<&'static str> {
    Some(match file.to_ascii_lowercase().as_str() {
        "system" | "registry" | "secure system" | "csrss.exe" | "smss.exe" | "wininit.exe" | "services.exe"
        | "lsass.exe" | "lsaiso.exe" | "winlogon.exe" | "fontdrvhost.exe" | "svchost.exe" | "sihost.exe"
        | "taskhostw.exe" | "wmiprvse.exe" | "dllhost.exe" | "conhost.exe" | "ctfmon.exe" | "runtimebroker.exe" => {
            "Windows"
        }
        "memory compression" => "Windows (compressed memory)",
        "dwm.exe" => "Windows (drawing the desktop)",
        "audiodg.exe" => "Windows (sound)",
        "searchindexer.exe" | "searchprotocolhost.exe" | "searchfilterhost.exe" => "Windows Search",
        "msmpeng.exe" | "nissrv.exe" | "mpdefendercoreservice.exe" => "Windows Security (virus scan)",
        "tiworker.exe" | "trustedinstaller.exe" | "mousocoreworker.exe" | "usoclient.exe" => "Windows Update",
        "vmmem" | "vmmemwsl" => "Virtual machines (WSL)",
        "explorer.exe" => "File Explorer and the taskbar",
        _ => return None,
    })
}

/// A file without `.exe`.
pub fn without_ending(file: &str) -> &str {
    let at = file.len().saturating_sub(4);
    if file.get(at..).is_some_and(|ending| ending.eq_ignore_ascii_case(".exe")) { &file[..at] } else { file }
}

/// More than this nobody wants to hear.
const MOST: usize = 5;
/// Below this, it is not worth a word: percent of the processors, bytes of memory, and bytes in a second.
const SOME_WORK: f64 = 1.0;
const SOME_MEMORY: u64 = 100 << 20;
const SOME_TRAFFIC: u64 = 1 << 20;

/// The first ones by work, by memory, and by what they read and write.
fn tops(uses: &[Use]) -> [Vec<&Use>; 3] {
    let top = |counts: fn(&Use) -> bool, order: fn(&Use, &Use) -> Ordering| {
        let mut all: Vec<&Use> = uses.iter().filter(|one| counts(one)).collect();
        all.sort_by(|a, b| order(b, a));
        all.truncate(MOST);
        all
    };
    [
        top(|one| one.processor_percent >= SOME_WORK, |a, b| a.processor_percent.total_cmp(&b.processor_percent)),
        top(|one| one.memory >= SOME_MEMORY, |a, b| a.memory.cmp(&b.memory)),
        top(|one| one.bytes_per_second >= SOME_TRAFFIC, |a, b| a.bytes_per_second.cmp(&b.bytes_per_second)),
    ]
}

/// Those that are worth a word. Only they need a name for people, because looking for one takes time.
pub fn busiest(uses: &[Use]) -> Vec<Use> {
    let mut all: Vec<Use> = Vec::new();
    for one in tops(uses).into_iter().flatten() {
        if !all.contains(one) {
            all.push(one.clone());
        }
    }
    all
}

/// Two programs can belong to the same app, and then they have the same name.
pub fn joined_by_name(uses: Vec<Use>) -> Vec<Use> {
    let mut all: Vec<Use> = Vec::new();
    for one in uses {
        match all.iter_mut().find(|other| other.name == one.name) {
            Some(other) => other.add(&one),
            None => all.push(one),
        }
    }
    all
}

/// What the PC has done in a few seconds.
#[derive(Clone, Debug, Default)]
pub struct Load {
    pub processor_percent: Option<u8>,
    pub memory: Option<Memory>,
    pub disk_busy_percent: Option<u8>,
    pub apps: Vec<Use>,
    /// What starts together with Windows.
    pub starters: Vec<String>,
    pub drives: Vec<Drive>,
}

const BUSY_PROCESSOR: u8 = 70;
const BUSY_MEMORY: u8 = 85;
const BUSY_DISK: u8 = 80;
const MANY_STARTERS: usize = 10;
const MOST_NAMES: usize = 20;

/// Action 34: what slows the PC, and which apps use the most.
pub fn slow(load: &Load) -> ActionResult {
    let [work, memory, traffic] = tops(&load.apps);
    let summary = match reasons(load, &work, &memory, &traffic) {
        reasons if reasons.is_empty() => nothing_special(load, &memory),
        reasons => reasons.join(" "),
    };
    let list = |all: &[&Use], what: &str, value: fn(&Use) -> f64| {
        all.iter().map(|one| json!({ "name": one.name, what: tenths(value(one)) })).collect::<Vec<_>>()
    };
    #[expect(clippy::cast_precision_loss, reason = "a tenth of a megabyte is exact enough")]
    let megabytes = |one: &Use| one.bytes_per_second as f64 / f64::from(1 << 20);
    done(summary)
        .with("processor_percent", load.processor_percent)
        .with("memory_percent", load.memory.map(|memory| memory.used_percent))
        .with("disk_busy_percent", load.disk_busy_percent)
        .with("most_processor", list(&work, "percent", |one| one.processor_percent))
        .with("most_memory", list(&memory, "gb", |one| gigabytes(one.memory)))
        .with("most_reading_and_writing", list(&traffic, "mb_per_second", megabytes))
        .with("startup_apps", load.starters.len())
        .with("startup_names", load.starters.iter().take(MOST_NAMES).map(|name| short(name)).collect::<Vec<_>>())
        .with("drives", load.drives.iter().map(drive).collect::<Vec<_>>())
}

fn reasons(load: &Load, work: &[&Use], memory: &[&Use], traffic: &[&Use]) -> Vec<String> {
    let mut reasons = Vec::new();
    if let Some(percent) = load.processor_percent.filter(|percent| *percent >= BUSY_PROCESSOR) {
        let who = work.first().map(|one| format!(". {} uses the most, {:.0} percent", one.name, one.processor_percent));
        reasons.push(format!("The processor is busy, at {percent} percent{}.", who.unwrap_or_default()));
    }
    if let Some(percent) = load.memory.map(|memory| memory.used_percent).filter(|percent| *percent >= BUSY_MEMORY) {
        let who = memory.first().map(|one| format!(". {} uses the most, {}", one.name, size(one.memory)));
        reasons.push(format!("Memory is nearly full, at {percent} percent{}.", who.unwrap_or_default()));
    }
    if let Some(percent) = load.disk_busy_percent.filter(|percent| *percent >= BUSY_DISK) {
        let who = traffic.first().map(|one| format!(". {} reads and writes the most", one.name));
        reasons.push(format!("The disk is busy, at {percent} percent{}.", who.unwrap_or_default()));
    }
    reasons.extend(full_drives(&load.drives).map(|drive| sentence(&drive)));
    if load.starters.len() >= MANY_STARTERS {
        reasons.push(format!("{} apps start together with Windows.", load.starters.len()));
    }
    reasons
}

fn nothing_special(load: &Load, memory: &[&Use]) -> String {
    let processor = load.processor_percent.map(|percent| format!("the processor is at {percent} percent"));
    let used = load.memory.map(|memory| format!("memory is at {} percent", memory.used_percent));
    let values: Vec<String> = processor.into_iter().chain(used).collect();
    let who = memory.first().map(|one| format!(" {} uses the most memory, {}.", one.name, size(one.memory)));
    let values = if values.is_empty() { String::new() } else { format!(": {}", listed(&values)) };
    format!("Nothing stands out that slows the PC right now{values}.{}", who.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1 << 30;

    fn laptop() -> Status {
        Status {
            processor_percent: Some(12),
            memory: Some(Memory { used_percent: 63, total: 16 * GB, free: 6 * GB }),
            drives: vec![Drive { letter: 'C', total: 476 * GB, free: 120 * GB }],
            battery: Some(Battery { percent: 80, plugged_in: true, charging: true, lasts_for: None }),
            network: Some(Network { kind: Some("Wi-Fi"), bars: Some(4), internet: true }),
            running_for: Duration::from_secs(5 * 3_600),
            signed_in_for: Some(Duration::from_secs(5_400)),
            cards: vec![Card { name: "GeForce".into(), load_percent: Some(3), celsius: Some(45.04) }],
        }
    }

    #[test]
    fn a_healthy_pc_in_one_sentence() {
        let result = status(&laptop());
        assert_eq!(
            result.summary,
            "The processor is at 12 percent and memory at 63 percent, 120 GB are free on drive C, the battery is at 80 percent and \
             charging, and the PC is online over Wi-Fi. Nothing needs attention."
        );
        assert_eq!(result.data["memory"], json!({ "used_percent": 63, "free_gb": 6.0, "total_gb": 16.0 }));
        assert_eq!(result.data["drives"], json!([{ "drive": "C", "free_gb": 120.0, "total_gb": 476.0 }]));
        assert_eq!(result.data["graphics_cards"][0]["celsius"], 45.0);
        assert_eq!((&result.data["running_hours"], &result.data["signed_in_hours"]), (&json!(5.0), &json!(1.5)));
    }

    #[test]
    fn what_needs_attention_is_said() {
        let result = status(&Status {
            memory: Some(Memory { used_percent: 94, total: 8 * GB, free: GB / 2 }),
            drives: vec![
                Drive { letter: 'C', total: 238 * GB, free: 3 * GB + GB / 2 },
                Drive { letter: 'D', total: 1_863 * GB, free: 1_500 * GB },
                // Full by design.
                Drive { letter: 'E', total: 12 * GB, free: GB },
            ],
            battery: Some(Battery {
                percent: 9,
                plugged_in: false,
                charging: false,
                lasts_for: Some(Duration::from_secs(1_500)),
            }),
            network: Some(Network { kind: None, bars: None, internet: false }),
            running_for: Duration::from_secs(43 * 86_400),
            cards: vec![Card { name: "GeForce".into(), load_percent: None, celsius: Some(91.0) }],
            ..laptop()
        });
        assert_eq!(
            result.summary,
            "The processor is at 12 percent and memory at 94 percent, 3.5 GB are free on drive C, 1.5 TB on drive D and 1 GB on drive E, \
             and the battery is at 9 percent and lasts for about 25 minutes. Drive C has only 3.5 GB left, memory is nearly full, the \
             battery is low and not plugged in, there is no connection to the internet, the graphics card is hot, at 91 degrees, and \
             Windows has not been restarted for 43 days."
        );
        assert!(result.ok);
    }

    #[test]
    fn what_the_pc_does_not_tell_is_left_out() {
        let result = status(&Status::default());
        assert_eq!(result.summary, "Nothing needs attention.");
        assert!(result.data["battery"].is_null() && result.data["processor_percent"].is_null());
    }

    #[test]
    fn the_load_of_a_processor_and_of_graphics_cards() {
        assert_eq!(processor_load((100, 400), (175, 500)), Some(25));
        assert_eq!(processor_load((100, 400), (100, 400)), None);
        assert_eq!(processor_load((100, 400), (50, 500)), None);
        let of = |engine: &str, value: f64| (format!("pid_4711_luid_0x00000000_0x0000C7D5_phys_0_eng_{engine}"), value);
        let values = [
            of("0_engtype_3D", 30.0),
            of("0_engtype_3D", 25.4),
            of("3_engtype_VideoDecode", 40.0),
            ("pid_1_luid_0x00000001_0x00000002_phys_0_eng_0_engtype_3D".to_owned(), 250.0),
            ("nonsense".to_owned(), 99.0),
        ];
        assert_eq!(busiest_engines(&values), HashMap::from([((0, 0xC7D5), 55), ((1, 2), 100)]));
    }

    fn process(parent: usize, born: i64, file: &str, seconds: i64, memory: u64) -> Process {
        Process { parent, born, file: file.into(), time: seconds * 10_000_000, memory, read_and_written: seconds << 20 }
    }

    #[test]
    fn all_processes_of_an_app_count_together() {
        let before = Processes::from([
            (10, process(1, 5, "chrome.exe", 100, 0)),
            (11, process(10, 6, "chrome.exe", 50, 0)),
            (20, process(1, 7, "mail.exe", 9, 0)),
            // This number belongs to another process afterwards.
            (30, process(1, 8, "old.exe", 500, 0)),
        ]);
        let after = Processes::from([
            (10, process(1, 5, "chrome.exe", 104, GB)),
            (11, process(10, 6, "chrome.exe", 52, GB)),
            (20, process(1, 7, "mail.exe", 9, GB)),
            (21, process(20, 9, "msedgewebview2.exe", 1, GB)),
            (22, process(21, 9, "MSEdgeWebView2.exe", 1, GB)),
            (30, process(1, 99, "new.exe", 1, 0)),
            (40, process(1, 1, "svchost.exe", 1, 0)),
            (41, process(1, 1, "csrss.exe", 1, 0)),
        ]);
        let uses = by_program(&before, &after, Duration::from_secs(4), 2);
        let of = |name: &str| uses.iter().find(|one| one.name == name).cloned().expect(name);
        assert_eq!((of("chrome.exe").processor_percent.round(), of("chrome.exe").memory), (75.0, 2 * GB));
        // The browser part of Windows works for the mail program.
        assert_eq!(
            (of("mail.exe").processor_percent.round(), of("mail.exe").memory, of("mail.exe").process),
            (25.0, 3 * GB, 20)
        );
        assert_eq!(of("new.exe").processor_percent.round(), 13.0);
        assert!(of("Windows").is_named && !of("chrome.exe").is_named);
        assert_eq!((uses.len(), of("chrome.exe").bytes_per_second), (4, 6 * (1 << 20) / 4));
    }

    fn used(name: &str, processor_percent: f64, memory: u64, bytes_per_second: u64) -> Use {
        Use { name: name.into(), is_named: true, process: 1, processor_percent, memory, bytes_per_second }
    }

    #[test]
    fn a_slow_pc_has_reasons() {
        let load = Load {
            processor_percent: Some(85),
            memory: Some(Memory { used_percent: 91, total: 8 * GB, free: GB }),
            disk_busy_percent: Some(97),
            apps: vec![
                used("Google Chrome", 52.4, 4 * GB + GB / 5, 0),
                used("Windows Update", 11.0, GB, 35 << 20),
                used("Notes", 0.1, 5 << 20, 10),
            ],
            starters: (0..12).map(|number| format!("App {number}")).collect(),
            drives: vec![Drive { letter: 'C', total: 238 * GB, free: 3 * GB }],
        };
        let result = slow(&load);
        assert_eq!(
            result.summary,
            "The processor is busy, at 85 percent. Google Chrome uses the most, 52 percent. Memory is nearly full, at 91 percent. \
             Google Chrome uses the most, 4.2 GB. The disk is busy, at 97 percent. Windows Update reads and writes the most. \
             Drive C has only 3 GB left. 12 apps start together with Windows."
        );
        assert_eq!(result.data["most_processor"][0], json!({ "name": "Google Chrome", "percent": 52.4 }));
        assert_eq!(result.data["most_memory"][1], json!({ "name": "Windows Update", "gb": 1.0 }));
        assert_eq!(
            result.data["most_reading_and_writing"],
            json!([{ "name": "Windows Update", "mb_per_second": 35.0 }])
        );
        assert_eq!(
            (&result.data["startup_apps"], result.data["most_processor"].as_array().map(Vec::len)),
            (&12.into(), Some(2))
        );
    }

    #[test]
    fn a_quick_pc_has_none() {
        let load = Load {
            processor_percent: Some(12),
            memory: Some(Memory { used_percent: 55, total: 8 * GB, free: 3 * GB }),
            apps: vec![used("Google Chrome", 2.0, GB, 0)],
            ..Load::default()
        };
        assert_eq!(
            slow(&load).summary,
            "Nothing stands out that slows the PC right now: the processor is at 12 percent and memory is at 55 percent. Google Chrome \
             uses the most memory, 1 GB."
        );
        assert_eq!(slow(&Load::default()).summary, "Nothing stands out that slows the PC right now.");
    }

    #[test]
    fn only_a_few_need_a_name() {
        let many: Vec<Use> = (0..50).map(|number| used(&format!("p{number}"), f64::from(number), 0, 0)).collect();
        let busiest = busiest(&many);
        assert_eq!(
            busiest.iter().map(|one| one.name.as_str()).collect::<Vec<_>>(),
            ["p49", "p48", "p47", "p46", "p45"]
        );
        let joined = joined_by_name(vec![used("A", 1.0, 1, 1), used("B", 1.0, 1, 1), used("A", 2.0, 2, 2)]);
        assert_eq!(joined, [used("A", 3.0, 3, 3), used("B", 1.0, 1, 1)]);
        assert_eq!((without_ending("Code.EXE"), without_ending("vmmem"), without_ending("é")), ("Code", "vmmem", "é"));
    }
}
