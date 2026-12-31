//! Types into real apps in several ways, reads what has come, and says how long each way takes.

use std::{
    env, fs, process,
    process::Command,
    thread::sleep,
    time::{Duration, Instant},
};

use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{
            INPUT, SendInput, VIRTUAL_KEY, VK_A, VK_C, VK_CONTROL, VK_DELETE, VK_END, VK_L, VK_RETURN, VK_SHIFT,
            VkKeyScanW,
        },
        WindowsAndMessaging::{SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_NULL},
    },
};

use super::{
    keys::{key, letter},
    target::{class_of, find},
};
use crate::{
    apps::{
        Apps,
        tests::{alone, opens, press},
    },
    clipboard,
    shell::wait,
};

const TEXT: &str = "Hello Meera, नमस्ते 😀 (100% sure). kal ki meeting 11 baje hai!";

type Way = Box<dyn Fn(HWND, &str)>;

fn send(events: &[INPUT]) {
    // SAFETY: the events are complete, and Windows only reads them.
    let taken = unsafe { SendInput(events, size_of::<INPUT>().try_into().unwrap()) };
    assert_eq!(usize::try_from(taken).unwrap(), events.len());
}

fn answers(window: HWND) {
    // SAFETY: the message holds nothing.
    unsafe { SendMessageTimeoutW(window, WM_NULL, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, 1_000, None) };
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// As many at once, with a pause after each.
fn pieces(at_once: usize, pause: u64) -> Way {
    Box::new(move |_, text| {
        for some in units(text).chunks(at_once) {
            send(&some.iter().copied().flat_map(letter).collect::<Vec<_>>());
            if pause > 0 {
                sleep(Duration::from_millis(pause));
            }
        }
    })
}

/// One at once, and then the window has to answer so many times.
fn one_by_one(times: usize) -> Way {
    Box::new(move |focus, text| {
        for unit in units(text) {
            send(&letter(unit));
            (0..times).for_each(|_| answers(focus));
        }
    })
}

/// Real keys for what the keyboard has, and the rest as above.
fn real_keys(at_once: usize, pause: u64) -> Way {
    Box::new(move |_, text| {
        let mut together: Vec<INPUT> = Vec::new();
        let mut go = |events: Vec<INPUT>, alone: bool| {
            if (alone || together.len() > at_once * 2) && !together.is_empty() {
                send(&std::mem::take(&mut together));
                sleep(Duration::from_millis(pause));
            }
            if alone {
                send(&events);
                sleep(Duration::from_millis(pause));
            } else {
                together.extend(events);
            }
        };
        for unit in units(text) {
            // SAFETY: the call takes a number and returns one.
            let how = unsafe { VkKeyScanW(unit) };
            let [code, shift] = how.to_le_bytes();
            let which = VIRTUAL_KEY(code.into());
            if how == -1 || shift > 1 {
                go(letter(unit).to_vec(), true);
            } else if shift == 1 {
                go(vec![key(VK_SHIFT, false), key(which, false), key(which, true), key(VK_SHIFT, true)], false);
            } else {
                go(vec![key(which, false), key(which, true)], false);
            }
        }
        go(Vec::new(), true);
    })
}

/// Down only, and then all up again.
fn down_only(_: HWND, text: &str) {
    for some in units(text).chunks(32) {
        send(&some.iter().map(|unit| letter(*unit)[0]).collect::<Vec<_>>());
        sleep(Duration::from_millis(10));
    }
}

/// The message with which programs put a text into a field of Windows.
fn as_a_message(focus: HWND, text: &str) {
    let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
    // SAFETY: Windows hands the text over to the other program itself, and it lives until the call returns.
    unsafe {
        SendMessageTimeoutW(focus, 0xC2, WPARAM(1), LPARAM(text.as_ptr() as isize), SMTO_ABORTIFHUNG, 3_000, None)
    };
}

fn whole_field() -> String {
    let _ = clipboard::write("(nothing)");
    press(&[VK_CONTROL, VK_A]);
    sleep(Duration::from_millis(120));
    press(&[VK_CONTROL, VK_C]);
    sleep(Duration::from_millis(250));
    clipboard::read().map(|(text, _)| text).unwrap_or_default()
}

fn try_all(place: &str, window: &beckon_core::act::pc::Window) {
    let Ok(target) = find(window) else {
        println!("{place}: nobody can type there: {:?}", find(window).err());
        return;
    };
    println!("== {place}: the class is {:?}, the keyboard is in {:?}", class_of(target.window), class_of(target.focus));
    let long = TEXT.repeat(8);
    let ways: Vec<(&str, Way)> = vec![
        ("32 at once, 10 ms", pieces(32, 10)),
        ("32 at once, 40 ms", pieces(32, 40)),
        ("4 at once, 10 ms", pieces(4, 10)),
        ("1 at once, no pause", pieces(1, 0)),
        ("1 at once, 1 ms", pieces(1, 1)),
        ("1 at once, 3 ms", pieces(1, 3)),
        ("1 at once, 8 ms", pieces(1, 8)),
        ("1 at once, 16 ms", pieces(1, 16)),
        ("1 at once, 1 answer", one_by_one(1)),
        ("1 at once, 2 answers", one_by_one(2)),
        ("1 at once, 4 answers", one_by_one(4)),
        ("1 at once, 6 answers", one_by_one(6)),
        ("real keys, 32 at once, 10 ms", real_keys(32, 10)),
        ("real keys, 1 at once, 3 ms", real_keys(1, 3)),
        ("down only", Box::new(down_only)),
        ("as a message", Box::new(as_a_message)),
    ];
    for (name, way) in &ways {
        for text in [TEXT, &long] {
            press(&[VK_CONTROL, VK_A]);
            press(&[VK_DELETE]);
            sleep(Duration::from_millis(150));
            let begin = Instant::now();
            way(target.focus, text);
            let sent = begin.elapsed().as_millis();
            let mut came = String::new();
            for _ in 0..4 {
                sleep(Duration::from_millis(250));
                came = whole_field();
                press(&[VK_END]);
                if came.trim() == text {
                    break;
                }
            }
            let right = came.chars().zip(text.chars()).filter(|(one, other)| one == other).count();
            println!(
                "  {name}: {} letters in {sent} ms, {}, {right} are right, {} have come: {:?}",
                text.chars().count(),
                if came.trim() == text { "RIGHT" } else { "wrong" },
                came.chars().count(),
                came.chars().take(70).collect::<String>()
            );
        }
    }
}

#[test]
fn letters_arrive_in_real_apps() {
    let Some(_alone) = alone() else { return };
    let folder = env::temp_dir().join(format!("typing-trial-{}", process::id()));
    fs::create_dir_all(&folder).unwrap();
    let apps = Apps::new(&folder);
    assert!(wait(Duration::from_secs(90), || !apps.all().is_empty()));
    let list = apps.all();
    let meant = |name: &str| list.iter().find(|app| app.name == name);
    let page = folder.join("page.html");
    fs::write(&page, "<!doctype html><title>Trial</title><textarea autofocus rows=20 cols=80></textarea>").unwrap();

    if let Some(window) = meant("Notepad").and_then(|app| opens(&apps, &list, app, None)) {
        sleep(Duration::from_secs(3));
        try_all("Notepad", &window);
        press(&[VK_CONTROL, VK_A]);
        press(&[VK_DELETE]);
    }
    if let Some(window) = meant("File Explorer").and_then(|app| opens(&apps, &list, app, None)) {
        sleep(Duration::from_secs(3));
        press(&[VK_CONTROL, VK_L]);
        sleep(Duration::from_secs(1));
        try_all("the address in Explorer", &window);
    }
    if let Some(window) = meant("Microsoft Edge").and_then(|app| opens(&apps, &list, app, page.to_str())) {
        sleep(Duration::from_secs(8));
        try_all("a page in Edge", &window);
    }
    if let Some(window) = meant("Command Prompt").and_then(|app| opens(&apps, &list, app, None)) {
        sleep(Duration::from_secs(3));
        if let Ok(target) = find(&window) {
            println!("== a terminal: {:?}, {:?}", class_of(target.window), class_of(target.focus));
            for (at, way) in [pieces(32, 10), pieces(1, 3), one_by_one(4)].into_iter().enumerate() {
                let file = folder.join(format!("{at}.txt"));
                way(target.focus, &format!("echo kal ki meeting 11 baje hai (100% sure) नमस्ते> {}", file.display()));
                send(&[key(VK_RETURN, false), key(VK_RETURN, true)]);
                sleep(Duration::from_secs(1));
                println!("  way {at}: {:?}", fs::read(&file).map(|text| String::from_utf8_lossy(&text).into_owned()));
            }
        }
    }
    for program in ["Notepad.exe", "msedge.exe", "cmd.exe"] {
        let _ = Command::new("taskkill").args(["/F", "/IM", program]).output();
    }
}
