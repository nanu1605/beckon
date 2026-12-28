//! Action 8, `system.bluetooth`.

use std::{thread::sleep, time::Duration};

use beckon_core::act::results::{done, not};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState},
    Win32::System::{
        SystemInformation::{IMAGE_FILE_MACHINE, IMAGE_FILE_MACHINE_ARM64},
        Threading::{GetCurrentProcess, IsWow64Process2},
    },
    core::Result,
};

use super::finished;
use crate::{
    apps::{let_others_come_forward, run},
    shell::with_shell,
};

const LIMIT: Duration = Duration::from_secs(3);

/// Every Bluetooth adapter of this PC.
fn adapters() -> Result<Vec<Radio>> {
    let all = finished(Radio::GetRadiosAsync()?, LIMIT)?;
    Ok(all.into_iter().filter(|radio| radio.Kind() == Ok(RadioKind::Bluetooth)).collect())
}

/// Whether this app, which is made for processors of Intel and AMD, runs on one like those in phones. Windows helps it there, but keeps
/// its radios from it: only programs that are made for this processor see them.
fn is_on_another_processor() -> bool {
    let (mut ours, mut theirs) = (IMAGE_FILE_MACHINE::default(), IMAGE_FILE_MACHINE::default());
    // SAFETY: the handle stands for this process and need not be closed. Windows writes only into the two numbers.
    let asked = unsafe { IsWow64Process2(GetCurrentProcess(), &raw mut ours, Some(&raw mut theirs)) };
    cfg!(target_arch = "x86_64") && asked.is_ok() && theirs == IMAGE_FILE_MACHINE_ARM64
}

/// What came of one adapter.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Answer {
    Switched,
    /// The switch "Let apps control device radios" in the settings of Windows is off.
    Forbidden,
    /// A switch on the PC, its firmware or a rule of a company holds it.
    Held,
}

fn switch(radio: &Radio, wanted: RadioState) -> Result<Answer> {
    if radio.State()? == wanted {
        return Ok(Answer::Switched);
    }
    // No error comes when Windows refuses, only a word that says so.
    match finished(radio.SetStateAsync(wanted)?, LIMIT)? {
        RadioAccessStatus::Allowed => {}
        RadioAccessStatus::DeniedByUser => return Ok(Answer::Forbidden),
        _ => return Ok(Answer::Held),
    }
    // "Allowed" only means that the wish has arrived.
    for _ in 0..30 {
        if radio.State()? == wanted {
            return Ok(Answer::Switched);
        }
        sleep(Duration::from_millis(100));
    }
    Ok(Answer::Held)
}

pub fn set(on: bool) -> ActionResult {
    let (wanted, word) = if on { (RadioState::On, "on") } else { (RadioState::Off, "off") };
    let adapters = adapters().unwrap_or_default();
    if adapters.is_empty() {
        if is_on_another_processor() {
            return by_hand(
                "ms-settings:bluetooth",
                "On a PC with this processor, only the user can switch Bluetooth.",
            );
        }
        let why = "Windows shows no Bluetooth on this PC. It may be switched off in the firmware, or with a key on the keyboard.";
        return not(ResultCode::NotFound, why);
    }
    // Windows wants to be asked first. On some PCs the question itself fails on a thread like this one, although the switching works.
    // So its answer is not taken as a no.
    if let Ok(question) = Radio::RequestAccessAsync() {
        let _ = finished(question, Duration::from_secs(1));
    }
    let answers: Vec<Answer> = adapters.iter().map(|radio| switch(radio, wanted).unwrap_or(Answer::Held)).collect();
    if answers.iter().all(|answer| *answer == Answer::Switched) {
        done(format!("Bluetooth is {word}."))
    } else if answers.contains(&Answer::Forbidden) {
        by_hand("ms-settings:privacy-radios", "Windows does not let apps switch Bluetooth on this PC.")
    } else {
        by_hand("ms-settings:bluetooth", &format!("Windows has not switched Bluetooth {word}."))
    }
}

/// The way that is left: the page in the settings of Windows where the user finds the switch.
fn by_hand(page: &'static str, why: &str) -> ActionResult {
    let open = move || {
        let_others_come_forward();
        run(page, None).is_ok()
    };
    let is_open = with_shell(Duration::from_secs(3), open) == Some(true);
    let how = if is_open {
        "The page for it is open in the settings now."
    } else {
        "The user finds it in the settings of Windows."
    };
    not(ResultCode::NotSupported, format!("{why} {how}"))
}
