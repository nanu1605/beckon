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
    devices::{Ear, Mouth, Res, begin, find, follow, make_standard, now},
    sound::{RATE, find as find_noise, noise, rms, to_db},
    tape::{LINE, SECOND, Tape, ticks},
};

/// Records until `stop`. Says first whether the microphone could be opened.
fn record(name: &str, raw: bool, stop: &AtomicBool, ready: Sender<Res<()>>) -> Res<Tape> {
    begin();
    let ear = find(eCapture, name).and_then(|device| Ear::open(&device, raw));
    let _ = ready.send(ear.as_ref().map(|_| ()).map_err(|error| format!("{name}: {error}")));
    let (ear, mut tape) = (ear?, Tape::default());
    while !stop.load(Relaxed) {
        ear.listen(&mut |packet| {
            tape.unsure += usize::from(packet.flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 != 0);
            tape.add(packet.place, packet.at, now(), packet.sound);
        })?;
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
    fed.gaps = mouth.starved;
    // Until the last of it is heard.
    for _ in 0..6 {
        mouth.speak(&mut |_, _| ())?;
    }
    Ok(fed)
}

/// Plays `sounds` at the same time, each into its device, while the microphones `names` record.
fn run(names: &[&str], raw: bool, sounds: &[(&str, &[f32])], beside: impl FnOnce()) -> Res<(Vec<Tape>, Vec<Tape>)> {
    let stop = AtomicBool::new(false);
    thread::scope(|scope| {
        let (ready, opened) = channel();
        let ears: Vec<_> = names
            .iter()
            .map(|name| {
                let (stop, ready) = (&stop, ready.clone());
                scope.spawn(move || record(name, raw, stop, ready))
            })
            .collect();
        let open = names.iter().try_for_each(|_| opened.recv().map_err(|_| "a microphone did not open")?);
        let played = open.and_then(|()| {
            let mouths: Vec<_> = sounds
                .iter()
                .map(|(name, sound)| scope.spawn(move || play(name, sound).map_err(|e| format!("{name}: {e}"))))
                .collect();
            beside();
            mouths.into_iter().map(|mouth| mouth.join().map_err(|_| "a loudspeaker broke")?).collect::<Res<Vec<_>>>()
        });
        thread::sleep(Duration::from_millis(200));
        stop.store(true, Relaxed);
        let heard = ears.into_iter().map(|ear| ear.join().map_err(|_| "a microphone broke")?).collect::<Res<Vec<_>>>();
        let played = played?;
        Ok((heard?, played))
    })
}

fn ms(ticks: i64) -> f64 {
    round(ticks as f64 / 10_000.0)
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
    let at = |part: usize| times.get((times.len().max(1) - 1) * part / 1_000).map(|t| ms(*t));
    json!({ "least": at(0), "middle": at(500), "of_1000_all_but_one": at(999), "most": at(1_000) })
}

/// Whether the times that Windows gave to the packets are steady, and how old the last sample of a packet is when it arrives.
fn stamps(tape: &Tape) -> Value {
    let parts = &tape.parts;
    let Some((place, began, _)) = parts.first() else { return Value::Null };
    let off = parts.iter().map(|part| part.1 - began - ticks(part.0 - place));
    let ends = parts.iter().skip(1).map(|part| part.0).chain(iter::once(tape.sound.len()));
    let age = parts.iter().zip(ends).map(|((from, at, arrived), end)| arrived - at - ticks(end - from));
    json!({ "packets": parts.len(), "lost": tape.gaps, "without_time": tape.unsure,
        "beside_a_steady_clock_ms": spread(off), "last_sample_arrives_after_ms": spread(age) })
}

/// Compares what a line gave from the sample `from` on with what went in.
fn compare(sound: &[f32], from: usize, fed: &Tape, tape: &Tape) -> Res<Value> {
    const PART: usize = RATE / 10;
    const BLOCK: usize = RATE / 100;
    // Looks for a part of the noise around the place where it has to be by the times of both sides.
    let look = |k: usize| {
        let start = tape.place(fed.time(k) + LINE).saturating_sub(RATE / 5);
        find_noise(&sound[k..k + PART], &tape.part(start, start + 2 * RATE / 5 + PART))
            .map(|(at, gain, other)| (start as i64 + at as i64 - k as i64, gain, other))
    };
    let (mut offset, gain, other) = look(from + PART).ok_or("nothing of the noise has arrived")?;
    let (mut torn, mut jumps, mut delays) = (Vec::new(), Vec::new(), Vec::new());
    for k in (from..=sound.len() - BLOCK).step_by(BLOCK) {
        let place = |offset| (k as i64 + offset) as usize;
        let differs = |offset: i64| {
            let there = tape.part(place(offset), place(offset) + BLOCK);
            let rest: Vec<f32> = there.iter().zip(&sound[k..]).map(|(b, a)| b - gain * a).collect();
            rms(&rest) > 0.05 * gain * rms(&sound[k..k + BLOCK])
        };
        if differs(offset) {
            torn.push(k * 1_000 / RATE);
            if torn.len() < 100
                && k + PART <= sound.len()
                && let Some((other, ..)) = look(k)
                && other != offset
                && !differs(other)
            {
                jumps.push((other - offset) * 1_000 / RATE as i64);
                offset = other;
            }
        } else {
            delays.push(tape.time(place(offset)) - fed.time(k));
        }
    }
    let written = |k: usize| fed.parts[fed.parts.partition_point(|part| part.0 <= k).max(1) - 1].2;
    let inside = |part: &&(usize, i64, i64)| (from as i64..sound.len() as i64).contains(&(part.0 as i64 - offset));
    let whole_way = tape.parts.iter().filter(inside).map(|part| part.2 - written((part.0 as i64 - offset) as usize));
    let torn_at: Vec<_> = torn.iter().take(20).collect();
    Ok(json!({ "level_db": db(gain), "anything_else_db": db(other), "seconds": (sound.len() - from) / RATE,
        "delay_by_the_times_ms": spread(delays.into_iter()), "from_program_to_program_ms": spread(whole_way),
        "pieces_of_10_ms_that_are_torn": torn.len(), "torn_at_ms": torn_at, "jumps_ms": jumps, "played_too_late": fed.gaps,
        "times": stamps(tape) }))
}

/// First plays into one line after the other, and then for some seconds into all of them at the same time.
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
    let given: Vec<(&str, &[f32])> = names.iter().zip(&sounds).map(|(name, sound)| (*name, &sound[..])).collect();
    let (tapes, fed) = run(names, raw, &given, || ())?;
    let mut found = Map::new();
    for (i, name) in names.iter().enumerate() {
        let mut line = compare(&sounds[i], together, &fed[i], &tapes[i]).map_err(|e| format!("{name}: {e}"))?;
        // While only this line played, was there anything in the others?
        for j in (0..names.len()).filter(|j| *j != i) {
            let place = |k| tapes[j].place(fed[i].time(k) + LINE);
            let most =
                tapes[j].part(place(alone(i).start), place(alone(i).end)).iter().fold(0.0f32, |m, s| m.max(s.abs()));
            line[format!("loudest_sample_in_{}_db", names[j].replace(' ', "_"))] = json!(db(most));
        }
        found.insert((*name).to_owned(), line);
    }
    Ok(found.into())
}

/// Plays noise into a device.
pub fn sing(name: &str, seconds: usize) -> Res<Value> {
    play(name, &noise(1, seconds * RATE)).map(|fed| json!({ "played_too_late": fed.gaps }))
}

/// Opens a microphone as the app does, and tells what it gives.
pub fn listen(name: &str, seconds: usize, raw: bool) -> Res<Value> {
    let asked = now();
    let ear = Ear::open(&find(eCapture, name)?, raw)?;
    let (opened, mut tape) = (now(), Tape::default());
    while now() < opened + seconds as i64 * SECOND {
        ear.listen(&mut |packet| tape.add(packet.place, packet.at, now(), packet.sound))?;
    }
    let first = tape.parts.first().map(|part| ms(part.2 - opened));
    Ok(json!({ "opened_after_ms": ms(opened - asked), "first_packet_after_ms": first, "level_db": db(rms(&tape.sound)),
        "perfect_silence": tape.sound.iter().all(|s| *s == 0.0), "times": stamps(&tape) }))
}

/// Makes the other line the standard device while streams are open on the standard devices, and changes it back. The first
/// line has to be the standard microphone, and the second one the standard loudspeaker.
pub fn change([one, two]: [&str; 2]) -> Res<Value> {
    let (to, news) = channel();
    follow(to)?;
    let (first, second) = (noise(1, 4 * RATE), noise(2, 4 * RATE));
    let mut changes = Vec::new();
    let sounds = [(one, &first[..]), ("standard", &second[..])];
    let (tapes, _) = run(&["standard", two], false, &sounds, || {
        for (microphone, loudspeaker) in [(two, one), (one, two)] {
            thread::sleep(Duration::from_millis(1_500));
            let began = now();
            let done = make_standard(eCapture, microphone).and_then(|()| make_standard(eRender, loudspeaker));
            changes.push((began, now(), done));
        }
    })?;
    let level = |tape: &Tape, from: i64| db(rms(&tape.part(tape.place(from), tape.place(from + SECOND / 2))));
    let began = changes.first().map_or(0, |change| change.0);
    let told: Vec<_> = news.try_iter().map(|(at, what)| json!([ms(at - began), what])).collect();
    let took: Vec<_> = changes.iter().map(|(from, to, done)| json!([ms(to - from), done.clone().err()])).collect();
    let around = |tape| json!([level(tape, began - SECOND / 2), level(tape, began), level(tape, began + SECOND / 2)]);
    Ok(
        json!({ "a_change_takes_ms": took, "windows_said": told, "open_microphone_db_before_and_after": around(&tapes[0]),
        "open_loudspeaker_db_before_and_after": around(&tapes[1]) }),
    )
}
