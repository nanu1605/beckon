//! Sound, screen and power (actions 5 to 11), and how the PC is doing (33 and 34).

use std::time::Duration;

use beckon_core::act::{results::Or, when::FileTime};
use beckon_protocol::{
    actions::{SystemBluetoothParameters, SystemBrightnessParameters, SystemMediaParameters, SystemVolumeParameters},
    protocol::ActionResult,
};

pub fn now() -> FileTime {
    todo!()
}

pub fn offset(_at: FileTime) -> i64 {
    todo!()
}

pub fn volume(_wish: &SystemVolumeParameters) -> ActionResult {
    todo!()
}

pub fn media(_wish: &SystemMediaParameters) -> ActionResult {
    todo!()
}

pub fn plays_soon(_within: Duration) -> bool {
    todo!()
}

pub fn brightness(_wish: &SystemBrightnessParameters) -> ActionResult {
    todo!()
}

pub fn bluetooth(_wish: &SystemBluetoothParameters) -> ActionResult {
    todo!()
}

pub fn lock() -> ActionResult {
    todo!()
}

pub fn can_sleep() -> Or<()> {
    todo!()
}

pub fn sleep() -> ActionResult {
    todo!()
}

pub fn shut_down(_restart: bool) -> ActionResult {
    todo!()
}

pub fn status() -> ActionResult {
    todo!()
}

pub fn slow() -> ActionResult {
    todo!()
}
