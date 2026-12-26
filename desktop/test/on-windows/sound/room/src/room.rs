//! The person who speaks into the app's microphone, the ear that hears the app's loudspeaker, and the way from the one to the
//! other. The test asks for things, one question a line as JSON, and gets one line as the answer.
//!
//! All times are those of the app: when its microphone hears something, and when its loudspeaker plays something.

use std::{
    collections::VecDeque,
    io::BufRead,
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};
use windows::Win32::Media::Audio::{EDataFlow, eCapture, eRender};

use crate::{
    devices::{self, Ear, Kind, Mouth, Res, begin, find, now},
    sound::{Dice, Echo, RATE, from_db, rms, silence_in, sound_in, to_db, to_room_rate},
    tape::{LINE, SECOND, Tape, ticks},
    wav,
};

pub fn flow(word: &str) -> Res<EDataFlow> {
    match word {
        "plays" => Ok(eRender),
        "records" => Ok(eCapture),
        _ => Err("a device plays or records".to_owned()),
    }
}

struct Room {
    /// What the app's loudspeaker has played.
    speaker: Mutex<Tape>,
    person: Mutex<Person>,
    /// Why one of the two lines does not work any more.
    broken: Mutex<Option<String>>,
    /// To turn Windows' clock for sound into the time of day, in ms, which the test uses.
    midnight: f64,
}

#[derive(Default)]
struct Person {
    /// What is still to be said.
    words: VecDeque<f32>,
    /// When the app will hear the next sample that is not written yet.
    free_from: i64,
    echo: Option<Echo>,
    /// How much later the app's microphone hears what its loudspeaker plays, and the least that was possible lately.
    delay: i64,
    least_delay: i64,
    noise: f32,
}

/// A quiet room, in dB. No real microphone gives perfect silence, and the app would take that for a broken one.
const QUIET: f64 = -70.0;

fn noise(db: f64) -> f32 {
    from_db(db as f32) * 3f32.sqrt()
}

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(|broken| broken.into_inner())
}

impl Room {
    fn time_of_day(&self, when: i64) -> f64 {
        ((when as f64 / 10_000.0 + self.midnight) * 10.0).round() / 10.0
    }

    fn clock(&self, time_of_day: f64) -> i64 {
        ((time_of_day - self.midnight) * 10_000.0) as i64
    }

    /// Writes down what the app's loudspeaker plays, for as long as the program runs.
    fn listen(&self, from: &str) -> Res<()> {
        let ear = Ear::open(&find(eCapture, from)?, Kind::Own)?;
        loop {
            ear.listen(&mut |packet| {
                lock(&self.speaker).add(packet.place, packet.at - LINE, now(), packet.sound);
            })?;
        }
    }

    /// Speaks, for as long as the program runs: what the person says, the echo of the loudspeaker, and the noise of the room.
    fn speak(&self, into: &str) -> Res<()> {
        let mut mouth = Mouth::open(&find(eRender, into)?, Kind::Own)?;
        let (mut dice, mut echo_at) = (Dice::new(42), 0);
        loop {
            mouth.speak(&mut |at, sound| {
                let from = at + LINE;
                let to = from + ticks(sound.len());
                let person = &mut *lock(&self.person);
                let speaker = lock(&self.speaker);
                if !speaker.sound.is_empty() {
                    let newest = speaker.time(speaker.sound.len());
                    // One late moment is forgotten after a few seconds.
                    person.least_delay = (to - newest).max(person.least_delay - SECOND / 10_000);
                }
                if let Some(echo) = &mut person.echo {
                    // The times are not exact to the sample. Only a real difference may tear the echo.
                    let wanted = speaker.place(from - person.delay);
                    if wanted.abs_diff(echo_at) > RATE / 200 {
                        echo_at = wanted;
                    }
                    let played = speaker.part(echo_at, echo_at + sound.len());
                    sound.iter_mut().zip(played).for_each(|(s, p)| *s = echo.next(p));
                    echo_at += sound.len();
                }
                drop(speaker);
                for s in sound.iter_mut() {
                    *s += person.words.pop_front().unwrap_or(0.0) + person.noise * dice.roll();
                }
                person.free_from = to;
            })?;
        }
    }

    fn works(&self) -> Res<()> {
        lock(&self.broken).clone().map_or(Ok(()), Err)
    }

    /// Lets the person say something after everything else that is still to be said. Returns when that begins.
    fn say(&self, words: &[f32]) -> i64 {
        let mut person = lock(&self.person);
        let from = person.free_from.max(now()) + ticks(person.words.len());
        person.words.extend(words);
        from
    }

    /// What the app played between two times, and where it stands on the tape. Waits until the second time is over.
    fn heard(&self, from: i64, to: i64) -> Res<(usize, Vec<f32>)> {
        loop {
            self.works()?;
            let speaker = lock(&self.speaker);
            if speaker.time(speaker.sound.len()) >= to {
                let place = speaker.place(from);
                return Ok((place, speaker.part(place, speaker.place(to))));
            }
            drop(speaker);
            thread::sleep(Duration::from_millis(5));
        }
    }

    /// Waits for the first sound after `from`, or for the first silence that lasts for `quiet` samples.
    fn wait(&self, from: i64, within_ms: f64, quiet: Option<usize>, over_db: f32) -> Res<Option<i64>> {
        let end = from + (within_ms * 10_000.0) as i64;
        loop {
            let to = now().min(end);
            let (place, sound) = self.heard(from, to)?;
            let found = match quiet {
                None => sound_in(&sound, over_db).map(|(first, _)| first),
                Some(samples) => silence_in(&sound, over_db, samples),
            };
            if found.is_some() || to == end {
                return Ok(found.map(|at| lock(&self.speaker).time(place + at)));
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn answer(&self, ask: &Value) -> Res<Value> {
        self.works()?;
        let number = |name: &str| ask[name].as_f64();
        let word = |name: &str| ask[name].as_str().ok_or_else(|| format!("{name} is missing"));
        let over_db = number("over_db").unwrap_or(-50.0) as f32;
        let from = number("from_ms").map_or_else(now, |t| self.clock(t));
        let times = |found: Option<i64>| json!(found.map(|t| self.time_of_day(t)));
        Ok(match word("do")? {
            "say" => {
                let (sound, rate) = wav::read(Path::new(word("file")?)).map_err(|e| e.to_string())?;
                let gain = from_db(number("gain_db").unwrap_or(0.0) as f32);
                let words: Vec<f32> = to_room_rate(&sound, rate).iter().map(|s| s * gain).collect();
                // The silence at both ends of a recording is not what the person says.
                let (first, last) = sound_in(&words, over_db).ok_or("the recording is silent")?;
                let from = self.say(&words);
                json!({ "from_ms": self.time_of_day(from + ticks(first)), "to_ms": self.time_of_day(from + ticks(last)) })
            }
            "hush" => {
                lock(&self.person).words.clear();
                Value::Null
            }
            "room" => {
                let delay = (number("delay_ms").unwrap_or(120.0) * 10_000.0) as i64;
                // Made before the person has to wait, because it takes longer than the person may be silent.
                let echo =
                    number("echo_db").map(|db| Echo::new(db as f32, number("tail_ms").unwrap_or(200.0) as usize));
                let person = &mut *lock(&self.person);
                let least = person.least_delay / 10_000 + 1;
                if echo.is_some() && delay < person.least_delay {
                    return Err(format!("the echo needs at least {least} ms"));
                }
                (person.echo, person.delay) = (echo, delay);
                person.noise = noise(number("noise_db").unwrap_or(QUIET));
                json!({ "least_delay_ms": least })
            }
            "heard" => {
                let to = number("to_ms").map_or_else(now, |t| self.clock(t));
                let (place, sound) = self.heard(from, to)?;
                if let Some(file) = ask["file"].as_str() {
                    wav::write(Path::new(file), &sound, RATE).map_err(|e| e.to_string())?;
                }
                let at = |found: usize| self.time_of_day(lock(&self.speaker).time(place + found));
                let ends = sound_in(&sound, over_db);
                json!({ "level_db": to_db(rms(&sound)), "first_ms": ends.map(|e| at(e.0)), "last_ms": ends.map(|e| at(e.1)) })
            }
            "wait_for_sound" => times(self.wait(from, number("within_ms").unwrap_or(10_000.0), None, over_db)?),
            "wait_for_silence" => {
                let quiet = number("quiet_ms").unwrap_or(500.0) as usize * RATE / 1_000;
                times(self.wait(from, number("within_ms").unwrap_or(30_000.0), Some(quiet), over_db)?)
            }
            "devices" => devices::list()?,
            "standard" => devices::make_standard(flow(word("does")?)?, word("name")?).map(|()| Value::Null)?,
            _ => return Err("unknown question".to_owned()),
        })
    }
}

/// `into` is the line of the app's microphone, and `from` the one of its loudspeaker.
pub fn serve(into: &str, from: &str) -> Res<Value> {
    let day = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |t| t.as_secs_f64() * 1_000.0);
    let mut speaker = Tape::default();
    // Room for half an hour, because moving a long tape to another place would keep both lines waiting.
    speaker.sound.reserve(1_800 * RATE);
    let room = Arc::new(Room {
        speaker: Mutex::new(speaker),
        person: Mutex::new(Person { noise: noise(QUIET), ..Person::default() }),
        broken: Mutex::default(),
        midnight: day - now() as f64 / 10_000.0,
    });
    let start = |work: fn(&Room, &str) -> Res<()>, line: &str| {
        let (room, line) = (room.clone(), line.to_owned());
        thread::spawn(move || {
            begin();
            let error = work(&room, &line).err();
            *lock(&room.broken) = error.map(|error| format!("{line}: {error}"));
        });
    };
    start(Room::listen, from);
    start(Room::speak, into);
    let began = now();
    while lock(&room.person).free_from == 0 || lock(&room.speaker).sound.is_empty() {
        room.works()?;
        if now() > began + 10 * SECOND {
            return Err("the lines do not begin".to_owned());
        }
        thread::sleep(Duration::from_millis(20));
    }
    for line in std::io::stdin().lock().lines() {
        let ask =
            line.map_err(|e| e.to_string()).and_then(|line| serde_json::from_str(&line).map_err(|e| e.to_string()));
        let answer = ask.and_then(|ask| room.answer(&ask));
        println!("{}", answer.map_or_else(|error| json!({ "error": error }), |answer| json!({ "answer": answer })));
    }
    Ok(Value::Null)
}
