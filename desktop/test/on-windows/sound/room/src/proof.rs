//! Finds out whether the lines work, and how exactly. Noise goes in at one end, and what comes out is compared with it.

use std::{
    iter,
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc::{Sender, channel},
    },
    thread,
    time::Duration,
};

use serde_json::{Map, Value, json};
use windows::Win32::Media::Audio::{AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, eCapture, eRender};

use crate::{
    devices::{Ear, Mouth, Packet, Res, begin, find, now},
    sound::{RATE, find as find_noise, noise, rms, to_db},
    tape::{LINE, SECOND, Tape, ticks},
};

fn keep(tape: &mut Tape, packet: Packet) {
    tape.unsure += usize::from(packet.flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0);
    tape.add(packet.place, packet.at, now(), packet.sound);
}

/// Records until `stop`. Says first whether the microphone could be opened.
fn record(name: &str, raw: bool, stop: &AtomicBool, ready: Sender<Res<()>>) -> Res<Tape> {
    begin();
    let ear = find(eCapture, name).and_then(|device| Ear::open(&device, raw));
    let _ = ready.send(ear.as_ref().map(|_| ()).map_err(|error| format!("{name}: {error}")));
    let (ear, mut tape) = (ear?, Tape::default());
    while !stop.load(Relaxed) {
        ear.listen(&mut |packet| keep(&mut tape, packet))?;
    }
    Ok(tape)
}

/// Plays all of it, and returns when each part was heard and written.
fn play(name: &str, sound: &[f32]) -> Res<Tape> {
    begin();
    let mut mouth = Mouth::open(&find(eRender, name)?)?;
    let mut fed = Tape::default();
    while fed.sound.len() < sound.len() {
        mouth.speak(&mut |at, room| {
            let new = &sound[fed.sound.len()..(fed.sound.len() + room.len()).min(sound.len())];
            room[..new.len()].copy_from_slice(new);
            fed.add(fed.sound.len(), at, now(), new);
        })?;
    }
    fed.least_left = mouth.least_left;
    // Until the last of it is heard.
    for _ in 0..6 {
        mouth.speak(&mut |_, _| ())?;
    }
    Ok(fed)
}

fn round(number: f64) -> f64 {
    (number * 100.0).round() / 100.0
}

fn db(level: f32) -> f64 {
    round(to_db(level).into())
}

/// The smallest, the middle and the largest of some times, in ms.
fn spread(times: impl Iterator<Item = i64>) -> Value {
    let mut times: Vec<i64> = times.collect();
    times.sort_unstable();
    let at = |place: usize| times.get(place).map(|t| round(*t as f64 / 10_000.0));
    json!([at(0), at(times.len() / 2), at(times.len().max(1) - 1)])
}

/// Whether the times that Windows gave to the packets are steady, and how long after its last sample a packet arrives.
fn clock(tape: &Tape) -> Value {
    let parts = &tape.parts;
    let Some((place, began, _)) = parts.first() else { return Value::Null };
    let off = parts.iter().map(|part| part.1 - began - ticks(part.0 - place));
    let ends = parts.iter().skip(1).map(|part| part.0).chain(iter::once(tape.sound.len()));
    let age = parts.iter().zip(ends).map(|((from, at, arrived), end)| arrived - at - ticks(end - from));
    json!({ "packets": parts.len(), "lost": tape.gaps, "without_time": tape.unsure,
        "off_ms": spread(off), "arrives_after_ms": spread(age) })
}

/// Compares what a line gave from the sample `from` on with what went in.
fn compare(sound: &[f32], from: usize, fed: &Tape, tape: &Tape) -> Res<Value> {
    const PART: usize = RATE / 10;
    const PIECE: usize = RATE / 100;
    // Looks for a part of the noise around the place where it has to be by the times of both sides.
    let look = |k: usize| {
        let start = tape.place(fed.time(k) + LINE).saturating_sub(RATE / 5);
        find_noise(&sound[k..k + PART], &tape.part(start, start + 2 * RATE / 5 + PART))
            .map(|(at, gain, other)| (start as i64 + at as i64 - k as i64, gain, other))
    };
    let (mut offset, gain, other) = look(from + PART).ok_or("nothing of the noise has arrived")?;
    let (mut torn, mut delays) = (Vec::new(), Vec::new());
    for k in (from..=sound.len() - PIECE).step_by(PIECE) {
        let place = |offset| (k as i64 + offset) as usize;
        let differs = |offset: i64| {
            let there = tape.part(place(offset), place(offset) + PIECE);
            let rest: Vec<f32> = there.iter().zip(&sound[k..]).map(|(b, a)| b - gain * a).collect();
            rms(&rest) > 0.05 * gain * rms(&sound[k..k + PIECE])
        };
        if !differs(offset) {
            delays.push(tape.time(place(offset)) - fed.time(k));
            continue;
        }
        torn.push(k * 1_000 / RATE);
        // If something was left out or came twice, the rest stands elsewhere.
        if torn.len() < 100 && k + PART <= sound.len() {
            offset = look(k).map(|found| found.0).filter(|other| !differs(*other)).unwrap_or(offset);
        }
    }
    let written = |k: usize| fed.parts[fed.parts.partition_point(|part| part.0 <= k).max(1) - 1].2;
    let inside = |part: &&(usize, i64, i64)| (from as i64..sound.len() as i64).contains(&(part.0 as i64 - offset));
    let whole_way = tape.parts.iter().filter(inside).map(|part| part.2 - written((part.0 as i64 - offset) as usize));
    Ok(json!({ "level_db": db(gain), "noise_db": db(other), "delay_ms": spread(delays.into_iter()),
        "program_to_program_ms": spread(whole_way), "torn": torn.len(), "torn_at_ms": torn.iter().take(20).collect::<Vec<_>>(),
        "written_ahead_ms": fed.least_left * 1_000 / RATE as u32, "clock": clock(tape) }))
}

/// First plays into one line after the other, and then for some seconds into all of them at the same time. "torn" counts the
/// pieces of 10 ms that did not arrive as they were.
pub fn check(names: &[&str], seconds: usize, raw: bool) -> Res<Value> {
    let alone = |i: usize| RATE / 2 + i * RATE..RATE / 4 * 5 + i * RATE;
    let together = RATE / 2 + names.len() * RATE;
    let sounds: Vec<Vec<f32>> = (0..names.len())
        .map(|i| {
            let mut sound = noise(i as u32 + 1, together + seconds * RATE);
            (0..together).filter(|k| !alone(i).contains(k)).for_each(|k| sound[k] = 0.0);
            sound
        })
        .collect();
    let stop = AtomicBool::new(false);
    let (tapes, fed) = thread::scope(|scope| {
        let (ready, opened) = channel();
        let ear = |name| {
            let (stop, ready) = (&stop, ready.clone());
            scope.spawn(move || record(name, raw, stop, ready))
        };
        let ears: Vec<_> = names.iter().map(|name| ear(*name)).collect();
        let open = names.iter().try_for_each(|_| opened.recv().map_err(|_| "a microphone did not open")?);
        let mouths = open.map(|()| {
            let mouth = |(name, sound): (&&str, _)| {
                let (name, sound): (String, &Vec<f32>) = ((*name).to_owned(), sound);
                scope.spawn(move || play(&name, sound).map_err(|error| format!("{name}: {error}")))
            };
            names.iter().zip(&sounds).map(mouth).collect::<Vec<_>>()
        });
        let fed = mouths.map(|mouths| {
            mouths.into_iter().map(|mouth| mouth.join().map_err(|_| "a loudspeaker broke")?).collect::<Vec<_>>()
        });
        thread::sleep(Duration::from_millis(200));
        stop.store(true, Relaxed);
        let tapes: Vec<_> = ears.into_iter().map(|ear| ear.join().map_err(|_| "a microphone broke")?).collect();
        let fed = fed?.into_iter().collect::<Res<Vec<Tape>>>()?;
        Ok::<_, String>((tapes.into_iter().collect::<Res<Vec<Tape>>>()?, fed))
    })?;
    let mut found = Map::new();
    for (i, name) in names.iter().enumerate() {
        let mut line = compare(&sounds[i], together, &fed[i], &tapes[i]).map_err(|e| format!("{name}: {e}"))?;
        // While only this line played, was there anything in the others?
        let others = tapes.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, tape)| {
            let place = |k| tape.place(fed[i].time(k) + LINE);
            tape.part(place(alone(i).start), place(alone(i).end)).iter().fold(0.0, |most: f32, s| s.abs().max(most))
        });
        line["in_another_line_db"] = json!(db(others.fold(0.0, f32::max)));
        found.insert((*name).to_owned(), line);
    }
    Ok(found.into())
}

/// Opens a microphone as the app does, and tells how loud every half second was.
pub fn listen(name: &str, seconds: usize, raw: bool) -> Res<Value> {
    let asked = now();
    let ear = Ear::open(&find(eCapture, name)?, raw)?;
    let (opened, mut tape) = (now(), Tape::default());
    while now() < opened + seconds as i64 * SECOND {
        ear.listen(&mut |packet| keep(&mut tape, packet))?;
    }
    let levels: Vec<_> = tape.sound.chunks(RATE / 2).map(|part| db(rms(part))).collect();
    Ok(json!({ "opened_after_ms": (opened - asked) / 10_000, "level_db": levels, "clock": clock(&tape) }))
}
