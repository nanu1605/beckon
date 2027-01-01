//! Types into real apps, and reads what has come there. In the Notepad of Windows 11, everything after the first word was wrong once.

use std::{
    env, fs, process,
    process::Command,
    sync::atomic::AtomicBool,
    thread::sleep,
    time::{Duration, Instant},
};

use beckon_core::act::pc::Window;
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_A, VK_C, VK_CONTROL, VK_DELETE, VK_END};

use super::{
    field::look,
    target::{class_of, find},
    type_text,
};
use crate::{
    apps::{
        Apps,
        tests::{alone, forget_notepad, opens, press},
    },
    clipboard,
    shell::wait,
};

const TEXT: &str = "Hello Meera, नमस्ते 😀 (100% sure). kal ki meeting 11 baje hai!";

const NOTHING: &str = "(nothing)";

fn whole_field() -> String {
    let _ = clipboard::write(NOTHING);
    press(&[VK_CONTROL, VK_A]);
    sleep(Duration::from_millis(150));
    press(&[VK_CONTROL, VK_C]);
    sleep(Duration::from_millis(300));
    press(&[VK_END]);
    clipboard::read().map(|(text, _)| text).unwrap_or_default()
}

/// Whether each text stands there afterwards, letter by letter.
fn arrives(place: &str, window: &Window) -> bool {
    let mut good = true;
    let long = [TEXT; 16].join("\n");
    for text in [TEXT.to_owned(), long, format!("One\nTwo {TEXT}\n\nThree")] {
        // Some apps are busy with a long text for a while, and take the keys only afterwards.
        let is_empty = (0..10).any(|_| {
            press(&[VK_CONTROL, VK_A]);
            press(&[VK_DELETE]);
            sleep(Duration::from_millis(300));
            // An app that is still busy copies nothing either.
            whole_field() == NOTHING && {
                sleep(Duration::from_millis(700));
                whole_field() == NOTHING
            }
        });
        let mut begin = Instant::now();
        let mut result = type_text(Some(window.clone()), &text, false, &AtomicBool::new(false));
        if result.summary.contains("does not answer at the moment") {
            // True on such a machine right after the first start of a browser. Whoever hears that tries again.
            println!("{place}: {}", result.summary);
            sleep(Duration::from_secs(5));
            begin = Instant::now();
            result = type_text(Some(window.clone()), &text, false, &AtomicBool::new(false));
        }
        let took = begin.elapsed().as_millis();
        let mut came = String::new();
        let is_right = (0..15).any(|_| {
            sleep(Duration::from_millis(400));
            came = whole_field();
            came.trim_end() == text
        });
        println!(
            "{place}: {} letters, {} after {took} ms, right: {is_right}, empty before: {is_empty}",
            text.chars().count(),
            result.summary
        );
        if !is_right {
            let has = find(window).map(|target| (class_of(target.window), class_of(target.focus), look(&target)));
            println!("  the keyboard is here: {has:?}");
            println!("  this has come: {:?}", came.chars().take(200).collect::<String>());
        }
        good &= is_right && result.ok;
    }
    good
}

#[test]
fn letters_arrive_in_real_apps() {
    let Some(_alone) = alone() else { return };
    let folder = env::temp_dir().join(format!("typing-trial-{}", process::id()));
    fs::create_dir_all(&folder).unwrap();
    let apps = Apps::new(&folder);
    assert!(wait(Duration::from_secs(90), || !apps.all().is_empty()));
    let list = apps.all();
    let open = |name: &str, target: Option<&str>| {
        let app = list.iter().find(|app| app.name == name).unwrap_or_else(|| panic!("there is no {name}"));
        let window = opens(&apps, &list, app, target);
        sleep(Duration::from_secs(4));
        window
    };
    let page = folder.join("page.html");
    fs::write(&page, "<!doctype html><title>Trial</title><textarea autofocus rows=20 cols=80></textarea>").unwrap();

    forget_notepad();
    let notepad = open("Notepad", None).expect("it comes to the front");
    let in_notepad = arrives("Notepad", &notepad);
    forget_notepad();
    // The first start of a browser can take too long on such a machine.
    let in_a_page = open("Microsoft Edge", page.to_str()).is_none_or(|edge| arrives("a page", &edge));

    let file = folder.join("said.txt");
    let types = |terminal: Window| {
        let line = format!("echo kal ki meeting 11 baje hai (100% sure)> {}", file.display());
        let result = type_text(Some(terminal), &line, true, &AtomicBool::new(false));
        let is_there = wait(Duration::from_secs(15), || fs::read(&file).is_ok_and(|text| !text.is_empty()));
        let came = fs::read_to_string(&file);
        println!("a terminal: {}, {is_there}: {came:?}", result.summary);
        came.is_ok_and(|text| text.trim_end() == "kal ki meeting 11 baje hai (100% sure)")
    };
    // Twice a minute, a program of GitHub's own machine opens a window there and is in front. Then nothing is typed, as it should be.
    let in_a_terminal = (0..3).any(|_| open("Command Prompt", None).is_none_or(types));
    for program in ["msedge.exe", "cmd.exe"] {
        let _ = Command::new("taskkill").args(["/F", "/IM", program]).output();
    }
    let _ = fs::remove_dir_all(&folder);
    assert!(in_notepad && in_a_page && in_a_terminal, "{in_notepad}, {in_a_page}, {in_a_terminal}");
}
