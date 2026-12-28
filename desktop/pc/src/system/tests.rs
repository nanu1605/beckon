//! Tries all this on a real Windows and writes down what it sees. A machine for tests has no loudspeaker, no Bluetooth and no screen that
//! can be dimmed. There, an honest answer in time is what counts.

use std::{
    env,
    process::{self, Command, Stdio},
    sync::atomic::{AtomicU32, Ordering::SeqCst},
    thread,
    time::{Duration, Instant},
};

use beckon_protocol::actions::SystemMediaParametersCommand as Heard;
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        Control::GlobalSystemMediaTransportControlsSessionManager as Manager, MediaPlaybackStatus, MediaPlaybackType,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs as Pressed,
    },
    Win32::{
        System::WinRT::ISystemMediaTransportControlsInterop,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DispatchMessageW, GetMessageW, MSG, SetTimer, WINDOW_EX_STYLE, WM_TIMER,
            WS_OVERLAPPEDWINDOW, WS_VISIBLE,
        },
    },
    core::{HSTRING, factory, w},
};

use super::*;
use crate::{apps::tests::alone, shell::keep_com};

/// Does something, and writes down what it says about itself and how long it took.
fn tried(what: &str, work: impl FnOnce() -> ActionResult) -> ActionResult {
    let begin = Instant::now();
    let result = work();
    println!("{what}: {} after {} ms", serde_json::to_string(&result).unwrap(), begin.elapsed().as_millis());
    result
}

#[test]
fn the_pc_says_how_it_is_doing() {
    keep_com();
    let (doing, slow) = (tried("status", status), tried("slow", super::slow));
    assert!(doing.ok && slow.ok);
    assert!(doing.data["processor_percent"].is_number() && doing.data["memory"].is_object());
    assert!(doing.data["drives"].as_array().is_some_and(|drives| !drives.is_empty()));
    assert!(slow.data["most_memory"].as_array().is_some_and(|apps| !apps.is_empty()));
    let _ =
        tried("whether it can sleep", || can_sleep().err().unwrap_or_else(|| beckon_core::act::results::done("yes")));
}

#[test]
fn sound_brightness_and_bluetooth_answer_in_time() {
    let Some(_alone) = alone() else { return };
    let turn = |level, change, mute| tried("volume", || volume(&SystemVolumeParameters { level, change, mute }));
    let first = turn(Some(30), None, None);
    if first.ok {
        // After a change upwards, the sound is on again.
        for (result, level, is_off) in [
            (first, 30, false),
            (turn(None, Some(10), None), 40, false),
            (turn(None, None, Some(true)), 40, true),
            (turn(None, Some(-10), None), 30, true),
            (turn(None, Some(10), None), 40, false),
            (turn(Some(0), None, None), 0, false),
        ] {
            assert_eq!((&result.data["level"], &result.data["muted"]), (&level.into(), &is_off.into()));
        }
    } else {
        assert_eq!(first.code, ResultCode::NotFound);
    }
    let brighter = SystemBrightnessParameters { level: None, change: Some(10) };
    let bright = tried("brightness", || brightness(&brighter));
    assert!([ResultCode::Done, ResultCode::NotSupported].contains(&bright.code));
    let radio = tried("Bluetooth", || bluetooth(&SystemBluetoothParameters { state: Switch::On }));
    assert_ne!(radio.code, ResultCode::Timeout);
}

const PLAYER: &str = "TRIAL_PLAYER";

/// Shows which song it is. The third one is the last.
fn show(controls: &SystemMediaTransportControls, song: u32) -> Result<()> {
    controls.SetIsNextEnabled(song < 3)?;
    let shown = controls.DisplayUpdater()?;
    shown.SetType(MediaPlaybackType::Music)?;
    shown.MusicProperties()?.SetTitle(&HSTRING::from(format!("Song {song}")))?;
    shown.MusicProperties()?.SetArtist(&HSTRING::from("Somebody"))?;
    shown.Update()
}

/// Another program: a player that says what it plays and does what it is told, as browsers and Spotify do. It ends after a minute.
#[test]
#[ignore = "the others start it"]
fn a_player() {
    if env::var_os(PLAYER).is_none() {
        return;
    }
    keep_com();
    let song = AtomicU32::new(1);
    let does = move |controls: windows::core::Ref<SystemMediaTransportControls>,
                     pressed: windows::core::Ref<Pressed>| {
        let controls = controls.ok()?;
        match pressed.ok()?.Button()? {
            SystemMediaTransportControlsButton::Play => controls.SetPlaybackStatus(MediaPlaybackStatus::Playing),
            SystemMediaTransportControlsButton::Pause => controls.SetPlaybackStatus(MediaPlaybackStatus::Paused),
            SystemMediaTransportControlsButton::Next => show(controls, song.fetch_add(1, SeqCst) + 1),
            SystemMediaTransportControlsButton::Previous => show(controls, song.fetch_sub(1, SeqCst) - 1),
            _ => Ok(()),
        }
    };
    // SAFETY: the class belongs to Windows, and the window lives on this thread. Windows writes only into `message`.
    unsafe {
        let style = WS_OVERLAPPEDWINDOW | WS_VISIBLE;
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            w!("Player"),
            style,
            700,
            500,
            200,
            150,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>().unwrap();
        let controls: SystemMediaTransportControls = interop.GetForWindow(window).unwrap();
        controls.SetIsEnabled(true).unwrap();
        controls.SetIsPlayEnabled(true).unwrap();
        controls.SetIsPauseEnabled(true).unwrap();
        controls.SetIsNextEnabled(true).unwrap();
        controls.SetIsPreviousEnabled(true).unwrap();
        controls.ButtonPressed(&TypedEventHandler::new(does)).unwrap();
        show(&controls, 1).unwrap();
        controls.SetPlaybackStatus(MediaPlaybackStatus::Playing).unwrap();
        let end = SetTimer(None, 0, 60_000, None);
        let mut message = MSG::default();
        // Windows sets timers of its own in here.
        let is_the_end = |message: &MSG| message.message == WM_TIMER && message.wParam.0 == end;
        while GetMessageW(&raw mut message, None, 0, 0).0 > 0 && !is_the_end(&message) {
            DispatchMessageW(&raw const message);
        }
    }
    process::exit(0);
}

#[test]
fn a_player_does_what_it_is_told_and_says_what_it_plays() {
    let Some(_alone) = alone() else { return };
    let says = |command| tried(&format!("{command:?}"), || media(&SystemMediaParameters { command }));
    assert_eq!(says(Heard::Pause).code, ResultCode::NotFound, "nothing plays yet");
    assert!(!plays_soon(Duration::from_secs(1)));
    let service = Manager::RequestAsync().and_then(|asked| finished(asked, Duration::from_secs(5)));
    if let Err(error) = service {
        println!("This Windows has no service for players: {error:?}");
        return;
    }

    let start = || {
        thread::sleep(Duration::from_secs(2));
        Command::new(env::current_exe().unwrap())
            .args(["--exact", "system::tests::a_player", "--ignored"])
            .env(PLAYER, "yes")
            .stdout(Stdio::null())
            .spawn()
            .unwrap()
    };
    let player = thread::spawn(start);
    let begin = Instant::now();
    let begins = plays_soon(Duration::from_secs(12));
    println!("it is noticed that something begins to play: {begins}, after {} ms", begin.elapsed().as_millis());
    let mut player = player.join().unwrap();
    println!("the player has ended: {:?}", player.try_wait().unwrap());
    let results = [
        (Heard::Play, "Song 1"),
        (Heard::Pause, "Song 1"),
        (Heard::Play, "Song 1"),
        (Heard::Next, "Song 2"),
        (Heard::Next, "Song 3"),
        // Behind the last one there is none, and nobody claims that there was.
        (Heard::Next, ""),
        (Heard::Previous, "Song 2"),
        // It knows no "stop", so it pauses.
        (Heard::Stop, "Song 2"),
    ]
    .map(|(command, song)| (says(command), song));
    let _ = player.kill();
    let _ = player.wait();
    assert!(begins);
    for (result, song) in results {
        if song.is_empty() {
            assert_eq!(result.summary, "What plays now has no next one.");
            continue;
        }
        assert!(result.ok, "{}", result.summary);
        assert_eq!(result.data["title"], format!("{song} by Somebody"));
    }
}

/// Whoever comes home from London hears "at four" by the clock of India again, also in an app that has run all the time.
#[test]
fn a_new_time_zone_is_noticed() {
    let Some(_alone) = alone() else { return };
    keep_com();
    let tool = |wish: &[&str]| {
        let said = Command::new("tzutil").args(wish).output().unwrap();
        String::from_utf8_lossy(&said.stdout).trim().to_owned()
    };
    let (before, was) = (time_zone(), tool(&["/g"]));
    let mut seen = Vec::new();
    for (name, zones, ahead) in [
        ("India Standard Time", ["Asia/Kolkata", "Asia/Calcutta"], 19_800),
        ("Tokyo Standard Time", ["Asia/Tokyo", "Asia/Tokyo"], 32_400),
    ] {
        tool(&["/s", name]);
        let is_there = || time_zone().is_some_and(|zone| zones.contains(&zone.as_str())) && offset(now()) == ahead;
        let begin = Instant::now();
        while !is_there() && begin.elapsed() < Duration::from_secs(5) {
            thread::sleep(Duration::from_millis(50));
        }
        println!("{name}: {:?}, {} s ahead, after {} ms", time_zone(), offset(now()), begin.elapsed().as_millis());
        seen.push(is_there());
    }
    tool(&["/s", &was]);
    println!("at first {before:?} ({was}), and now {:?} ({})", time_zone(), tool(&["/g"]));
    assert_eq!(seen, [true, true]);
}
