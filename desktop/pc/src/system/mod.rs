//! Sound, screen and power (actions 5 to 11), and how the PC is doing (33 and 34).
//!
//! Drivers, monitors and services of Windows can keep a call for ever, so each of these runs on a thread of its own, and here stands
//! how long it may take. "Yes" from Windows mostly means only that it has heard the wish. So each of them looks again before it says
//! that something is done. The sentences stand in `readings` and `health`.

mod bluetooth;
mod brightness;
mod clock;
mod media;
mod power;
mod slow;
mod startup;
mod status;
#[cfg(test)]
mod tests;
mod volume;
pub mod with_windows;

use std::time::Duration;

use beckon_core::act::results::{Or, not};
use beckon_protocol::{
    actions::{
        SystemBluetoothParameters, SystemBluetoothParametersState as Switch, SystemBrightnessParameters,
        SystemMediaParameters, SystemVolumeParameters,
    },
    protocol::{ActionResult, ResultCode},
};
use tokio::{runtime, time::timeout};
use windows::{Win32::Foundation::ERROR_TIMEOUT, core::Result};

pub use self::{
    clock::{now, offset, time_zone},
    status::{Meters, meters},
};
use crate::{
    readings::{VolumeWish, Wish},
    shell::{with_com, with_shell},
};

pub fn volume(wish: &SystemVolumeParameters) -> ActionResult {
    let Some(wish) = VolumeWish::of(wish.level, wish.change, wish.mute) else {
        return not(
            ResultCode::Failed,
            "It is not clear how loud it shall be. Give exactly one of level, change and mute.",
        );
    };
    with_com(Duration::from_secs(4), move || volume::set(wish)).unwrap_or_else(|| silent("the volume has changed"))
}

pub fn media(wish: &SystemMediaParameters) -> ActionResult {
    let command = wish.command;
    with_com(Duration::from_secs(12), move || media::control(command))
        .unwrap_or_else(|| silent("the player has heard it"))
}

/// Whether something begins to play within this time that did not play before.
pub fn plays_soon(within: Duration) -> bool {
    with_com(within + Duration::from_secs(4), move || media::begins(within)).unwrap_or(false)
}

pub fn brightness(wish: &SystemBrightnessParameters) -> ActionResult {
    let Some(wish) = Wish::of(wish.level, wish.change) else {
        return not(ResultCode::Failed, "It is not clear how bright it shall be. Give either level or change.");
    };
    with_com(Duration::from_secs(10), move || brightness::set(wish))
        .unwrap_or_else(|| silent("the brightness has changed"))
}

pub fn bluetooth(wish: &SystemBluetoothParameters) -> ActionResult {
    let on = wish.state == Switch::On;
    with_com(Duration::from_secs(15), move || bluetooth::set(on)).unwrap_or_else(|| silent("Bluetooth was switched"))
}

pub fn lock() -> ActionResult {
    with_com(Duration::from_secs(4), power::lock).unwrap_or_else(|| silent("the PC is locked"))
}

pub fn can_sleep() -> Or<()> {
    with_com(Duration::from_secs(4), power::can_sleep).unwrap_or_else(|| Err(silent("this PC can sleep")))
}

pub fn sleep() -> ActionResult {
    power::sleep().unwrap_or_else(|| silent("the PC has slept"))
}

pub fn shut_down(restart: bool) -> ActionResult {
    with_com(Duration::from_secs(90), move || power::shut_down(restart))
        .unwrap_or_else(|| silent("the PC is shutting down"))
}

pub fn status() -> ActionResult {
    with_com(Duration::from_secs(10), status::read)
        .unwrap_or_else(|| not(ResultCode::Timeout, "Windows has not said in time how the PC is doing."))
}

/// Looks for three seconds. The names of the apps come from the shell, which wants a thread of its own kind.
pub fn slow() -> ActionResult {
    with_shell(Duration::from_secs(10), slow::look)
        .flatten()
        .unwrap_or_else(|| not(ResultCode::Timeout, "Windows has not said in time what the PC is doing."))
}

fn silent(what: &str) -> ActionResult {
    not(ResultCode::Timeout, format!("Windows has not answered in time, so it is not known whether {what}."))
}

/// Waits for something that Windows does by itself, but not longer than `limit`. Without a limit, a service that hangs would keep this
/// for ever.
fn finished<T>(running: impl IntoFuture<Output = Result<T>>, limit: Duration) -> Result<T> {
    let here = runtime::Builder::new_current_thread().enable_time().build()?;
    here.block_on(async { timeout(limit, running).await }).unwrap_or_else(|_| Err(ERROR_TIMEOUT.to_hresult().into()))
}
