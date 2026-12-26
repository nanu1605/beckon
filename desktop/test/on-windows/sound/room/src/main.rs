//! The person, the room and the measuring tool for the tests on GitHub's Windows machine. It knows the two lines of
//! driver/lines.inf: "line A" is the app's microphone, and "line B" its loudspeaker.
//!
//!   room serve "line A" "line B"           speaks into the one and hears the other, as the test asks on stdin (src/room.rs)
//!   room devices                           all sound devices
//!   room standard plays|records "line B"   what programs use when nobody chose a device
//!   room check "line A" ["line B"]         whether the lines work, alone and together, with all numbers. --seconds 60 --raw
//!   room sing "line A"                     noise, for the next one
//!   room listen "line A"                   whether a microphone can be opened, and what it gives. --raw
//!   room change "line A" "line B"          what happens to open streams when another device becomes the standard one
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
    let raw = take("--raw", false).is_some();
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
        ["check", ref lines @ ..] if !lines.is_empty() => proof::check(lines, seconds, raw),
        ["sing", name] => proof::sing(name, seconds),
        ["listen", name] => proof::listen(name, seconds, raw),
        ["change", one, two] => proof::change([one, two]),
        _ => Err("serve, devices, standard, check, sing, listen or change, see src/main.rs".to_owned()),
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
