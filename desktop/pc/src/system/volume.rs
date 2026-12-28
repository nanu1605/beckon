//! Action 5, `system.volume`, and which programs can be heard.

use std::process;

use beckon_core::act::results::{With, not};
use beckon_protocol::protocol::{ActionResult, ResultCode};
use windows::{
    Win32::{
        Foundation::{ERROR_NOT_FOUND, S_OK},
        Media::Audio::{
            Endpoints::{IAudioEndpointVolume, IAudioMeterInformation},
            IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, eConsole,
            eRender,
        },
        System::Com::{CLSCTX_ALL, CoCreateInstance},
    },
    core::{Interface, Result},
};

use crate::readings::{self, Volume, VolumeWish, percent};

/// Below this, there is only silence. Some programs keep a stream open in which nothing is heard.
const SILENCE: f32 = 0.001;

/// The loudspeaker that Windows uses.
fn output() -> Result<IMMDevice> {
    // SAFETY: COM runs on this thread, and the calls only read.
    unsafe {
        let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        all.GetDefaultAudioEndpoint(eRender, eConsole)
    }
}

fn read(control: &IAudioEndpointVolume) -> Result<Volume> {
    // SAFETY: the calls only read.
    unsafe {
        Ok(Volume {
            percent: percent(f64::from(control.GetMasterVolumeLevelScalar()?)),
            muted: control.GetMute()?.as_bool(),
        })
    }
}

/// How it was, and how it is afterwards.
fn apply(wish: VolumeWish) -> Result<(Volume, Volume)> {
    let nobody = std::ptr::null();
    // SAFETY: COM runs on this thread. The level is always between 0 and 1.
    unsafe {
        let control: IAudioEndpointVolume = output()?.Activate(CLSCTX_ALL, None)?;
        let before = read(&control)?;
        match wish {
            VolumeWish::Mute(on) => control.SetMute(on, nobody)?,
            VolumeWish::Turn(wish) => {
                let wanted = wish.from(before.percent);
                control.SetMasterVolumeLevelScalar(f32::from(wanted) / 100.0, nobody)?;
                // Whoever wants to hear something gets it. The keys for the volume do the same when they make it louder.
                if before.muted && wish.wants_to_hear() {
                    control.SetMute(false, nobody)?;
                }
            }
        }
        Ok((before, read(&control)?))
    }
}

pub fn set(wish: VolumeWish) -> ActionResult {
    match apply(wish) {
        Ok((before, now)) => readings::volume(wish, before, now),
        Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => not(
            ResultCode::NotFound,
            "This PC has no loudspeaker or headphones at the moment. The user can connect some.",
        ),
        Err(error) => not(ResultCode::Failed, "Windows could not change the volume.")
            .with("error", format!("{:#010x}", error.code().0)),
    }
}

/// The processes that can be heard at this moment. This app itself is not among them, and neither are the sounds of Windows.
pub fn heard() -> Vec<u32> {
    let look = || -> Result<Vec<u32>> {
        // SAFETY: COM runs on this thread, and the calls only read.
        unsafe {
            let manager: IAudioSessionManager2 = output()?.Activate(CLSCTX_ALL, None)?;
            let all = manager.GetSessionEnumerator()?;
            let sessions = (0..all.GetCount()?).filter_map(|number| all.GetSession(number).ok());
            Ok(sessions
                .filter_map(|session| {
                    let about: IAudioSessionControl2 = session.cast().ok()?;
                    let peak = session.cast::<IAudioMeterInformation>().ok()?.GetPeakValue().ok()?;
                    let process = about.GetProcessId().ok()?;
                    let counts = peak > SILENCE && process != process::id() && about.IsSystemSoundsSession() != S_OK;
                    counts.then_some(process)
                })
                .collect())
        }
    };
    look().unwrap_or_default()
}
