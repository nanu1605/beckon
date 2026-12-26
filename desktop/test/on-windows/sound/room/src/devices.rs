//! The sound devices of Windows: their names, which of them programs use when nobody chose one, and reading and playing.

use std::{slice, sync::mpsc::Sender};

use serde_json::{Value, json};
use windows::{
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Foundation::{CloseHandle, HANDLE, PROPERTYKEY, WAIT_OBJECT_0},
        Media::Audio::{
            AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
            AUDCLNT_STREAMOPTIONS_RAW, AudioCategory_Other, AudioClientProperties, DEVICE_STATE, DEVICE_STATE_ACTIVE,
            EDataFlow, ERole, IAudioCaptureClient, IAudioClient2, IAudioClock, IAudioRenderClient, IMMDevice,
            IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator, eCapture,
            eCommunications, eConsole, eMultimedia, eRender,
        },
        Storage::EnhancedStorage::PKEY_Devices_AudioDevice_RawProcessingSupported,
        System::{
            Com::{
                CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, STGM_READ,
                StructuredStorage::{PROPVARIANT, PropVariantToStringAlloc},
            },
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            Threading::{
                AvSetMmThreadCharacteristicsW, CreateEventW, GetCurrentProcess, TerminateProcess, WaitForSingleObject,
            },
        },
    },
    core::{GUID, HRESULT, IUnknown, IUnknown_Vtbl, PCWSTR, PWSTR, implement, interface, w},
};

use crate::{sound::RATE, tape::ticks};

pub type Res<T> = Result<T, String>;

/// What failed, in words for whoever reads the log, and the number of the error.
fn said(what: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |error| format!("{what}: {} ({:#010x})", error.message().trim(), error.code().0)
}

/// Windows' own clock for sound, in steps of 100 ns.
pub fn now() -> i64 {
    let (mut count, mut a_second) = (0, 0);
    // SAFETY: both only write one number into a variable of ours, and cannot fail since Windows XP.
    let _ = unsafe { QueryPerformanceCounter(&mut count).and(QueryPerformanceFrequency(&mut a_second)) };
    (i128::from(count) * 10_000_000 / i128::from(a_second.max(1))) as i64
}

/// Every thread that touches sound calls this first.
pub fn begin() {
    let mut task = 0;
    // SAFETY: no conditions. Without the higher priority, sound only has gaps more often.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task);
    }
}

/// Ends this program at once. The other threads are in the middle of calls to Windows, and an orderly end would wait for them.
pub fn end(code: u32) -> ! {
    // SAFETY: nothing of ours has to be saved any more. The output is written line by line.
    let _ = unsafe { TerminateProcess(GetCurrentProcess(), code) };
    std::process::exit(code as i32)
}

fn enumerator() -> Res<IMMDeviceEnumerator> {
    // SAFETY: COM runs in this thread, see `begin`.
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.map_err(said("the list of devices"))
}

/// Takes over a text that Windows has made.
fn text(from: PWSTR) -> String {
    // SAFETY: Windows returned a text that ends with a zero, and wants it to be freed like this.
    unsafe {
        let text = from.to_string().unwrap_or_default();
        CoTaskMemFree(Some(from.0.cast()));
        text
    }
}

fn property(device: &IMMDevice, key: &PROPERTYKEY) -> windows::core::Result<PROPVARIANT> {
    // SAFETY: the calls only read, and the value frees itself.
    unsafe { device.OpenPropertyStore(STGM_READ)?.GetValue(key) }
}

fn name(device: &IMMDevice) -> Res<String> {
    let name = property(device, &PKEY_Device_FriendlyName);
    // SAFETY: the value lives until the call is over.
    name.and_then(|value| unsafe { PropVariantToStringAlloc(&value) }).map(text).map_err(said("the name of a device"))
}

pub fn id(device: &IMMDevice) -> Res<String> {
    // SAFETY: the device is a live object.
    unsafe { device.GetId() }.map(text).map_err(said("the number of a device"))
}

fn standard(flow: EDataFlow, role: ERole) -> Res<IMMDevice> {
    // SAFETY: only reads.
    unsafe { enumerator()?.GetDefaultAudioEndpoint(flow, role) }.map_err(said("the standard device"))
}

fn active(flow: EDataFlow) -> Res<Vec<IMMDevice>> {
    let all = enumerator()?;
    // SAFETY: `i` stays below the count of the same list.
    unsafe {
        let list = all.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE).map_err(said("the list of devices"))?;
        (0..list.GetCount().map_err(said("the list of devices"))?)
            .map(|i| list.Item(i).map_err(said("a device")))
            .collect()
    }
}

/// The active device whose name holds these words, or the one that programs use when nobody chose one, for "standard".
pub fn find(flow: EDataFlow, words: &str) -> Res<IMMDevice> {
    if words == "standard" {
        return standard(flow, eConsole);
    }
    let mut found = Vec::new();
    for device in active(flow)? {
        if name(&device)?.to_lowercase().contains(&words.to_lowercase()) {
            found.push(device);
        }
    }
    match found.len() {
        1 => Ok(found.remove(0)),
        many => Err(format!("{many} active devices are called \"{words}\"")),
    }
}

pub fn list() -> Res<Value> {
    let mut devices = Vec::new();
    for (flow, word) in [(eRender, "plays"), (eCapture, "records")] {
        let is = |role, own: &String| standard(flow, role).and_then(|device| id(&device)).as_ref() == Ok(own);
        for device in active(flow)? {
            let id = id(&device)?;
            let raw =
                property(&device, &PKEY_Devices_AudioDevice_RawProcessingSupported).and_then(|v| bool::try_from(&v));
            devices.push(json!({ "name": name(&device)?, "does": word, "standard": is(eConsole, &id),
                "standard_for_calls": is(eCommunications, &id), "raw": raw.unwrap_or(false), "id": id }));
        }
    }
    Ok(devices.into())
}

/// What the sound settings of Windows use to choose the standard device. Microsoft does not document it, but every tool that
/// can change the standard device uses it, under the name SetDefaultEndpoint. The order of the functions is the one in pycaw
/// and AudioDeviceCmdlets.
#[interface("f8679f50-850a-41cf-9c72-430f290290c8")]
unsafe trait IPolicyConfig: IUnknown {
    fn unused_1(&self) -> HRESULT;
    fn unused_2(&self) -> HRESULT;
    fn unused_3(&self) -> HRESULT;
    fn unused_4(&self) -> HRESULT;
    fn unused_5(&self) -> HRESULT;
    fn unused_6(&self) -> HRESULT;
    fn unused_7(&self) -> HRESULT;
    fn unused_8(&self) -> HRESULT;
    fn unused_9(&self) -> HRESULT;
    fn unused_10(&self) -> HRESULT;
    fn set_default_endpoint(&self, id: PCWSTR, role: ERole) -> HRESULT;
}

const POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

pub fn make_standard(flow: EDataFlow, words: &str) -> Res<()> {
    let device = find(flow, words)?;
    // SAFETY: COM runs in this thread, and `id` ends with a zero and lives until the calls have returned.
    unsafe {
        let policy: IPolicyConfig =
            CoCreateInstance(&POLICY_CONFIG, None, CLSCTX_ALL).map_err(said("choosing the standard device"))?;
        let id = device.GetId().map_err(said("the number of a device"))?;
        for role in [eConsole, eMultimedia, eCommunications] {
            policy.set_default_endpoint(PCWSTR(id.0), role).ok().map_err(said("choosing the standard device"))?;
        }
    }
    Ok(())
}

/// Two channels of 32 bit floats, as the sound engine of Windows has them inside.
struct Stream {
    client: IAudioClient2,
    /// Windows signals it after every round of its sound engine, about every 10 ms.
    event: HANDLE,
}

impl Stream {
    fn open(device: &IMMDevice, raw: bool) -> Res<Self> {
        // SAFETY: the device is a live object, and the format stays valid until the end. The event lives as long as the stream.
        unsafe {
            let client: IAudioClient2 = device.Activate(CLSCTX_ALL, None).map_err(said("the device"))?;
            if raw {
                let properties = AudioClientProperties {
                    cbSize: size_of::<AudioClientProperties>() as u32,
                    eCategory: AudioCategory_Other,
                    Options: AUDCLNT_STREAMOPTIONS_RAW,
                    ..Default::default()
                };
                client.SetClientProperties(&properties).map_err(said("asking for a raw stream"))?;
            }
            let format = client.GetMixFormat().map_err(said("the format of the device"))?;
            let (rate, channels, bits) = ((*format).nSamplesPerSec, (*format).nChannels, (*format).wBitsPerSample);
            if (rate as usize, channels, bits) != (RATE, 2, 32) {
                return Err(format!("the device has {channels} channels of {bits} bits at {rate} Hz"));
            }
            client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, 1_000_000, 0, format, None)
                .map_err(said("opening the device"))?;
            let event = CreateEventW(None, false, false, None).map_err(said("an event"))?;
            let stream = Self { client, event };
            stream.client.SetEventHandle(event).map_err(said("an event"))?;
            Ok(stream)
        }
    }

    fn start(&self) -> Res<()> {
        // SAFETY: the client is initialised and has its event.
        unsafe { self.client.Start() }.map_err(said("starting the device"))
    }

    fn wait(&self) -> Res<()> {
        // SAFETY: the event is open as long as this lives.
        let sign = unsafe { WaitForSingleObject(self.event, 2_000) };
        if sign == WAIT_OBJECT_0 { Ok(()) } else { Err("the device gave no sign for two seconds".to_owned()) }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: nobody else uses the client or the event.
        unsafe {
            let _ = self.client.Stop();
            let _ = CloseHandle(self.event);
        }
    }
}

/// What a microphone has recorded.
pub struct Packet<'a> {
    /// The number of the first sample, as Windows counts them.
    pub place: usize,
    /// When the first sample was recorded.
    pub at: i64,
    pub flags: u32,
    pub sound: &'a [f32],
}

pub struct Ear {
    packets: IAudioCaptureClient,
    stream: Stream,
}

impl Ear {
    pub fn open(device: &IMMDevice, raw: bool) -> Res<Self> {
        let stream = Stream::open(device, raw)?;
        // SAFETY: the client is initialised.
        let packets = unsafe { stream.client.GetService() }.map_err(said("listening"))?;
        stream.start()?;
        Ok(Self { packets, stream })
    }

    /// Waits for new sound and gives it to `take`, mixed down to one channel.
    pub fn listen(&self, take: &mut impl FnMut(Packet)) -> Res<()> {
        self.stream.wait()?;
        let mut mono = Vec::new();
        // SAFETY: between GetBuffer and ReleaseBuffer, the data holds `frames` times two floats.
        unsafe {
            while self.packets.GetNextPacketSize().map_err(said("listening"))? > 0 {
                let (mut data, mut frames, mut flags, mut place, mut at) = (std::ptr::null_mut(), 0, 0, 0, 0);
                self.packets
                    .GetBuffer(&mut data, &mut frames, &mut flags, Some(&mut place), Some(&mut at))
                    .map_err(said("listening"))?;
                mono.clear();
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                    mono.resize(frames as usize, 0.0);
                } else {
                    let both = slice::from_raw_parts(data.cast::<[f32; 2]>(), frames as usize);
                    mono.extend(both.iter().map(|[left, right]| (left + right) / 2.0));
                }
                self.packets.ReleaseBuffer(frames).map_err(said("listening"))?;
                take(Packet { place: place as usize, at: at as i64, flags, sound: &mono });
            }
        }
        Ok(())
    }
}

/// How much the mouth writes in advance: three rounds of the sound engine. Less would tear the sound when the machine is busy.
const AHEAD: u32 = RATE as u32 * 3 / 100;

pub struct Mouth {
    room: IAudioRenderClient,
    clock: IAudioClock,
    /// Steps of the clock in a second.
    pace: u64,
    written: usize,
    /// How often everything had been played before something new came.
    pub starved: usize,
    stream: Stream,
}

impl Mouth {
    pub fn open(device: &IMMDevice) -> Res<Self> {
        let stream = Stream::open(device, false)?;
        // SAFETY: the client is initialised.
        let (room, clock, pace) = unsafe {
            let clock: IAudioClock = stream.client.GetService().map_err(said("speaking"))?;
            let pace = clock.GetFrequency().map_err(said("speaking"))?;
            (stream.client.GetService().map_err(said("speaking"))?, clock, pace.max(1))
        };
        let mut mouth = Self { room, clock, pace, written: 0, starved: 0, stream };
        mouth.write(&vec![0.0; AHEAD as usize])?;
        mouth.stream.start()?;
        Ok(mouth)
    }

    fn write(&mut self, sound: &[f32]) -> Res<()> {
        let frames = sound.len() as u32;
        // SAFETY: between GetBuffer and ReleaseBuffer, the data has room for `frames` times two floats.
        unsafe {
            let data = self.room.GetBuffer(frames).map_err(said("speaking"))?;
            let both = slice::from_raw_parts_mut(data.cast::<[f32; 2]>(), sound.len());
            both.iter_mut().zip(sound).for_each(|(both, s)| *both = [s.clamp(-1.0, 1.0); 2]);
            self.room.ReleaseBuffer(frames, 0).map_err(said("speaking"))?;
        }
        self.written += sound.len();
        Ok(())
    }

    /// Waits until Windows needs more. Then asks `give` for as many samples as are missing, and tells it when the first of
    /// them will be heard.
    pub fn speak(&mut self, give: &mut impl FnMut(i64, &mut [f32])) -> Res<()> {
        self.stream.wait()?;
        let (mut position, mut looked) = (0, 0);
        // SAFETY: Windows writes only into the two numbers, and the other call only reads one.
        let waiting = unsafe {
            self.clock.GetPosition(&mut position, Some(&mut looked)).map_err(said("speaking"))?;
            self.stream.client.GetCurrentPadding().map_err(said("speaking"))?
        };
        let mut new = vec![0.0; AHEAD.saturating_sub(waiting) as usize];
        // Before the first sample is heard, nobody knows when that will be.
        if position > 0 && !new.is_empty() {
            self.starved += usize::from(waiting == 0);
            let heard = (u128::from(position) * RATE as u128 / u128::from(self.pace)) as usize;
            give(looked as i64 + ticks(self.written.saturating_sub(heard)), &mut new);
        }
        self.write(&new)
    }
}

/// Tells when Windows says that something about the devices has changed.
#[implement(IMMNotificationClient)]
struct Listener(Sender<(i64, String)>);

impl Listener_Impl {
    fn note(&self, what: String) -> windows::core::Result<()> {
        let _ = self.0.send((now(), what));
        Ok(())
    }
}

impl IMMNotificationClient_Impl for Listener_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, state: DEVICE_STATE) -> windows::core::Result<()> {
        self.note(format!("a device has the state {}", state.0))
    }

    fn OnDeviceAdded(&self, _: &PCWSTR) -> windows::core::Result<()> {
        self.note("a new device".to_owned())
    }

    fn OnDeviceRemoved(&self, _: &PCWSTR) -> windows::core::Result<()> {
        self.note("a device is gone".to_owned())
    }

    fn OnDefaultDeviceChanged(&self, flow: EDataFlow, role: ERole, _: &PCWSTR) -> windows::core::Result<()> {
        let does = if flow == eRender { "plays" } else { "records" };
        self.note(format!("another standard device that {does}, for role {}", role.0))
    }

    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> windows::core::Result<()> {
        Ok(())
    }
}

/// Sends what Windows says about the devices from now on. It goes on until the program ends.
pub fn follow(to: Sender<(i64, String)>) -> Res<()> {
    let all = enumerator()?;
    let listener: IMMNotificationClient = Listener(to).into();
    // SAFETY: Windows does not count these references, so both are never freed.
    unsafe { all.RegisterEndpointNotificationCallback(&listener) }.map_err(said("following the devices"))?;
    std::mem::forget((all, listener));
    Ok(())
}
