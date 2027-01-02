//! Action 33, `pc.status`. Whatever this PC does not tell is left out, never guessed.

use std::{collections::HashMap, thread::sleep, time::Duration};

use beckon_core::act::when::{from_unix, to_unix};
use beckon_protocol::protocol::ActionResult;
use serde::Serialize;
use windows::{
    Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation},
    Wdk::Graphics::Direct3D::{
        D3DKMT_ADAPTER_PERFDATA, D3DKMT_CLOSEADAPTER, D3DKMT_OPENADAPTERFROMLUID, D3DKMT_QUERYADAPTERINFO,
        D3DKMTCloseAdapter, D3DKMTOpenAdapterFromLuid, D3DKMTQueryAdapterInfo, KMTQAITYPE_ADAPTERPERFDATA,
    },
    Win32::{
        Foundation::{ERROR_SUCCESS, FILETIME, LUID},
        Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIFactory1},
        Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives},
        System::{
            Performance::{
                PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
                PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA, PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
                PdhGetFormattedCounterArrayW, PdhOpenQueryW,
            },
            Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
            RemoteDesktop::{
                WTS_CURRENT_SESSION, WTSFreeMemory, WTSINFOW, WTSQuerySessionInformationW, WTSSessionInfo,
            },
            SystemInformation::{GetSystemWindowsDirectoryW, GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::GetSystemTimes,
            WindowsProgramming::DRIVE_FIXED,
        },
    },
    core::{HSTRING, PCWSTR, PWSTR, w},
};

use super::now;
use crate::{
    health::{self, Battery, Card, CardNumber, Drive, Memory, Network, Status, busiest_engines, processor_load},
    readings::whole,
    shell::{size, until_zero},
};

/// Takes a second, because a load is a use over time.
pub fn read() -> ActionResult {
    let (before, engines) = (processor_times(), Counter::open(w!(r"\GPU Engine(*)\Utilization Percentage")));
    sleep(Duration::from_secs(1));
    let loads = engines.map(|engines| busiest_engines(&engines.values())).unwrap_or_default();
    // SAFETY: the call takes nothing and returns a number.
    let running_for = Duration::from_millis(unsafe { GetTickCount64() });
    health::status(&Status {
        processor_percent: before.zip(processor_times()).and_then(|(before, after)| processor_load(before, after)),
        memory: memory(),
        drives: drives(),
        battery: battery(),
        network: network(),
        running_for,
        signed_in_for: signed_in_for(),
        cards: cards(&loads),
    })
}

// Processor and memory.

/// How long all processors together did nothing, and how long they did anything, both in units of 100 ns.
pub fn processor_times() -> Option<(u64, u64)> {
    let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: Windows writes only into the three places.
    unsafe { GetSystemTimes(Some(&raw mut idle), Some(&raw mut kernel), Some(&raw mut user)) }.ok()?;
    let number = |time: FILETIME| whole(time.dwLowDateTime, time.dwHighDateTime);
    // The time of the kernel holds the time in which nothing is done.
    Some((number(idle), number(kernel) + number(user)))
}

pub fn memory() -> Option<Memory> {
    let mut memory = MEMORYSTATUSEX { dwLength: size::<MEMORYSTATUSEX>(), ..Default::default() };
    // SAFETY: Windows writes only into the structure, whose size it is told.
    unsafe { GlobalMemoryStatusEx(&raw mut memory) }.ok()?;
    Some(Memory {
        used_percent: u8::try_from(memory.dwMemoryLoad).unwrap_or(100),
        total: memory.ullTotalPhys,
        free: memory.ullAvailPhys,
    })
}

// Drives and battery.

/// For the page Talk, which asks every few seconds (spec 16.1). So nothing here may take time, as a load of the processor would.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Meters {
    battery: Option<Charge>,
    /// How much of the memory is in use, in percent.
    memory: Option<u8>,
    /// The drive of Windows.
    disk: Option<Filled>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
struct Charge {
    percent: u8,
    charging: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Filled {
    pub name: String,
    pub percent: u8,
}

pub fn meters() -> Meters {
    Meters {
        // On the mains, it does not run empty, whether it is being charged or full already.
        battery: battery().map(|Battery { percent, plugged_in, .. }| Charge { percent, charging: plugged_in }),
        memory: memory().map(|memory| memory.used_percent),
        disk: drive_of_windows(),
    }
}

impl Meters {
    pub fn disk(&self) -> Option<&Filled> {
        self.disk.as_ref()
    }
}

fn drive_of_windows() -> Option<Filled> {
    let mut folder = [0; 260];
    // SAFETY: Windows writes no more than there is room for.
    unsafe { GetSystemWindowsDirectoryW(Some(&mut folder)) };
    let letter = until_zero(&folder).chars().next().filter(char::is_ascii_alphabetic)?;
    let Drive { total, free, .. } = drive(letter)?;
    let free = u128::from(free.min(total)) * 100 / u128::from(total.max(1));
    Some(Filled { name: format!("{letter}:"), percent: 100 - u8::try_from(free).unwrap_or(100) })
}

pub fn drives() -> Vec<Drive> {
    // SAFETY: the call takes nothing and returns a number, with one bit for each letter.
    let there = unsafe { GetLogicalDrives() };
    let letters = ('A'..='Z').enumerate().filter(|(number, _)| there >> number & 1 == 1).map(|(_, letter)| letter);
    letters.filter_map(drive).collect()
}

/// Only drives that stay in the PC, and never one of the network, which could keep this waiting. One that is locked by BitLocker says
/// nothing, and is left out.
fn drive(letter: char) -> Option<Drive> {
    let root = HSTRING::from(format!(r"{letter}:\"));
    let (mut free, mut total) = (0, 0);
    // SAFETY: the text lives until the calls return, and Windows writes only into the two numbers.
    unsafe {
        if GetDriveTypeW(&root) != DRIVE_FIXED {
            return None;
        }
        GetDiskFreeSpaceExW(&root, Some(&raw mut free), Some(&raw mut total), None).ok()?;
    }
    Some(Drive { letter, total, free })
}

fn battery() -> Option<Battery> {
    let mut power = SYSTEM_POWER_STATUS::default();
    // SAFETY: Windows writes only into the structure.
    unsafe { GetSystemPowerStatus(&raw mut power) }.ok()?;
    // 128 means that there is no battery, and 255 that nothing is known about it.
    let is_there = power.BatteryFlag & 128 == 0 && power.BatteryLifePercent <= 100;
    is_there.then(|| Battery {
        percent: power.BatteryLifePercent,
        plugged_in: power.ACLineStatus == 1,
        charging: power.BatteryFlag & 8 != 0,
        lasts_for: (power.BatteryLifeTime != u32::MAX).then(|| Duration::from_secs(power.BatteryLifeTime.into())),
    })
}

// Network.

/// How the PC gets to the internet. The name of the network is left out, because nobody needs it to know how the PC is doing.
fn network() -> Option<Network> {
    let profile = match NetworkInformation::GetInternetConnectionProfile() {
        Ok(profile) => profile,
        // Without a way to the internet, this is an error, but not one of Windows.
        Err(error) if error.code().is_ok() => return Some(Network { kind: None, bars: None, internet: false }),
        Err(_) => return None,
    };
    let is_wireless = profile.IsWlanConnectionProfile().unwrap_or(false);
    let is_mobile = profile.IsWwanConnectionProfile().unwrap_or(false);
    // 6 is a cable. Everything else is most likely a VPN, whose own way is not known here.
    let is_cable = profile.NetworkAdapter().and_then(|adapter| adapter.IanaInterfaceType()) == Ok(6);
    let kind = match (is_wireless, is_mobile, is_cable) {
        (true, ..) => "Wi-Fi",
        (_, true, _) => "the mobile network",
        (.., true) => "a cable",
        _ => "another connection",
    };
    Some(Network {
        kind: Some(kind),
        bars: profile.GetSignalBars().and_then(|bars| bars.Value()).ok(),
        internet: profile.GetNetworkConnectivityLevel() == Ok(NetworkConnectivityLevel::InternetAccess),
    })
}

fn signed_in_for() -> Option<Duration> {
    let (mut data, mut bytes) = (PWSTR::null(), 0);
    // SAFETY: Windows makes the data, says how long it is, and gets it back.
    let since = unsafe {
        let session = WTS_CURRENT_SESSION;
        WTSQuerySessionInformationW(None, session, WTSSessionInfo, &raw mut data, &raw mut bytes).ok()?;
        let info = (bytes >= size::<WTSINFOW>()).then(|| data.0.cast::<WTSINFOW>().read_unaligned());
        WTSFreeMemory(data.0.cast());
        info?.LogonTime
    };
    // 0 stands for "not known", and lies before the time from which others count.
    let since = Some(since).filter(|since| *since > from_unix(0))?;
    u64::try_from(to_unix(now()) - to_unix(since)).ok().map(Duration::from_secs)
}

// Counters of Windows, by their English names, which work in every language.

pub struct Counter {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl Counter {
    /// Begins to count. Any user who is signed in at the PC may do that.
    pub fn open(path: PCWSTR) -> Option<Self> {
        let mut query = PDH_HQUERY::default();
        // SAFETY: Windows writes only into the handle, which is closed when this goes.
        if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &raw mut query) } != ERROR_SUCCESS.0 {
            return None;
        }
        let mut this = Self { query, counter: PDH_HCOUNTER::default() };
        // SAFETY: as above, and the path is a text in this program.
        let is_ready = unsafe {
            PdhAddEnglishCounterW(this.query, path, 0, &raw mut this.counter) == ERROR_SUCCESS.0
                && PdhCollectQueryData(this.query) == ERROR_SUCCESS.0
        };
        is_ready.then_some(this)
    }

    /// What was counted since the beginning, each with its name.
    pub fn values(&self) -> Vec<(String, f64)> {
        let (mut bytes, mut count) = (0, 0);
        let (format, counter) = (PDH_FMT_DOUBLE, self.counter);
        // SAFETY: the first call only asks for the size, and the second one writes no more than that. The names stand in the same
        // memory, which begins where a number of 64 bits may begin, as the structure wants it.
        unsafe {
            if PdhCollectQueryData(self.query) != ERROR_SUCCESS.0 {
                return Vec::new();
            }
            if PdhGetFormattedCounterArrayW(counter, format, &raw mut bytes, &raw mut count, None) != PDH_MORE_DATA {
                return Vec::new();
            }
            let mut memory = vec![0_u64; (bytes as usize).div_ceil(8)];
            let items = memory.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
            let result = PdhGetFormattedCounterArrayW(counter, format, &raw mut bytes, &raw mut count, Some(items));
            if result != ERROR_SUCCESS.0 {
                return Vec::new();
            }
            let good = [PDH_CSTATUS_VALID_DATA, PDH_CSTATUS_NEW_DATA];
            let items = std::slice::from_raw_parts(items, count as usize);
            let items = items.iter().filter(|item| good.contains(&item.FmtValue.CStatus));
            items
                .map(|item| (item.szName.to_string().unwrap_or_default(), item.FmtValue.Anonymous.doubleValue))
                .collect()
        }
    }
}

impl Drop for Counter {
    fn drop(&mut self) {
        // SAFETY: the query was opened above, and closing it closes its counters.
        unsafe { PdhCloseQuery(self.query) };
    }
}

// Graphics cards.

fn cards(loads: &HashMap<CardNumber, u8>) -> Vec<Card> {
    let mut cards: Vec<(CardNumber, Card)> = Vec::new();
    // SAFETY: the calls make objects of Windows that free themselves, and return a description by value.
    unsafe {
        let Ok(all) = CreateDXGIFactory1::<IDXGIFactory1>() else { return Vec::new() };
        let found = (0..).map_while(|number| all.EnumAdapters1(number).ok()).filter_map(|card| card.GetDesc1().ok());
        // Windows itself appears as a card that draws with the processor.
        for about in found.filter(|about| about.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0.cast_unsigned() == 0) {
            let number = (about.AdapterLuid.HighPart, about.AdapterLuid.LowPart);
            // A card with several screens can appear more than once.
            if cards.iter().all(|(known, _)| *known != number) {
                let (name, celsius) = (until_zero(&about.Description), temperature(about.AdapterLuid));
                cards.push((number, Card { name, load_percent: loads.get(&number).copied(), celsius }));
            }
        }
    }
    cards.into_iter().map(|(_, card)| card).collect()
}

/// What the driver of the card says, for every maker in the same way. The Task Manager asks like this too. Built-in cards often say 0,
/// which means that they don't tell.
fn temperature(card: LUID) -> Option<f64> {
    let mut open = D3DKMT_OPENADAPTERFROMLUID { AdapterLuid: card, ..Default::default() };
    let mut about = D3DKMT_ADAPTER_PERFDATA::default();
    // SAFETY: Windows writes only into the two structures, whose size it is told, and the handle is closed again.
    let has_answered = unsafe {
        D3DKMTOpenAdapterFromLuid(&raw mut open).ok().ok()?;
        let mut question = D3DKMT_QUERYADAPTERINFO {
            hAdapter: open.hAdapter,
            Type: KMTQAITYPE_ADAPTERPERFDATA,
            pPrivateDriverData: (&raw mut about).cast(),
            PrivateDriverDataSize: size::<D3DKMT_ADAPTER_PERFDATA>(),
        };
        let has_answered = D3DKMTQueryAdapterInfo(&raw mut question).is_ok();
        let _ = D3DKMTCloseAdapter(&D3DKMT_CLOSEADAPTER { hAdapter: open.hAdapter });
        has_answered
    };
    // In tenths of a degree. Beyond 150 degrees, no card would say anything any more.
    (has_answered && (1..=1_500).contains(&about.Temperature)).then(|| f64::from(about.Temperature) / 10.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pc_has_a_processor_memory_and_a_drive() {
        let (before, after) = (processor_times().unwrap(), processor_times().unwrap());
        assert!(before.0 <= after.0 && before.1 <= after.1 && before.0 <= before.1);
        assert!(memory().is_some_and(|memory| memory.free > 0 && memory.free <= memory.total));
        assert!(drives().iter().any(|drive| drive.letter == 'C' && drive.free <= drive.total));
        let idle = Counter::open(w!(r"\PhysicalDisk(*)\% Idle Time")).expect("Windows counts");
        sleep(Duration::from_millis(200));
        assert!(idle.values().iter().any(|(name, _)| name == "_Total"));
    }
}
