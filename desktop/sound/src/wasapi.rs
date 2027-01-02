//! The microphone and the loudspeaker, by direct calls of Windows (WASAPI in shared mode).
//!
//! Each of the two has a thread of its own that holds all objects of Windows. It opens the device, follows when the user
//! plugs in another one, and tries again when something fails. The functions that it calls have to be quick: they run on
//! that thread, and it must not be late.

use std::{
    ffi::c_void,
    mem::{size_of, take},
    ptr::null_mut,
    slice,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
    },
    thread,
    time::{Duration, Instant},
};

use windows::{
    Wdk::System::SystemServices::RtlGetVersion,
    Win32::{
        Devices::FunctionDiscovery::{PKEY_Device_ContainerId, PKEY_Device_FriendlyName, PKEY_Device_InstanceId},
        Foundation::{
            E_ACCESSDENIED, ERROR_NOT_FOUND, HANDLE, PROPERTYKEY, RPC_E_CHANGED_MODE, WAIT_EVENT, WAIT_OBJECT_0,
        },
        Media::{
            Audio::{
                AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_E_DEVICE_IN_USE,
                AUDCLNT_E_EFFECT_NOT_AVAILABLE, AUDCLNT_E_ENDPOINT_CREATE_FAILED, AUDCLNT_E_SERVICE_NOT_RUNNING,
                AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, AUDCLNT_STREAMOPTIONS_NONE,
                AUDCLNT_STREAMOPTIONS_RAW, AUDIO_DUCKING_OPTIONS_DO_NOT_DUCK_OTHER_STREAMS, AUDIO_EFFECT,
                AUDIO_EFFECT_STATE_ON, AudioCategory_Communications, AudioCategory_Other, AudioClientProperties,
                DEVICE_STATE, DEVICE_STATE_ACTIVE, EDataFlow, ERole, IAudioCaptureClient, IAudioClient2,
                IAudioClientDuckingControl, IAudioClock, IAudioEffectsManager, IAudioRenderClient,
                IAudioSessionControl, IAudioSessionControl2, IDeviceTopology, IMMDevice, IMMDeviceEnumerator,
                IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator,
                Microphone as FormFactorMicrophone, PKEY_AudioEndpoint_FormFactor, WAVE_FORMAT_PCM, WAVEFORMATEX,
                WAVEFORMATEXTENSIBLE, eCapture, eConsole, eRender,
            },
            KernelStreaming::AUDIO_EFFECT_TYPE_ACOUSTIC_ECHO_CANCELLATION,
        },
        Storage::EnhancedStorage::PKEY_Devices_AudioDevice_RawProcessingSupported,
        System::{
            Com::{
                CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                STGM_READ, StructuredStorage::PROPVARIANT,
            },
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            SystemInformation::OSVERSIONINFOW,
            Threading::{
                AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, CreateEventW, INFINITE, SetEvent,
                WaitForMultipleObjects,
            },
            Variant::{VT_CLSID, VT_LPWSTR},
        },
    },
    core::{Error, HSTRING, Interface, Owned, PCWSTR, PWSTR, Result, implement, w},
};

use beckon_core::{
    devices::{Device, Link, Pick, Side, beside, choose},
    mouth::{Mouth, News, Ticks},
};

/// How much Windows can hold for a stream. It only makes gaps less likely: the delay comes from how much is in it.
const BUFFER: i64 = 200 * 10_000;
/// How many milliseconds the loudspeaker has in advance while the assistant speaks. That delays nothing: to fall silent, the loudspeaker
/// forgets what it has. On a PC that is so busy that it has run dry, it is 20 more each time, and stays so until the app ends, because the
/// loudspeaker is opened anew for almost every conversation. It is never more than what a reply has when it begins (`mouth`), or the
/// beginning would run dry. And it is at least some rounds of the sound engine of Windows, which are 10 ms almost everywhere.
const SPEECH_AHEAD: u32 = 80;
static AHEAD: AtomicU32 = AtomicU32::new(SPEECH_AHEAD);
const MORE_AHEAD: u32 = 20;
const MOST_AHEAD: u32 = 120;
const LEAST_ROUNDS: u32 = 3;
/// While there is only silence, it is so many rounds. So long a new answer has to wait.
const SILENCE_AHEAD: u32 = 2;
/// What all programs play has to come in time, because the echo can only be taken away by who knows it before the microphone
/// hears it. And it has to hold what the assistant says, louder than this. If it fails in that for so many rounds, only the
/// app's own sound is used.
const TOO_LATE: Ticks = 400_000;
const LOUD: i16 = 300;
const DEAF_ROUNDS: u32 = 30;
/// When to try again after a stream that did not last, and after a failure: a little later each time, and at last only now and
/// then. A new device ends the wait early.
const SOON: Duration = Duration::from_millis(200);
const LATER: Duration = Duration::from_secs(2);
const NOW_AND_THEN: Duration = Duration::from_secs(30);

/// A stream in which nothing has moved for so long is dead, even if it still gives signs. A Bluetooth headset can take
/// seconds before it begins, and again when its microphone is opened or closed.
fn patience(link: Link) -> Duration {
    Duration::from_secs(if link == Link::Wire { 2 } else { 6 })
}

/// Why there is no sound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// The PC has no such device, or it is switched off.
    NoDevice,
    /// The user has not allowed the microphone in the privacy settings of Windows. It is not tried again by itself, because
    /// newer versions of Windows ask the user each time.
    Blocked,
    /// Another program keeps the device for itself.
    InUse,
    /// The sound service of Windows does not run.
    NoService,
    Other(i32),
}

impl Problem {
    /// For the log.
    pub fn code(self) -> String {
        match self {
            Self::NoDevice => "no-device".to_owned(),
            Self::Blocked => "blocked".to_owned(),
            Self::InUse => "in-use".to_owned(),
            Self::NoService => "no-service".to_owned(),
            Self::Other(code) => format!("{code:08x}"),
        }
    }
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        match error.code() {
            E_ACCESSDENIED => Self::Blocked,
            AUDCLNT_E_DEVICE_IN_USE => Self::InUse,
            AUDCLNT_E_SERVICE_NOT_RUNNING => Self::NoService,
            code if code == nothing().code() => Self::NoDevice,
            code => Self::Other(code.0),
        }
    }
}

/// What Windows does with the sound of the microphone before the app gets it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Treatment {
    /// Whatever the driver does for every program.
    Usual,
    /// Nothing, as far as the driver can do without. For an echo canceller of our own.
    Raw,
    /// As for a call, with the echo canceller of Windows or of the driver. Only if there is one, otherwise `Raw`.
    Call,
}

#[derive(Clone)]
pub struct Wish {
    pub pick: Option<Pick>,
    /// Do not use the microphone of a Bluetooth headset by default if there is another one.
    pub spare_headset: bool,
    /// Which treatments to try, in this order. Some microphones give nothing but silence in one way, and work in another.
    pub treatments: &'static [Treatment],
    /// What was learned about the microphone earlier.
    pub learned: Learned,
}

/// Which treatment works for the microphone in use. Kept as long as the app runs.
#[derive(Clone, Default)]
pub struct Learned(Arc<Mutex<Known>>);

#[derive(Default)]
struct Known {
    device: String,
    way: usize,
    /// It has already given something else than perfect silence.
    proven: bool,
}

pub enum FromMicrophone<'a> {
    /// The microphone is open. The first sound can still take seconds with a Bluetooth headset, so the app should not say
    /// "listening" before `Sound` comes. `echo_free` says whether Windows removes the echo.
    Open {
        device: &'a Device,
        echo_free: bool,
    },
    /// One channel, with `rate` samples a second. `at` is when the first one was recorded.
    Sound {
        samples: &'a [f32],
        rate: u32,
        at: Ticks,
    },
    Problem(Problem),
}

pub enum FromSpeaker<'a> {
    /// `overhears` says whether Windows also tells what other programs play.
    Open {
        device: &'a Device,
        overhears: bool,
    },
    /// It does not do so any more: that comes too late, or it is silent although the assistant speaks.
    Alone {
        late: bool,
    },
    /// What the assistant says, silence included.
    Sound {
        samples: &'a [i16],
    },
    /// Everything that is played, also by other programs, and when its first sample is heard. `anew` says that the loudspeaker
    /// has just begun, or has forgotten what it had not played yet.
    Played {
        samples: &'a [f32],
        rate: u32,
        at: Ticks,
        anew: bool,
    },
    /// What the user has just heard of the reply.
    News(Vec<News>),
    /// It has run dry in the middle of what the assistant says. So many milliseconds it gets in advance from now on.
    Dry(u32),
    Problem(Problem),
}

/// What time it is, on the clock of the sound.
pub fn now() -> Ticks {
    let (mut count, mut a_second) = (0, 0);
    // SAFETY: both calls only write a number into the place given to them, and cannot fail since Windows XP.
    unsafe {
        let _ = QueryPerformanceCounter(&raw mut count);
        let _ = QueryPerformanceFrequency(&raw mut a_second);
    }
    u64::try_from(i128::from(count) * 10_000_000 / i128::from(a_second.max(1))).unwrap_or(0)
}

/// All devices that are plugged in and switched on.
pub fn devices(side: Side) -> Result<Vec<Device>> {
    let _com = Com::start()?;
    list(&enumerator()?, side)
}

impl Learned {
    fn known(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Which treatment to take, and whether it has proven to work.
    fn about(&self, device: &Device) -> (usize, bool) {
        let mut known = self.known();
        if known.device != device.id {
            *known = Known { device: device.id.clone(), ..Known::default() };
        }
        (known.way, known.proven)
    }

    fn learn(&self, alive: bool, dead: bool) {
        let mut known = self.known();
        known.proven |= alive;
        if dead && !known.proven {
            known.way += 1;
        }
    }
}

/// The open microphone. It is closed as soon as this goes. A last sound can still come after that.
pub struct Microphone {
    _worker: Worker,
}

impl Microphone {
    pub fn open(wish: Wish, tell: impl FnMut(FromMicrophone) + Send + 'static) -> Result<Self> {
        let _worker = Worker::start(
            "microphone",
            Side::Microphone,
            tell,
            move |Devices { all, .. }, signals, tell| {
                let device = find(all, Side::Microphone, wish.pick.as_ref(), wish.spare_headset)?;
                let (way, proven) = wish.learned.about(&device);
                let mut recording = Recording::open(all, &device, wish.treatments[way % wish.treatments.len()])?;
                recording.capture.stream.start()?;
                tell(FromMicrophone::Open { device: &device, echo_free: recording.echo_free });
                let (since, patience) = (Instant::now(), patience(device.link));
                signals.follow(
                    &recording.capture.stream.sound.clone(),
                    patience,
                    || still_right(all, signals, &device, &device, wish.pick.as_ref()),
                    |sign| if sign == Sign::Sound { recording.read(proven, tell) } else { Ok(false) },
                );
                let dead = !recording.alive && !signals.stop.load(SeqCst) && since.elapsed() >= patience;
                wish.learned.learn(recording.alive, dead);
                Ok(())
            },
            |tell, problem| tell(FromMicrophone::Problem(problem)),
        )?;
        Ok(Self { _worker })
    }
}

/// The open loudspeaker. It falls silent as soon as this goes.
pub struct Speaker {
    worker: Worker,
    beside: Arc<Mutex<Beside>>,
}

/// The microphone that is open as well.
#[derive(Default)]
struct Beside {
    microphone: Option<Device>,
    /// Whether another loudspeaker has to be looked for, because of it.
    anew: bool,
}

fn locked(beside: &Mutex<Beside>) -> MutexGuard<'_, Beside> {
    beside.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Speaker {
    /// Opens the loudspeaker for what is in the mouth, with `rate` samples a second.
    pub fn open(
        pick: Option<Pick>,
        mouth: Arc<Mouth>,
        rate: u32,
        tell: impl FnMut(FromSpeaker) + Send + 'static,
    ) -> Result<Self> {
        let shared = Arc::new(Mutex::new(Beside::default()));
        let of_worker = shared.clone();
        let worker = Worker::start(
            "loudspeaker",
            Side::Speaker,
            tell,
            move |Devices { all, .. }, signals, tell| {
                let chosen = find(all, Side::Speaker, pick.as_ref(), false)?;
                let microphone = locked(&of_worker).microphone.clone();
                let device = match &microphone {
                    Some(m) if m.link == Link::HandsFree => beside(&list(all, Side::Speaker)?, &chosen, m).clone(),
                    _ => chosen.clone(),
                };
                let mut playing = Playing::open(all, &device, rate)?;
                mouth.moved(now());
                tell(FromSpeaker::Open { device: &device, overhears: playing.all.is_some() });
                let mut result = playing.begin(&mouth, tell);
                if result.is_ok() {
                    let moved = signals.follow(
                        &playing.stream.sound.clone(),
                        patience(device.link),
                        || {
                            !take(&mut locked(&of_worker).anew)
                                && still_right(all, signals, &device, &chosen, pick.as_ref())
                        },
                        |sign| {
                            if mouth.wants_silence() {
                                playing.silence(&mouth, tell)
                            } else if sign == Sign::Sound {
                                playing.supply(&mouth, tell)
                            } else {
                                Ok(false)
                            }
                        },
                    );
                    // It takes the sound and does not play it. If that happens again, the user can still read the reply.
                    if !moved {
                        result = Err(AUDCLNT_E_ENDPOINT_CREATE_FAILED.into());
                    }
                }
                mouth.moved(now());
                result
            },
            |tell, problem| tell(FromSpeaker::Problem(problem)),
        )?;
        Ok(Self { worker, beside: shared })
    }

    /// Something in the mouth wants silence, and it must not wait for the next round.
    pub fn hurry(&self) {
        self.worker.signals.wake.set();
    }

    /// Which microphone is open, if any. Only makes a difference for a Bluetooth headset on Windows 10, see
    /// `devices::beside`.
    pub fn microphone_in_use(&self, microphone: Option<Device>) {
        let mut beside = locked(&self.beside);
        if beside.microphone == microphone {
            return;
        }
        let hands_free = |m: &Option<Device>| m.as_ref().is_some_and(|m| m.link == Link::HandsFree);
        if hands_free(&beside.microphone) || hands_free(&microphone) {
            beside.anew = true;
            self.worker.signals.changed.set();
        }
        beside.microphone = microphone;
    }
}

// The threads.

/// COM on this thread, for as long as this lives.
struct Com(bool);

impl Com {
    fn start() -> Result<Self> {
        // SAFETY: every success is balanced below, on the same thread.
        match unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) } {
            // The thread has COM of the other kind already, such as the one that draws the windows. That works as well.
            RPC_E_CHANGED_MODE => Ok(Self(false)),
            result => result.ok().map(|()| Self(true)),
        }
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: belongs to the success above. All objects that were made since are gone, because they were made later.
            unsafe { CoUninitialize() };
        }
    }
}

/// An event of Windows. It is closed when the last one that has it goes.
struct Event(Owned<HANDLE>);

// SAFETY: Windows lets every thread use an event, also several at once.
unsafe impl Send for Event {}
// SAFETY: as above.
unsafe impl Sync for Event {}

/// Something that one thread can tell another one that waits.
#[derive(Clone)]
struct Signal(Arc<Event>);

impl Signal {
    fn new() -> Result<Self> {
        // SAFETY: the event belongs to nobody else.
        let event = unsafe { Owned::new(CreateEventW(None, false, false, None)?) };
        Ok(Self(Arc::new(Event(event))))
    }

    fn handle(&self) -> HANDLE {
        *self.0.0
    }

    fn set(&self) {
        // SAFETY: the event is open as long as this lives.
        let _ = unsafe { SetEvent(self.handle()) };
    }
}

#[derive(PartialEq, Eq)]
enum Sign {
    /// Somebody wants something: an end, or silence.
    Wake,
    Changed,
    Sound,
    Nothing,
}

#[derive(Clone)]
struct Signals {
    wake: Signal,
    changed: Signal,
    another_standard: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

impl Signals {
    fn wait(&self, sound: Option<&Signal>, longest: Duration) -> Sign {
        let mut events = vec![self.wake.handle(), self.changed.handle()];
        events.extend(sound.map(Signal::handle));
        // SAFETY: all events are open, because `self` and `sound` hold them.
        let sign =
            unsafe { WaitForMultipleObjects(&events, false, u32::try_from(longest.as_millis()).unwrap_or(INFINITE)) };
        match sign {
            WAIT_OBJECT_0 => Sign::Wake,
            WAIT_EVENT(1) => Sign::Changed,
            WAIT_EVENT(2) => Sign::Sound,
            _ => Sign::Nothing,
        }
    }

    /// Stays with a running stream until it has to be opened again, or until nobody needs it any more. `act` says whether
    /// something has moved. Returns false if nothing ever has.
    fn follow(
        &self,
        sound: &Signal,
        patience: Duration,
        still_right: impl Fn() -> bool,
        mut act: impl FnMut(Sign) -> Result<bool>,
    ) -> bool {
        let (mut moved, mut ever) = (Instant::now(), false);
        while moved.elapsed() < patience {
            match self.wait(Some(sound), patience) {
                Sign::Wake if self.stop.load(SeqCst) => return true,
                Sign::Changed if still_right() => {}
                Sign::Changed => return true,
                Sign::Nothing => return ever,
                sign => match act(sign) {
                    Ok(true) => (moved, ever) = (Instant::now(), true),
                    Ok(false) => {}
                    // The device is gone, or the user has given it another format. Opening it again shows what is wrong.
                    Err(_) => return true,
                },
            }
        }
        ever
    }
}

struct Worker {
    signals: Signals,
}

impl Worker {
    /// Starts a thread that does `round` again and again. A round opens a device and ends when it has to be opened again.
    fn start<T: Send + 'static>(
        name: &str,
        side: Side,
        mut tell: T,
        round: impl Fn(&Devices, &Signals, &mut T) -> Result<()> + Send + 'static,
        report: impl Fn(&mut T, Problem) + Send + 'static,
    ) -> Result<Self> {
        let (wake, changed) = (Signal::new()?, Signal::new()?);
        let signals = Signals { wake, changed, another_standard: Arc::default(), stop: Arc::default() };
        let of_thread = signals.clone();
        let run = move || {
            let com = Com::start();
            let mut number = 0;
            // SAFETY: the name is one that every Windows knows. Without the higher priority, sound only has gaps more often.
            let priority = unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &raw mut number) };
            let (mut failures, mut reported) = (0, None);
            while !of_thread.stop.load(SeqCst) {
                let since = Instant::now();
                let devices = com.as_ref().map_err(Clone::clone).and_then(|_| Devices::start(side, &of_thread));
                let result = devices.as_ref().map_err(Clone::clone);
                let wait = match result.and_then(|devices| round(devices, &of_thread, &mut tell)) {
                    Ok(()) => {
                        (failures, reported) = (0, None);
                        if since.elapsed() > LATER { Duration::ZERO } else { SOON }
                    }
                    Err(error) => {
                        let problem = Problem::from(error);
                        failures += 1;
                        // While devices change, Windows often needs a moment.
                        if matches!(problem, Problem::Other(_)) && failures == 1 {
                            SOON
                        } else {
                            // Once is enough for a microphone. A loudspeaker says before every try that it is open.
                            if reported.replace(problem) != Some(problem) || side == Side::Speaker {
                                report(&mut tell, problem);
                            }
                            match problem {
                                Problem::Blocked if side == Side::Microphone => Duration::MAX,
                                Problem::NoDevice => NOW_AND_THEN,
                                _ => (LATER * (failures - 1).max(1)).min(NOW_AND_THEN),
                            }
                        }
                    }
                };
                // Windows tells of changes for as long as `devices` is there, so a new one ends the wait.
                if of_thread.wait(None, wait) == Sign::Changed {
                    failures = 0;
                }
                drop(devices);
            }
            if let Ok(priority) = priority {
                // SAFETY: gives back what this thread has got above.
                let _ = unsafe { AvRevertMmThreadCharacteristics(priority) };
            }
        };
        thread::Builder::new().name(name.to_owned()).spawn(run)?;
        Ok(Self { signals })
    }
}

impl Drop for Worker {
    /// Does not wait for the thread. It can be busy for long, for example while Windows asks the user about the microphone.
    fn drop(&mut self) {
        self.signals.stop.store(true, SeqCst);
        self.signals.wake.set();
    }
}

/// Tells a worker that the devices have changed. Windows calls it on a thread of its own, where it must not wait and must
/// not take part in anything else.
#[implement(IMMNotificationClient)]
struct Listener {
    flow: EDataFlow,
    signals: Signals,
}

impl IMMNotificationClient_Impl for Listener_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> Result<()> {
        self.signals.changed.set();
        Ok(())
    }

    fn OnDeviceAdded(&self, _: &PCWSTR) -> Result<()> {
        Ok(())
    }

    fn OnDeviceRemoved(&self, _: &PCWSTR) -> Result<()> {
        Ok(())
    }

    /// Comes three times when the user picks another standard device, once for each role.
    fn OnDefaultDeviceChanged(&self, flow: EDataFlow, role: ERole, _: &PCWSTR) -> Result<()> {
        if flow == self.flow && role == eConsole {
            // Some devices keep their id although they have become something else.
            self.signals.another_standard.store(true, SeqCst);
            self.signals.changed.set();
        }
        Ok(())
    }

    /// Comes dozens of times for one change.
    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> Result<()> {
        Ok(())
    }
}

/// The list of devices that Windows keeps. It is made anew for every round, because it can die with the sound service.
struct Devices {
    all: IMMDeviceEnumerator,
    listener: IMMNotificationClient,
}

impl Devices {
    fn start(side: Side, signals: &Signals) -> Result<Self> {
        let all = enumerator()?;
        signals.another_standard.store(false, SeqCst);
        let listener: IMMNotificationClient = Listener { flow: flow(side), signals: signals.clone() }.into();
        // SAFETY: Windows does not count this reference, so the listener is kept here until it is taken back.
        unsafe { all.RegisterEndpointNotificationCallback(&listener) }?;
        Ok(Self { all, listener })
    }
}

impl Drop for Devices {
    fn drop(&mut self) {
        // SAFETY: the same listener that was given above. The call waits until Windows does not use it any more.
        let _ = unsafe { self.all.UnregisterEndpointNotificationCallback(&self.listener) };
    }
}

/// Only Windows 11 can be asked not to turn down other programs, and which effects a stream has. On Windows 10, already
/// the attempt could make the user's music quieter.
fn windows_11() -> bool {
    let size = u32::try_from(size_of::<OSVERSIONINFOW>()).unwrap_or(0);
    let mut version = OSVERSIONINFOW { dwOSVersionInfoSize: size, ..Default::default() };
    // SAFETY: Windows writes only into the struct, whose size it is told.
    unsafe { RtlGetVersion(&raw mut version) }.is_ok() && version.dwBuildNumber >= 22000
}

// The devices.

fn enumerator() -> Result<IMMDeviceEnumerator> {
    // SAFETY: COM runs on this thread, because the caller holds `Com`.
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

/// What Windows says when there is no device at all. The constant E_NOTFOUND of the crate belongs to something else.
fn nothing() -> Error {
    ERROR_NOT_FOUND.to_hresult().into()
}

/// The id of the device that Windows uses when nothing else is asked for. The role "console" is the one for talking to the
/// PC. The other ones are for calls and for music.
fn standard(all: &IMMDeviceEnumerator, side: Side) -> Option<String> {
    // SAFETY: only reads, and `text` takes over what comes.
    unsafe { all.GetDefaultAudioEndpoint(flow(side), eConsole).and_then(|device| device.GetId()) }.map(text).ok()
}

fn active(all: &IMMDeviceEnumerator, id: &str) -> bool {
    // SAFETY: only reads.
    unsafe { all.GetDevice(&HSTRING::from(id)).and_then(|device| device.GetState()) }
        .is_ok_and(|s| s == DEVICE_STATE_ACTIVE)
}

/// The device to use. Asks Windows only about the one that it most likely is, because the user waits for it.
fn find(all: &IMMDeviceEnumerator, side: Side, pick: Option<&Pick>, spare: bool) -> Result<Device> {
    let standard = standard(all, side);
    let likely = match pick {
        Some(pick) => Some(&pick.id).filter(|id| active(all, id)),
        None => standard.as_ref(),
    };
    // SAFETY: only reads.
    let likely = likely.and_then(|id| unsafe { all.GetDevice(&HSTRING::from(id)) }.ok());
    if let Some(device) = likely.and_then(|device| describe(all, &device, standard.as_deref()).ok())
        && (pick.is_some() || !spare || device.link == Link::Wire)
    {
        return Ok(device);
    }
    choose(&list(all, side)?, pick, spare).cloned().ok_or_else(nothing)
}

/// Whether the device `used` is still the right one. `chosen` is the same or the one that `used` stands in for. Asks for
/// little, because the stream waits meanwhile.
fn still_right(
    all: &IMMDeviceEnumerator,
    signals: &Signals,
    used: &Device,
    chosen: &Device,
    pick: Option<&Pick>,
) -> bool {
    let another_standard = signals.another_standard.swap(false, SeqCst);
    active(all, &used.id)
        && match pick {
            Some(pick) if pick.id == chosen.id || pick.name == chosen.name => true,
            Some(pick) if active(all, &pick.id) => false,
            _ => !another_standard,
        }
}

fn flow(side: Side) -> EDataFlow {
    if side == Side::Microphone { eCapture } else { eRender }
}

/// Takes over a text that Windows has made.
fn text(from_windows: PWSTR) -> String {
    // SAFETY: Windows has made the text for the caller, ends it with a zero, and wants it to be freed like this.
    unsafe {
        let text = from_windows.to_string().unwrap_or_default();
        CoTaskMemFree(Some(from_windows.0.cast::<c_void>()));
        text
    }
}

fn list(all: &IMMDeviceEnumerator, side: Side) -> Result<Vec<Device>> {
    let standard = standard(all, side);
    // SAFETY: the calls only read.
    unsafe {
        let found = all.EnumAudioEndpoints(flow(side), DEVICE_STATE_ACTIVE)?;
        let devices = (0..found.GetCount()?).filter_map(|number| found.Item(number).ok());
        // One that has just been pulled out is left away.
        Ok(devices.filter_map(|device| describe(all, &device, standard.as_deref()).ok()).collect())
    }
}

fn describe(all: &IMMDeviceEnumerator, device: &IMMDevice, standard: Option<&str>) -> Result<Device> {
    // SAFETY: only reads, and `text` takes over what comes.
    let id = text(unsafe { device.GetId() }?);
    Ok(Device {
        name: property(device, &PKEY_Device_FriendlyName).map(|name| words(&name)).unwrap_or_default(),
        microphone: property(device, &PKEY_AudioEndpoint_FormFactor)
            .and_then(|form| u32::try_from(&form))
            .is_ok_and(|form| i32::try_from(form) == Ok(FormFactorMicrophone.0)),
        standard: standard == Some(id.as_str()),
        link: link(all, device),
        container: property(device, &PKEY_Device_ContainerId).map_or(0, |id| guid(&id)),
        id,
    })
}

fn property(device: &IMMDevice, key: &PROPERTYKEY) -> Result<PROPVARIANT> {
    // SAFETY: the calls only read, and the value frees itself.
    unsafe { device.OpenPropertyStore(STGM_READ)?.GetValue(key) }
}

fn guid(value: &PROPVARIANT) -> u128 {
    // SAFETY: the type says that the value is a pointer to a GUID, which lives as long as the value.
    unsafe {
        let inside = &value.Anonymous.Anonymous;
        let id = inside.Anonymous.puuid;
        if inside.vt == VT_CLSID && !id.is_null() { (*id).to_u128() } else { 0 }
    }
}

fn words(value: &PROPVARIANT) -> String {
    // SAFETY: the type says that the value is a text that ends with a zero, and it lives as long as the value.
    unsafe {
        let inside = &value.Anonymous.Anonymous;
        let text = inside.Anonymous.pwszVal;
        if inside.vt == VT_LPWSTR && !text.is_null() { text.to_string().unwrap_or_default() } else { String::new() }
    }
}

/// How a device is connected. Its own properties do not say it, but those of the part behind it do.
fn link(all: &IMMDeviceEnumerator, device: &IMMDevice) -> Link {
    // SAFETY: the calls only read, and `text` takes over what they make.
    let part = unsafe {
        device
            .Activate::<IDeviceTopology>(CLSCTX_ALL, None)
            .and_then(|parts| parts.GetConnector(0)?.GetDeviceIdConnectedTo())
            .and_then(|id| all.GetDevice(&HSTRING::from(text(id))))
            .and_then(|part| property(&part, &PKEY_Device_InstanceId))
    };
    let part = part.map(|part| words(&part).to_ascii_uppercase()).unwrap_or_default();
    if part.starts_with("BTHHFENUM\\") {
        Link::HandsFree
    } else if part.starts_with("BTH") {
        Link::Bluetooth
    } else {
        Link::Wire
    }
}

// The streams.

/// Windows converts what the app gives to the loudspeaker. For microphones, this way does not work: the call succeeds, and some
/// common ones then give nothing but silence.
const CONVERTED: u32 =
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

/// How a stream writes its samples. The second one says more about the first, if there is more to say.
struct Format(WAVEFORMATEXTENSIBLE);

/// Kinds of samples, as Windows numbers them.
const WHOLE: u32 = 1;
const FLOATING: u32 = 3;

impl Format {
    fn mono(rate: u32) -> Self {
        let format = WAVEFORMATEX {
            wFormatTag: u16::try_from(WAVE_FORMAT_PCM).unwrap_or(1),
            nChannels: 1,
            nSamplesPerSec: rate,
            nAvgBytesPerSec: rate * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        Self(WAVEFORMATEXTENSIBLE { Format: format, ..Default::default() })
    }

    /// The one that the device has inside Windows, mostly with 48,000 floating samples a second.
    fn own(client: &IAudioClient2) -> Result<Self> {
        // SAFETY: Windows gives a format that is as long as it says, and wants it to be freed like this.
        unsafe {
            let given = client.GetMixFormat()?;
            let extended =
                usize::from((*given).cbSize) + size_of::<WAVEFORMATEX>() >= size_of::<WAVEFORMATEXTENSIBLE>();
            let format = if extended {
                given.cast::<WAVEFORMATEXTENSIBLE>().read_unaligned()
            } else {
                WAVEFORMATEXTENSIBLE { Format: given.read_unaligned(), ..Default::default() }
            };
            CoTaskMemFree(Some(given.cast_const().cast()));
            Ok(Self(format))
        }
    }

    fn for_windows(&self) -> *const WAVEFORMATEX {
        (&raw const self.0).cast()
    }

    fn rate(&self) -> u32 {
        self.0.Format.nSamplesPerSec.max(1)
    }

    /// One sample of every channel, in bytes.
    fn frame(&self) -> usize {
        usize::from(self.0.Format.nBlockAlign).max(1)
    }

    /// Mixes all channels to one, with samples between -1 and 1.
    fn read(&self, bytes: &[u8], into: &mut Vec<f32>) {
        let (tag, extension) = (u32::from(self.0.Format.wFormatTag), self.0.SubFormat.data1);
        let kind = if tag == WHOLE || tag == FLOATING { tag } else { extension };
        let sample: fn(&[u8]) -> f32 = match (kind, self.0.Format.wBitsPerSample) {
            (FLOATING, 32) => |b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]),
            (WHOLE, 16) => |b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32_768.0,
            #[expect(clippy::cast_precision_loss, reason = "nobody hears the difference")]
            (WHOLE, 24) => |b| i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2_147_483_648.0,
            #[expect(clippy::cast_precision_loss, reason = "nobody hears the difference")]
            (WHOLE, 32) => |b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32 / 2_147_483_648.0,
            _ => |_| 0.0,
        };
        let channels = self.0.Format.nChannels.max(1);
        let size = (self.frame() / usize::from(channels)).max(1);
        into.extend(bytes.chunks_exact(self.frame()).map(|frame| {
            frame.chunks_exact(size).take(channels.into()).map(sample).sum::<f32>() / f32::from(channels)
        }));
    }
}

/// A connection to a device. Windows converts between 16-bit samples in one channel and what the device wants.
struct Stream {
    client: IAudioClient2,
    sound: Signal,
    format: Format,
    /// How many samples fit in, and how many Windows takes or gives in one round.
    room: u32,
    round: u32,
}

/// What a stream is for.
enum Use {
    /// Windows converts 16-bit samples in one channel, with this rate.
    Play(u32),
    /// The stream has the device's own format.
    Record(Option<AudioClientProperties>),
    /// The same, for everything that all programs play on a loudspeaker. It gives no signs, so somebody has to look.
    Overhear,
}

impl Stream {
    fn open(all: &IMMDeviceEnumerator, id: &str, wanted: Use) -> Result<Self> {
        let sound = Signal::new()?;
        // SAFETY: the format and the properties live until the calls are over. The event lives as long as the stream, and
        // a stream is dropped before its event, because it comes first in the struct.
        unsafe {
            // By its id, also when it is the standard one: a device that was asked for as the one for calls makes Windows
            // turn down all other sounds.
            let client: IAudioClient2 = all.GetDevice(&HSTRING::from(id))?.Activate(CLSCTX_ALL, None)?;
            let (format, flags) = match wanted {
                Use::Play(rate) => (Format::mono(rate), CONVERTED),
                Use::Record(properties) => {
                    if let Some(properties) = properties {
                        client.SetClientProperties(&raw const properties)?;
                    }
                    (Format::own(&client)?, AUDCLNT_STREAMFLAGS_EVENTCALLBACK)
                }
                Use::Overhear => (Format::own(&client)?, AUDCLNT_STREAMFLAGS_LOOPBACK),
            };
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER, 0, format.for_windows(), None)?;
            if flags & AUDCLNT_STREAMFLAGS_EVENTCALLBACK != 0 {
                client.SetEventHandle(sound.handle())?;
            }
            let (room, mut round) = (client.GetBufferSize()?, 0);
            client.GetDevicePeriod(Some(&raw mut round), None)?;
            let round = u32::try_from(round * i64::from(format.rate()) / 10_000_000).unwrap_or(0) + 1;
            Ok(Self { client, sound, format, room, round })
        }
    }
}

impl Stream {
    fn start(&self) -> Result<()> {
        // SAFETY: the stream is initialised and has its event.
        unsafe { self.client.Start() }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: the stream is initialised. It may have stopped already.
        let _ = unsafe { self.client.Stop() };
    }
}

/// What comes from a stream.
struct Capture {
    /// It has to go before the stream that it belongs to.
    client: IAudioCaptureClient,
    stream: Stream,
    /// A copy of one part, so that Windows gets its memory back at once.
    part: Vec<f32>,
}

impl Capture {
    fn new(stream: Stream) -> Result<Self> {
        // SAFETY: the stream is initialised.
        let client = unsafe { stream.client.GetService() }?;
        Ok(Self { client, stream, part: Vec::new() })
    }

    /// Hands on everything that has come, in parts of any length, mostly 10 ms, each with its rate and the time of its first
    /// sample. Says whether there was anything.
    fn read(&mut self, mut take: impl FnMut(&[f32], u32, Ticks)) -> Result<bool> {
        let (mut some, rate) = (false, self.stream.format.rate());
        // SAFETY: only reads a number.
        while unsafe { self.client.GetNextPacketSize() }? > 0 {
            let (mut data, mut count, mut flags, mut at) = (null_mut(), 0, 0, 0);
            // SAFETY: what Windows gives is copied before it is given back, and has the format of the stream.
            let silent = unsafe {
                let (data, count, flags) = (&raw mut data, &raw mut count, &raw mut flags);
                self.client.GetBuffer(data, count, flags, None, Some(&raw mut at))?;
                // For a silent part, the memory can hold anything.
                let silent = *flags & AUDCLNT_BUFFERFLAGS_SILENT.0.cast_unsigned() != 0 || (*data).is_null();
                self.part.clear();
                if !silent {
                    let bytes =
                        slice::from_raw_parts((*data).cast_const(), *count as usize * self.stream.format.frame());
                    self.stream.format.read(bytes, &mut self.part);
                }
                self.client.ReleaseBuffer(*count)?;
                silent
            };
            if silent {
                self.part.resize(count as usize, 0.0);
            }
            // Some drivers have a clock of their own, and some do not know the time.
            let unsure = flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0.cast_unsigned() != 0;
            let latest = now() - u64::from(count) * 10_000_000 / u64::from(rate);
            let at = if unsure || at.abs_diff(latest) > 5_000_000 { latest } else { at };
            some = true;
            take(&self.part, rate, at);
        }
        Ok(some)
    }
}

struct Recording {
    capture: Capture,
    echo_free: bool,
    /// Something else than perfect silence has come.
    alive: bool,
}

impl Recording {
    fn new(stream: Stream, echo_free: bool) -> Result<Self> {
        Ok(Self { capture: Capture::new(stream)?, echo_free, alive: false })
    }

    fn open(all: &IMMDeviceEnumerator, device: &Device, treatment: Treatment) -> Result<Self> {
        if treatment == Treatment::Call
            && let Ok(recording) = Self::as_for_a_call(all, device)
        {
            return Ok(recording);
        }
        let can_do_without = || {
            // SAFETY: only reads.
            let device = unsafe { all.GetDevice(&HSTRING::from(&device.id)) }?;
            bool::try_from(&property(&device, &PKEY_Devices_AudioDevice_RawProcessingSupported)?)
        };
        if treatment != Treatment::Usual && can_do_without().unwrap_or(false) {
            let properties = AudioClientProperties {
                cbSize: u32::try_from(size_of::<AudioClientProperties>()).unwrap_or_default(),
                eCategory: AudioCategory_Other,
                Options: AUDCLNT_STREAMOPTIONS_RAW,
                ..Default::default()
            };
            if let Ok(stream) = Stream::open(all, &device.id, Use::Record(Some(properties))) {
                return Self::new(stream, false);
            }
        }
        Self::new(Stream::open(all, &device.id, Use::Record(None))?, false)
    }

    /// With the echo canceller of Windows. Fails if there is none, or if other programs would be turned down for it.
    fn as_for_a_call(all: &IMMDeviceEnumerator, device: &Device) -> Result<Self> {
        if !windows_11() {
            return Err(AUDCLNT_E_EFFECT_NOT_AVAILABLE.into());
        }
        let properties = AudioClientProperties {
            cbSize: u32::try_from(size_of::<AudioClientProperties>()).unwrap_or_default(),
            eCategory: AudioCategory_Communications,
            Options: AUDCLNT_STREAMOPTIONS_NONE,
            ..Default::default()
        };
        let stream = Stream::open(all, &device.id, Use::Record(Some(properties)))?;
        // SAFETY: the stream is initialised and does not run yet. The list of effects is read before it is freed.
        let echo_free = unsafe {
            let others: IAudioClientDuckingControl = stream.client.GetService()?;
            others.SetDuckingOptionsForCurrentStream(AUDIO_DUCKING_OPTIONS_DO_NOT_DUCK_OTHER_STREAMS)?;
            let (mut effects, mut count): (*mut AUDIO_EFFECT, _) = (null_mut(), 0);
            stream.client.GetService::<IAudioEffectsManager>()?.GetAudioEffects(&raw mut effects, &raw mut count)?;
            let all = if effects.is_null() { &[] } else { slice::from_raw_parts(effects, count as usize) };
            let cancels = |e: &AUDIO_EFFECT| e.id == AUDIO_EFFECT_TYPE_ACOUSTIC_ECHO_CANCELLATION;
            let echo_free = all.iter().any(|e| cancels(e) && e.state == AUDIO_EFFECT_STATE_ON);
            CoTaskMemFree(Some(effects.cast_const().cast()));
            echo_free
        };
        if echo_free { Self::new(stream, true) } else { Err(AUDCLNT_E_EFFECT_NOT_AVAILABLE.into()) }
    }

    /// Hands on everything that has come, and says whether that was a sign of life. Perfect silence is one only for a microphone
    /// that has `proven` to work, because some of them take away all noise.
    fn read(&mut self, proven: bool, tell: &mut impl FnMut(FromMicrophone)) -> Result<bool> {
        let alive = &mut self.alive;
        let some = self.capture.read(|samples, rate, at| {
            *alive |= samples.iter().any(|sample| *sample != 0.0);
            tell(FromMicrophone::Sound { samples, rate, at });
        })?;
        Ok(some && (self.alive || proven))
    }
}

struct Playing {
    /// They have to go before the stream that they belong to.
    render: IAudioRenderClient,
    clock: IAudioClock,
    stream: Stream,
    rate: u32,
    /// Steps of the clock in a second.
    pace: u64,
    /// How many rounds it has in advance while the assistant speaks, and whether the assistant has spoken in the last one.
    ahead: u32,
    speaks: bool,
    part: Vec<i16>,
    /// Everything that the loudspeaker plays, so that a film in the background does not count as somebody who speaks. And for
    /// how many rounds in a row it did not come in time, or was silent although the assistant spoke.
    all: Option<Capture>,
    late: u32,
    deaf: u32,
    /// Without it, the app's own sound has to do. This was not told yet, and so many samples were. The time of the first ones
    /// is only known when the loudspeaker runs.
    untold: Vec<f32>,
    told: u64,
    anew: bool,
}

impl Playing {
    fn open(all: &IMMDeviceEnumerator, device: &Device, rate: u32) -> Result<Self> {
        let stream = Stream::open(all, &device.id, Use::Play(rate))?;
        let everything = Stream::open(all, &device.id, Use::Overhear).and_then(Capture::new);
        let everything = everything.and_then(|all| all.stream.start().map(|()| all)).ok();
        // SAFETY: the stream is initialised.
        unsafe {
            // During a call, Windows turns down all other sounds. Not this one.
            let _ = stream
                .client
                .GetService::<IAudioSessionControl>()
                .and_then(|session| session.cast::<IAudioSessionControl2>()?.SetDuckingPreference(true));
            let (render, clock): (_, IAudioClock) = (stream.client.GetService()?, stream.client.GetService()?);
            let pace = clock.GetFrequency()?.max(1);
            let (part, untold) = (Vec::new(), Vec::new());
            let (ahead, speaks, late, deaf, told, anew) = (AHEAD.load(SeqCst), false, 0, 0, 0, true);
            let all = everything;
            Ok(Self { render, clock, stream, rate, pace, ahead, speaks, part, all, late, deaf, untold, told, anew })
        }
    }

    /// Starts with something in store, because otherwise the first moment has a gap.
    fn begin(&mut self, mouth: &Mouth, tell: &mut impl FnMut(FromSpeaker)) -> Result<()> {
        self.supply(mouth, tell)?;
        self.stream.start()
    }

    /// Which sample is heard now, and when Windows has looked.
    fn position(&self) -> Result<(u64, Ticks)> {
        let (mut position, mut at) = (0, 0);
        // SAFETY: Windows writes only into the two numbers.
        unsafe { self.clock.GetPosition(&raw mut position, Some(&raw mut at)) }?;
        let samples = u128::from(position) * u128::from(self.rate) / u128::from(self.pace);
        // The time of a stream that does not run yet says nothing.
        let at = if position == 0 || at.abs_diff(now()) > 5_000_000 { now() } else { at };
        Ok((u64::try_from(samples).unwrap_or(0), at))
    }

    /// Gives Windows what it needs next, and says whether it needed anything.
    fn supply(&mut self, mouth: &Mouth, tell: &mut impl FnMut(FromSpeaker)) -> Result<bool> {
        let (position, looked) = self.position()?;
        let news = mouth.played(position, looked);
        // SAFETY: only reads a number.
        let waiting = unsafe { self.stream.client.GetCurrentPadding() }?;
        if waiting == 0 && position > 0 {
            if self.speaks {
                self.ahead = (self.ahead + MORE_AHEAD).min(MOST_AHEAD);
                AHEAD.store(self.ahead, SeqCst);
                tell(FromSpeaker::Dry(self.ahead));
            }
            // There was a gap, and what comes now is heard later than what has come before would say.
            self.anew = self.all.is_none();
        }
        self.speaks = mouth.speaks();
        let round = self.stream.round;
        let ahead = if self.speaks {
            (self.rate * self.ahead / 1_000).max(round * LEAST_ROUNDS)
        } else {
            round * SILENCE_AHEAD
        };
        let ahead = ahead.min(self.stream.room);
        self.part.resize(ahead.saturating_sub(waiting) as usize, 0);
        if !self.part.is_empty() {
            mouth.fill(&mut self.part);
            tell(FromSpeaker::Sound { samples: &self.part });
            mouth.soften(&mut self.part);
            let count = u32::try_from(self.part.len()).unwrap_or(0);
            // SAFETY: Windows gives room for as many samples as it was asked for, and gets them back filled.
            unsafe {
                let room = self.render.GetBuffer(count)?.cast::<i16>();
                slice::from_raw_parts_mut(room, self.part.len()).copy_from_slice(&self.part);
                self.render.ReleaseBuffer(count, 0)?;
            }
            self.untold.extend(self.part.iter().map(|sample| f32::from(*sample) / 32_768.0));
        }
        self.tell_what_is_played(position, looked, tell)?;
        if !news.is_empty() {
            tell(FromSpeaker::News(news));
        }
        Ok(!self.part.is_empty())
    }

    /// Everything that all programs play, or only what this one plays if Windows does not say more.
    fn tell_what_is_played(&mut self, position: u64, looked: Ticks, tell: &mut impl FnMut(FromSpeaker)) -> Result<()> {
        if let Some(all) = &mut self.all {
            let (anew, now) = (&mut self.anew, now());
            let (mut late, mut silent) = (false, true);
            let some = all.read(|samples, rate, at| {
                late |= now.saturating_sub(at + samples.len() as u64 * 10_000_000 / u64::from(rate)) > TOO_LATE;
                silent &= samples.iter().all(|sample| *sample == 0.0);
                tell(FromSpeaker::Played { samples, rate, at, anew: std::mem::take(anew) });
            })?;
            let speaks = self.part.iter().any(|sample| sample.saturating_abs() > LOUD);
            // A single gap says nothing, and there are some in every long silence.
            self.late = if some && !late { 0 } else { self.late + 1 };
            self.deaf = match (some && !late, silent) {
                (true, false) => 0,
                (true, true) if speaks => self.deaf + 1,
                _ => self.deaf,
            };
            if self.late.max(self.deaf) > DEAF_ROUNDS {
                (self.all, self.anew) = (None, true);
                tell(FromSpeaker::Alone { late: self.late > DEAF_ROUNDS });
            }
        }
        if position > 0 && !self.untold.is_empty() {
            if self.all.is_none() {
                let time = |samples: u64| samples * 10_000_000 / u64::from(self.rate);
                let at = (looked + time(self.told)).saturating_sub(time(position));
                let anew = std::mem::take(&mut self.anew);
                tell(FromSpeaker::Played { samples: &self.untold, rate: self.rate, at, anew });
            }
            self.told += self.untold.len() as u64;
            self.untold.clear();
        }
        Ok(())
    }

    /// Silence at once: Windows forgets what it has not played yet, and the stream goes on from 0.
    fn silence(&mut self, mouth: &Mouth, tell: &mut impl FnMut(FromSpeaker)) -> Result<bool> {
        // SAFETY: the stream is initialised, and nothing of it is being written at the moment.
        unsafe { self.stream.client.Stop() }?;
        let (position, looked) = self.position()?;
        // SAFETY: as above, and the stream has stopped.
        unsafe { self.stream.client.Reset() }?;
        let news = mouth.cut(position, looked);
        self.untold.clear();
        (self.told, self.anew) = (0, self.all.is_none());
        self.begin(mouth, tell)?;
        if !news.is_empty() {
            tell(FromSpeaker::News(news));
        }
        Ok(true)
    }
}
