//! The person, the room and the measuring tool for the tests on GitHub's Windows machine. Its devices are the lines of
//! driver/lines.inf: "line A" is the app's microphone, "line B" its loudspeaker, and "line C" is a spare one.
//!
//!   room serve "line A" "line B"           speaks into the one and hears the other, as the test asks on stdin (src/room.rs)
//!   room devices                           all sound devices
//!   room standard plays|records "line B"   what programs use when nobody chose a device
//!   room check "line A" ["line B"]         whether the lines work, alone and together, with all numbers. --seconds 60 --raw,
//!                                          and with --converted it plays as the app does
//!   room listen "line A"                   whether a microphone can be opened, and how loud it is. --seconds 5 --raw
//!
//! A device is named by a part of its name, or "standard". All results are JSON. "--answer FILE" also writes the result into a
//! file, for a user whose window nobody sees.

#[cfg(windows)]
mod devices;
#[cfg(windows)]
mod proof;
#[cfg(windows)]
mod room;
#[cfg_attr(not(windows), allow(dead_code))]
mod sound;
#[cfg_attr(not(windows), allow(dead_code))]
mod tape;
#[cfg_attr(not(windows), allow(dead_code))]
mod wav;

#[cfg(windows)]
fn main() {
    let mut given: Vec<String> = std::env::args().skip(1).collect();
    let mut take = |name: &str, with_value: bool| {
        let at = given.iter().position(|word| word == name)?;
        given.remove(at);
        if with_value && at < given.len() { Some(given.remove(at)) } else { Some(String::new()) }
    };
    let records = if take("--raw", false).is_some() { devices::Kind::Raw } else { devices::Kind::Own };
    let plays = if take("--converted", false).is_some() { devices::Kind::Converted } else { devices::Kind::Own };
    let answer = take("--answer", true);
    let seconds = take("--seconds", true).and_then(|number| number.parse().ok()).unwrap_or(2);
    let words: Vec<&str> = given.iter().map(String::as_str).collect();
    devices::begin();
    let done = match words[..] {
        ["serve", into, from] => room::serve(into, from),
        ["devices"] => devices::list(),
        ["standard", does, name] => {
            room::flow(does).and_then(|flow| devices::make_standard(flow, name)).and_then(|()| devices::list())
        }
        ["check", ref lines @ ..] if !lines.is_empty() => proof::check(lines, seconds, records, plays),
        ["listen", name] => proof::listen(name, seconds, records),
        _ => Err("serve, devices, standard, check or listen, see src/main.rs".to_owned()),
    };
    let (text, code) = match done {
        Ok(serde_json::Value::Null) => devices::end(0),
        Ok(value) => (format!("{value:#}"), 0),
        Err(problem) => (format!("room: {problem}"), 1),
    };
    if let Some(file) = answer
        && let Err(problem) = std::fs::write(&file, &text)
    {
        eprintln!("room: {file}: {problem}");
    }
    if code == 0 {
        println!("{text}")
    } else {
        eprintln!("{text}")
    }
    devices::end(code)
}

#[cfg(not(windows))]
fn main() {
    eprintln!("room: only for Windows. On other systems, its tests run with: cargo test");
}
