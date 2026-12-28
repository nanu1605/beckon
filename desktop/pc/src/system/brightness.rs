//! Action 7, `system.brightness`. The screen of a laptop is asked through a service of Windows (WMI), as the slider of Windows does it.
//! Every other screen gets a message over its cable (DDC/CI).
//!
//! Never ask a screen for the list of what it can do (`GetCapabilitiesStringLength`, `CapabilitiesRequestAndCapabilitiesReply`, and so
//! `GetMonitorCapabilities`): with some screens, Windows 11 stops with a blue screen in the middle of it.

use std::{thread::sleep, time::Duration};

use beckon_protocol::protocol::ActionResult;
use windows::{
    Win32::{
        Devices::Display::{
            DestroyPhysicalMonitor, GetNumberOfPhysicalMonitorsFromHMONITOR, GetPhysicalMonitorsFromHMONITOR,
            GetVCPFeatureAndVCPFeatureReply, PHYSICAL_MONITOR, SetVCPFeature,
        },
        Foundation::{ERROR_TIMEOUT, HANDLE, LPARAM, RECT, TRUE},
        Graphics::Gdi::{
            DISPLAY_DEVICE_ACTIVE, DISPLAY_DEVICEW, EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, HDC,
            HMONITOR, MONITORINFOEXW,
        },
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, CoCreateInstance, CoSetProxyBlanket, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL,
                RPC_C_IMP_LEVEL_IMPERSONATE,
            },
            Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE},
            Variant::{VAR_CHANGE_FLAGS, VARIANT, VT_BSTR, VT_I4, VariantChangeType},
            Wmi::{
                CIM_UINT8, CIM_UINT32, IWbemClassObject, IWbemLocator, IWbemServices, WBEM_E_ACCESS_DENIED,
                WBEM_FLAG_CONNECT_USE_MAX_WAIT, WBEM_FLAG_FORWARD_ONLY, WBEM_FLAG_RETURN_IMMEDIATELY,
                WBEM_FLAG_RETURN_WBEM_COMPLETE, WBEM_S_TIMEDOUT, WbemLocator,
            },
        },
        UI::WindowsAndMessaging::EDD_GET_DEVICE_INTERFACE_NAME,
    },
    core::{BOOL, BSTR, Error, IUnknown, Interface, PCWSTR, Result, w},
};

use crate::{
    readings::{self, Screen, Wish, device_of_instance, device_of_path, has_followed, percent},
    shell::{is_denied, size, until_zero},
};

/// "Luminance" in the language of screens (VESA MCCS).
const LUMINANCE: u8 = 0x10;
/// The light of a laptop may go off at 0, and then nobody could read how to get it back.
const LEAST: u8 = 1;

/// All screens do what they are told. Which one the user means, nobody can know.
pub fn set(wish: Wish) -> ActionResult {
    let monitors = monitors();
    let built_in = built_in(wish, &monitors);
    let forbidden = matches!(&built_in, Err(error) if is_refused(error));
    // A PC without a built-in screen says "not supported" here, and that is fine.
    let (devices, mut screens): (Vec<String>, Vec<Screen>) = built_in.unwrap_or_default().into_iter().unzip();
    // A built-in screen is never asked over a cable too. That Windows calls it "internal" does not help: on some laptops it counts as an
    // external one as soon as the fast graphics card draws it.
    screens
        .extend(monitors.iter().filter(|monitor| !devices.contains(&monitor.device)).map(|monitor| monitor.set(wish)));
    readings::brightness(&screens, forbidden)
}

// The built-in screen.

struct Wmi(IWbemServices);

/// Lets a service of Windows act as this user. That has to be said of each object that comes from it, and it counts only for this very
/// pointer. Saying it once for the whole app is not ours to do, because the browser part of Windows lives in it too. If Windows does not
/// take it, the service itself refuses what needs it.
fn trusted<T: Interface>(object: T) -> T {
    let pointer = object.as_raw();
    // SAFETY: the object is alive. Every interface begins like `IUnknown`, so this is the same pointer under another name, and it is
    // only lent. All other values are constants.
    let _ = unsafe {
        CoSetProxyBlanket(
            IUnknown::from_raw_borrowed(&pointer),
            RPC_C_AUTHN_WINNT,
            RPC_C_AUTHZ_NONE,
            PCWSTR::null(),
            RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
        )
    };
    object
}

/// Whether this account may not do that.
fn is_refused(error: &Error) -> bool {
    error.code().0 == WBEM_E_ACCESS_DENIED.0 || is_denied(error)
}

impl Wmi {
    /// The first time, this can take a second, because Windows starts the service behind it.
    fn connect() -> Result<Self> {
        // SAFETY: COM runs on this thread, and all texts live until the calls return.
        unsafe {
            let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;
            let (place, none) = (BSTR::from(r"ROOT\WMI"), BSTR::new());
            let limit = WBEM_FLAG_CONNECT_USE_MAX_WAIT.0;
            Ok(Self(trusted(locator.ConnectServer(&place, &none, &none, &none, limit, &none, None)?)))
        }
    }

    fn all(&self, class: &str) -> Result<Vec<IWbemClassObject>> {
        let mut found = Vec::new();
        // SAFETY: the texts live until the call returns, and each round writes one object and how many it was.
        unsafe {
            let how = WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY;
            let query = BSTR::from(format!("SELECT * FROM {class}"));
            let rows = trusted(self.0.ExecQuery(&BSTR::from("WQL"), &query, how, None)?);
            loop {
                let (mut row, mut count) = ([None], 0);
                let result = rows.Next(3_000, &mut row, &raw mut count);
                result.ok()?;
                match row {
                    [Some(object)] => found.push(object),
                    // Not the end, but a service that is too slow.
                    [None] if result.0 == WBEM_S_TIMEDOUT.0 => return Err(ERROR_TIMEOUT.to_hresult().into()),
                    [None] => return Ok(found),
                }
            }
        }
    }

    /// How bright each built-in screen is, with the name that it has here.
    fn levels(&self) -> Result<Vec<(String, u8)>> {
        let screens = self.all("WmiMonitorBrightness")?;
        let levels = screens
            .iter()
            .filter_map(|screen| Some((text(screen, w!("InstanceName"))?, number(screen, w!("CurrentBrightness"))?)));
        Ok(levels.collect())
    }

    fn set(&self, instance: &str, level: u8) -> Result<()> {
        const METHODS: &str = "WmiMonitorBrightnessMethods";
        let methods = self.all(METHODS)?;
        let ours = methods.iter().find(|object| text(object, w!("InstanceName")).as_deref() == Some(instance));
        let path = ours.and_then(|object| text(object, w!("__PATH"))).ok_or_else(Error::empty)?;
        // SAFETY: Windows writes only into the places given, and all values live until the calls return.
        unsafe {
            let (mut class, mut form) = (None, None);
            let whole = WBEM_FLAG_RETURN_WBEM_COMPLETE;
            self.0.GetObject(&BSTR::from(METHODS), whole, None, Some(&raw mut class), None)?;
            let class: IWbemClassObject = class.ok_or_else(Error::empty)?;
            class.GetMethod(w!("WmiSetBrightness"), 0, &raw mut form, std::ptr::null_mut())?;
            let form = form.ok_or_else(Error::empty)?.SpawnInstance(0)?;
            // Numbers of 32 bits are wanted with a sign here, and those of 8 bits without one.
            form.Put(w!("Timeout"), 0, &VARIANT::from(0_i32), CIM_UINT32.0)?;
            form.Put(w!("Brightness"), 0, &VARIANT::from(level), CIM_UINT8.0)?;
            let (path, method) = (BSTR::from(path), BSTR::from("WmiSetBrightness"));
            self.0.ExecMethod(&path, &method, whole, None, &form, None, None)
        }
    }
}

fn value(object: &IWbemClassObject, name: PCWSTR) -> Option<VARIANT> {
    let mut value = VARIANT::default();
    // SAFETY: Windows writes only into the variant, which frees itself.
    unsafe { object.Get(name, 0, &raw mut value, None, None) }.ok()?;
    Some(value)
}

fn text(object: &IWbemClassObject, name: PCWSTR) -> Option<String> {
    let value = value(object, name).filter(|value| value.vt() == VT_BSTR)?;
    BSTR::try_from(&value).ok().map(|text| text.to_string())
}

fn number(object: &IWbemClassObject, name: PCWSTR) -> Option<u8> {
    let (value, mut same) = (value(object, name)?, VARIANT::default());
    // SAFETY: Windows writes only into `same`.
    unsafe { VariantChangeType(&raw mut same, &raw const value, VAR_CHANGE_FLAGS(0), VT_I4) }.ok()?;
    u8::try_from(i32::try_from(&same).ok()?).ok()
}

/// Sets all built-in screens, and says which devices they are. The screen of a laptop whose lid is closed is still in the list, and what
/// it says about itself can't be trusted, so it has to be among those that show the desktop.
fn built_in(wish: Wish, in_use: &[Monitor]) -> Result<Vec<(String, Screen)>> {
    let wmi = Wmi::connect()?;
    let mut screens = Vec::new();
    for (instance, before) in wmi.levels()? {
        let device = device_of_instance(&instance);
        if !in_use.iter().any(|monitor| monitor.device == device) {
            continue;
        }
        let wanted = wish.from(before).max(LEAST);
        let told = match wmi.set(&instance, wanted) {
            Err(error) if is_refused(&error) => return Err(error),
            told => told.is_ok(),
        };
        let now = || wmi.levels().ok()?.into_iter().find(|(name, _)| *name == instance).map(|(_, level)| level);
        let mut after = before;
        // The screen gets there by itself, and it takes a moment.
        for _ in 0..8 {
            sleep(Duration::from_millis(100));
            after = now().unwrap_or(after);
            if after.abs_diff(wanted) <= 2 {
                break;
            }
        }
        screens.push((device, Screen { percent: Some(after), followed: told && has_followed(before, wanted, after) }));
    }
    Ok(screens)
}

// The other screens.

/// The way to a screen over its cable. It is given back when it goes.
struct Cable(HANDLE);

impl Drop for Cable {
    fn drop(&mut self) {
        // SAFETY: Windows gave the handle for this, and nobody uses it any more.
        let _ = unsafe { DestroyPhysicalMonitor(self.0) };
    }
}

/// A screen that shows a part of the desktop.
struct Monitor {
    cable: Option<Cable>,
    device: String,
}

impl Monitor {
    /// What it says about its brightness: now, and at most. Takes about 40 ms.
    fn read(&self) -> Option<(u32, u32)> {
        let Cable(handle) = self.cable.as_ref()?;
        let (mut now, mut most) = (0, 0);
        // The first try after a while often goes wrong on the cable.
        for _ in 0..3 {
            // SAFETY: Windows checks the handle and writes only into the two numbers.
            let done =
                unsafe { GetVCPFeatureAndVCPFeatureReply(*handle, LUMINANCE, None, &raw mut now, Some(&raw mut most)) };
            if done != 0 {
                // Some name 0 as their most and count to 100 all the same. Whether they follow is seen afterwards.
                let most = if most == 0 { 100 } else { most };
                return Some((now.min(most), most));
            }
            sleep(Duration::from_millis(50));
        }
        None
    }

    fn set(&self, wish: Wish) -> Screen {
        let share = |(now, most): (u32, u32)| percent(f64::from(now) / f64::from(most));
        let (Some(Cable(handle)), Some(before)) = (&self.cable, self.read()) else {
            return Screen { percent: None, followed: false };
        };
        let (was, most) = (share(before), before.1);
        let wanted = wish.from(was);
        // Not every screen counts to 100.
        let raw = (u32::from(wanted) * most + 50) / 100;
        let mut now = was;
        for _ in 0..2 {
            // SAFETY: Windows checks the handle. The value is not above what the screen has named.
            let _ = unsafe { SetVCPFeature(*handle, LUMINANCE, raw) };
            sleep(Duration::from_millis(100));
            // Screens say "yes" and do nothing, for example in a picture mode with a fixed brightness. So it is read again.
            now = self.read().map_or(now, share);
            if now.abs_diff(wanted) <= 2 {
                break;
            }
        }
        Screen { percent: Some(now), followed: has_followed(was, wanted, now) }
    }
}

fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn add(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which lives until the enumeration returns, and nobody else uses it
        // meanwhile.
        unsafe { &mut *(list.0 as *mut Vec<HMONITOR>) }.push(monitor);
        TRUE
    }
    let mut places = Vec::new();
    // SAFETY: the function above has the form that Windows wants, and the vector outlives the call.
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(add), LPARAM(&raw mut places as isize)) };
    places.into_iter().flat_map(at_this_place).collect()
}

/// The screens that show this part of the desktop. With the same picture on several screens, these are more than one. Nothing but the
/// order says which cable belongs to which device.
fn at_this_place(place: HMONITOR) -> Vec<Monitor> {
    let mut cables = cables(place).into_iter();
    devices(place).into_iter().map(|device| Monitor { cable: cables.next(), device }).collect()
}

fn cables(place: HMONITOR) -> Vec<Cable> {
    let mut count = 0;
    // SAFETY: each call writes only into the places given to it, whose size it is told.
    unsafe {
        if GetNumberOfPhysicalMonitorsFromHMONITOR(place, &raw mut count).is_err() {
            return Vec::new();
        }
        let mut screens = vec![PHYSICAL_MONITOR::default(); count as usize];
        if GetPhysicalMonitorsFromHMONITOR(place, &mut screens).is_err() {
            return Vec::new();
        }
        // The structure is packed, so the handle is copied out of it.
        screens.into_iter().map(|screen| Cable({ screen.hPhysicalMonitor })).collect()
    }
}

fn devices(place: HMONITOR) -> Vec<String> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size::<MONITORINFOEXW>();
    // SAFETY: Windows writes only into the structure, whose size it is told.
    if !unsafe { GetMonitorInfoW(place, (&raw mut info).cast()) }.as_bool() {
        return Vec::new();
    }
    let device = |number| {
        let mut device = DISPLAY_DEVICEW { cb: size::<DISPLAY_DEVICEW>(), ..Default::default() };
        let card = PCWSTR(info.szDevice.as_ptr());
        // SAFETY: as above, and the name of the graphics card ends with a zero.
        let found = unsafe { EnumDisplayDevicesW(card, number, &raw mut device, EDD_GET_DEVICE_INTERFACE_NAME) };
        found.as_bool().then_some(device)
    };
    let in_use = (0..).map_while(device).filter(|device| device.StateFlags.contains(DISPLAY_DEVICE_ACTIVE));
    in_use.map(|device| device_of_path(&until_zero(&device.DeviceID))).collect()
}
