//! The ears and the mouth of the app on this PC (spec 8.1). Microphone and loudspeaker are open only while a conversation goes
//! on or something is said. What is heard goes to the conversation as events.

#![cfg(windows)]

mod wasapi;

use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
    },
    time::Duration,
};

use beckon_core::{
    chimes,
    devices::{Device, Pick, Side},
    ears::Ears,
    echo::Whose,
    level::Level,
    mouth::{Mouth, Ticks},
    preferences::Preferences,
    talk::{Chime, Deaf, Event, Mode},
};
use serde::Serialize;
use tokio::{sync::mpsc::UnboundedSender, time::Instant};

use self::wasapi::{FromMicrophone, FromSpeaker, Learned, Microphone, Problem, Speaker, Treatment, Wish};

/// Samples a second in what the server sends (8.2).
const SPEAKS: u32 = 24_000;
/// The orb moves with every 20 ms of what the assistant says.
const LEVEL_PIECE: usize = SPEAKS as usize / 50;
/// The loudspeaker gets that 80 ms before it is heard (`wasapi::SPEECH_AHEAD`). The orb waits for half of them, and has 50 ms to move.
const ORB_WAITS: usize = 2;
/// The loudspeaker is closed when nothing was played for so long. Opening it again takes a moment.
const RESTS_AFTER: Ticks = 3 * 10_000_000;

/// Which devices the user has picked. Without one, it is the one that Windows uses.
#[derive(Clone, Default, PartialEq)]
pub struct Chosen {
    pub microphone: Option<Pick>,
    pub speaker: Option<Pick>,
}

impl From<&Preferences> for Chosen {
    fn from(preferences: &Preferences) -> Self {
        Self { microphone: preferences.microphone.clone(), speaker: preferences.speaker.clone() }
    }
}

#[derive(Serialize)]
pub struct Devices {
    microphones: Vec<Pick>,
    speakers: Vec<Pick>,
}

/// The devices that the user can pick. Can take a moment.
pub fn devices() -> Devices {
    let all = |side| {
        let found = wasapi::devices(side).unwrap_or_default();
        found.into_iter().map(|Device { id, name, .. }| Pick { id, name }).collect()
    };
    Devices { microphones: all(Side::Microphone), speakers: all(Side::Speaker) }
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

type ShowLevel = dyn Fn(Mode, f32) + Send + Sync;
type Note = dyn Fn(&'static str, &str) + Send + Sync;

/// What is open at the moment.
#[derive(Default)]
struct Open {
    chosen: Chosen,
    microphone: Option<Microphone>,
    speaker: Option<Speaker>,
}

struct Inside {
    open: Mutex<Open>,
    mouth: Arc<Mouth>,
    ears: Mutex<Ears>,
    events: UnboundedSender<Event>,
    /// How loud it is while somebody listens or speaks.
    level: Box<ShowLevel>,
    /// Writes down what happens to the devices, without their names, because those can hold the name of a person.
    note: Box<Note>,
    /// The beginning of all times in the events, on both clocks.
    start: (Instant, Ticks),
    learned: Learned,
    /// Counts how often the microphone was opened. What still comes from an earlier time does not count any more.
    listening: AtomicU32,
    /// There is no loudspeaker, or it does not work.
    voiceless: AtomicBool,
}

/// The part of the app that listens and speaks.
#[derive(Clone)]
pub struct Sound(Arc<Inside>);

impl Sound {
    /// All times in the events count from `start`.
    pub fn new(
        chosen: Chosen,
        start: Instant,
        events: UnboundedSender<Event>,
        level: impl Fn(Mode, f32) + Send + Sync + 'static,
        note: impl Fn(&'static str, &str) + Send + Sync + 'static,
    ) -> Self {
        let now = wasapi::now().saturating_sub(ticks(start.elapsed()));
        Self(Arc::new(Inside {
            open: Mutex::new(Open { chosen, ..Open::default() }),
            mouth: Arc::new(Mouth::new(SPEAKS)),
            ears: Mutex::default(),
            events,
            level: Box::new(level),
            note: Box::new(note),
            start: (start, now),
            learned: Learned::default(),
            listening: AtomicU32::new(0),
            voiceless: AtomicBool::new(false),
        }))
    }

    /// How loud the assistant speaks, in percent.
    pub fn set_volume(&self, percent: u8) {
        self.0.mouth.set_volume(percent);
    }

    /// Plays something that belongs to no conversation: 24,000 samples a second, 16 bits, mono. Silence it with `hush`.
    pub fn play(&self, sound: &[u8]) {
        self.hush();
        self.speak(sound, false);
        self.finish();
    }

    /// The user has picked other devices. They count from now on.
    pub fn choose(&self, chosen: Chosen) {
        let open = &mut *locked(&self.0.open);
        if open.chosen == chosen {
            return;
        }
        open.chosen = chosen;
        if open.speaker.take().is_some() {
            self.open_speaker(open);
        }
        if open.microphone.take().is_some() {
            self.open_microphone(open);
        }
    }

    // What the conversation wants.

    pub fn listen(&self) {
        let open = &mut *locked(&self.0.open);
        // The loudspeaker first: the ears have to know from the beginning what comes out of it.
        self.open_speaker(open);
        // One that had a problem is tried again now, while the user is still speaking.
        if self.0.voiceless.load(SeqCst)
            && let Some(speaker) = &open.speaker
        {
            speaker.hurry();
        }
        self.open_microphone(open);
    }

    pub fn stop_listening(&self) {
        self.0.listening.fetch_add(1, SeqCst);
        let open = &mut *locked(&self.0.open);
        open.microphone = None;
        if let Some(speaker) = &open.speaker {
            speaker.microphone_in_use(None);
        }
    }

    pub fn speak(&self, sound: &[u8], ready: bool) {
        self.0.mouth.add(sound, ready);
        self.open_speaker(&mut locked(&self.0.open));
        self.0.speak_without_a_speaker();
    }

    pub fn finish(&self) {
        self.0.mouth.finish();
        self.0.speak_without_a_speaker();
    }

    pub fn pause(&self) {
        self.0.mouth.pause();
        self.hurry();
    }

    pub fn go_on(&self) {
        self.0.mouth.go_on();
    }

    pub fn somebody_spoke(&self) {
        locked(&self.0.ears).somebody_spoke();
    }

    /// The assistant has fallen silent because somebody seemed to speak over it, and then there was nobody.
    pub fn nobody_spoke(&self) {
        locked(&self.0.ears).nobody_spoke();
    }

    pub fn hush(&self) -> u32 {
        let heard = self.0.mouth.hush(wasapi::now());
        self.hurry();
        heard
    }

    /// Lets go of the microphone and the loudspeaker at once, because the PC is going to sleep. An open one keeps a laptop awake.
    pub fn rest(&self) {
        self.stop_listening();
        self.hush();
        locked(&self.0.open).speaker = None;
    }

    pub fn chime(&self, chime: Chime) {
        self.0.mouth.chime(&chimes::of(chime, SPEAKS));
        self.open_speaker(&mut locked(&self.0.open));
    }

    fn hurry(&self) {
        if let Some(speaker) = &locked(&self.0.open).speaker {
            speaker.hurry();
        }
    }

    // The devices. What they tell comes on their own threads.

    fn open_microphone(&self, open: &mut Open) {
        let number = self.0.listening.fetch_add(1, SeqCst) + 1;
        locked(&self.0.ears).begin_anew();
        let wish = Wish {
            pick: open.chosen.microphone.clone(),
            spare_headset: true,
            treatments: &[Treatment::Raw, Treatment::Usual, Treatment::Call],
            learned: self.0.learned.clone(),
        };
        let (inside, mut level, mut over) = (Arc::downgrade(&self.0), Level::default(), false);
        let hear = move |what: FromMicrophone| {
            let Some(inside) = inside.upgrade().filter(|inside| inside.listening.load(SeqCst) == number) else {
                return;
            };
            match what {
                FromMicrophone::Open { device, echo_free } => {
                    let echo = if echo_free { " echo-free" } else { "" };
                    (inside.note)("microphone.open", &format!("{:?}{echo}", device.link));
                    locked(&inside.ears).use_microphone(&device.id);
                    if let Some(speaker) = &locked(&inside.open).speaker {
                        speaker.microphone_in_use(Some(device.clone()));
                    }
                }
                FromMicrophone::Sound { samples, rate, at } => {
                    let mut ears = locked(&inside.ears);
                    let pieces = ears.hear(samples, rate, at, inside.mouth.speaks());
                    // If the assistant ever falls silent although nobody has spoken, one finds here how sure it was.
                    for piece in &pieces {
                        let now = piece.whose == Whose::OverIt;
                        if now && !over {
                            (inside.note)("voice.over", &ears.how_sure());
                        }
                        over = now;
                    }
                    drop(ears);
                    for piece in pieces {
                        (inside.level)(Mode::Listening, level.hear(&piece.sound));
                        let at = inside.since(piece.ends);
                        inside.tell(Event::Heard { piece, at });
                    }
                }
                FromMicrophone::Problem(problem) => {
                    (inside.note)("microphone.problem", &problem.code());
                    inside.tell(Event::Deaf(match problem {
                        Problem::NoDevice => Deaf::Missing,
                        Problem::Blocked => Deaf::Blocked,
                        Problem::InUse | Problem::NoService | Problem::Other(_) => Deaf::Broken,
                    }));
                }
            }
        };
        match Microphone::open(wish, hear) {
            Ok(microphone) => open.microphone = Some(microphone),
            Err(_) => self.0.tell(Event::Deaf(Deaf::Broken)),
        }
    }

    fn open_speaker(&self, open: &mut Open) {
        if open.speaker.is_some() {
            return;
        }
        // The last one had a problem perhaps. Whether this one works will be seen.
        self.0.voiceless.store(false, SeqCst);
        let inside = Arc::downgrade(&self.0);
        let (mut level, mut kept, mut used) = (Level::default(), Vec::new(), wasapi::now());
        let mut coming = VecDeque::with_capacity(ORB_WAITS + 1);
        let hear = move |what: FromSpeaker| {
            let Some(inside) = inside.upgrade() else { return };
            match what {
                FromSpeaker::Open { device, overhears } => {
                    let alone = if overhears { "" } else { " alone" };
                    (inside.note)("speaker.open", &format!("{:?}{alone}", device.link));
                    locked(&inside.ears).use_speaker(&device.id);
                    inside.voiceless.store(false, SeqCst);
                }
                // Now a film in the background counts as somebody who speaks. Whoever looks for the reason finds it here.
                FromSpeaker::Alone { late } => (inside.note)("speaker.alone", if late { "late" } else { "silent" }),
                FromSpeaker::Played { samples, rate, at, anew } => {
                    locked(&inside.ears).echo(samples, rate, at, anew);
                }
                FromSpeaker::Sound { samples } => {
                    kept.extend_from_slice(samples);
                    let (pieces, rest) = kept.as_chunks::<LEVEL_PIECE>();
                    for piece in pieces {
                        coming.push_back(level.hear(piece));
                        if coming.len() > ORB_WAITS
                            && let Some(level) = coming.pop_front()
                        {
                            (inside.level)(Mode::Speaking, level);
                        }
                    }
                    kept = rest.to_vec();
                    inside.rest_if_nothing_is_said(&mut used);
                }
                FromSpeaker::News(news) => news.into_iter().for_each(|one| inside.tell(one.into())),
                FromSpeaker::Dry(ahead) => {
                    (inside.note)("speaker.dry", &ahead.to_string());
                    inside.tell(Event::Gap);
                }
                FromSpeaker::Problem(problem) => {
                    if !inside.voiceless.swap(true, SeqCst) {
                        (inside.note)("speaker.problem", &problem.code());
                    }
                    inside.speak_without_a_speaker();
                    // Otherwise it would try for hours what nobody needs any more.
                    inside.rest_if_nothing_is_said(&mut used);
                }
            }
        };
        match Speaker::open(open.chosen.speaker.clone(), self.0.mouth.clone(), SPEAKS, hear) {
            Ok(speaker) => open.speaker = Some(speaker),
            Err(_) => self.0.voiceless.store(true, SeqCst),
        }
    }
}

impl Inside {
    fn tell(&self, event: Event) {
        let _ = self.events.send(event);
    }

    /// A time of the sound card, as the conversation counts it.
    fn since(&self, at: Ticks) -> Duration {
        Duration::from_nanos(at.saturating_sub(self.start.1).saturating_mul(100))
    }

    /// Without a loudspeaker, the user reads the reply. Then nobody has to wait until it would have been spoken.
    fn speak_without_a_speaker(&self) {
        if self.voiceless.load(SeqCst) {
            self.mouth.nobody_plays().into_iter().for_each(|one| self.tell(one.into()));
        }
    }

    /// Closes the loudspeaker when nobody has needed it for a while. An open one keeps the PC from resting.
    fn rest_if_nothing_is_said(&self, used: &mut Ticks) {
        let now = wasapi::now();
        // Whoever holds this lock is using the loudspeaker right now.
        let Ok(mut open) = self.open.try_lock() else { return };
        if open.microphone.is_some() || !self.mouth.is_empty() {
            *used = now;
        } else if now.saturating_sub(*used) > RESTS_AFTER {
            open.speaker = None;
        }
    }
}

fn ticks(time: Duration) -> Ticks {
    u64::try_from(time.as_nanos() / 100).unwrap_or(0)
}
