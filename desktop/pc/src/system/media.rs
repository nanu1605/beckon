//! Action 6, `system.media`, and whether something begins to play.

use std::{
    collections::HashMap,
    iter,
    thread::sleep,
    time::{Duration, Instant},
};

use beckon_core::act::results::{done, not};
use beckon_protocol::{
    actions::SystemMediaParametersCommand as Command,
    protocol::{ActionResult, ResultCode},
};
use windows::{
    Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    },
    Win32::{
        Foundation::{LPARAM, WPARAM},
        System::SystemServices::{
            APPCOMMAND_ID, APPCOMMAND_MEDIA_NEXTTRACK, APPCOMMAND_MEDIA_PAUSE, APPCOMMAND_MEDIA_PREVIOUSTRACK,
            APPCOMMAND_MEDIA_STOP,
        },
        UI::{
            Input::KeyboardAndMouse::{
                KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE,
                VK_MEDIA_PREV_TRACK, VK_MEDIA_STOP,
            },
            WindowsAndMessaging::{PostMessageW, WM_APPCOMMAND},
        },
    },
    core::Result,
};

use super::{finished, volume::heard};
use crate::{
    apps::{
        key,
        open_windows::{all, desktops},
        send,
    },
    readings::{self, Played},
    shell::handle,
};

/// The service of Windows behind these calls can hang, and then each of them would wait for ever.
const LIMIT: Duration = Duration::from_secs(2);
const BETWEEN: Duration = Duration::from_millis(100);
/// How often to look until a player has done what it was told. The next film on a website takes a while.
const LOOKS: u32 = 15;
const LOOKS_FOR_ANOTHER: u32 = 30;
/// A film or a song is silent now and then, but not for so long.
const HEARING: Duration = Duration::from_millis(600);

fn manager() -> Result<Manager> {
    finished(Manager::RequestAsync()?, LIMIT)
}

/// The programs that report what they play. The one that Windows takes for the likeliest comes first.
fn sessions(manager: &Manager) -> Vec<Session> {
    let mut all: Vec<Session> = manager.GetSessions().map(|all| all.into_iter().collect()).unwrap_or_default();
    // Without any session, this is an error, but not one of Windows.
    if let Ok(likeliest) = manager.GetCurrentSession().and_then(|session| session.SourceAppUserModelId()) {
        all.sort_by_key(|session| session.SourceAppUserModelId().ok().as_ref() != Some(&likeliest));
    }
    all
}

fn plays(session: &Session) -> bool {
    session.GetPlaybackInfo().and_then(|info| info.PlaybackStatus()) == Ok(Status::Playing)
}

fn title_of(session: &Session) -> Option<String> {
    let about = finished(session.TryGetMediaPropertiesAsync().ok()?, LIMIT).ok()?;
    readings::title(&about.Title().ok()?.to_string(), &about.Artist().unwrap_or_default().to_string())
}

/// How far it has played, as far as the program says it.
fn position(session: &Session) -> Option<i64> {
    session.GetTimelineProperties().and_then(|line| line.Position()).ok().map(|time| time.Duration)
}

/// What to tell a program, if it says that it can do this now. Some know no "stop", and then "pause" is what is meant.
fn way(session: &Session, command: Command) -> Option<Command> {
    let can = session.GetPlaybackInfo().and_then(|info| info.Controls()).ok()?;
    let is = |switch: Result<bool>| switch.unwrap_or(false);
    let has_one_button = is(can.IsPlayPauseToggleEnabled());
    let is_able = |command| match command {
        Command::Play => has_one_button || is(can.IsPlayEnabled()),
        Command::Pause => has_one_button || is(can.IsPauseEnabled()),
        Command::Next => is(can.IsNextEnabled()),
        Command::Previous => is(can.IsPreviousEnabled()),
        Command::Stop => is(can.IsStopEnabled()),
    };
    let instead = (command == Command::Stop).then_some(Command::Pause);
    iter::once(command).chain(instead).find(|command| is_able(*command))
}

/// The program that the user most likely means: for "play" one that is silent, otherwise one that plays. A silent one can be told to go
/// on to the next song too.
fn pick(all: &[Session], command: Command) -> Option<(&Session, Command)> {
    let able: Vec<_> = all.iter().filter_map(|session| Some((session, way(session, command)?))).collect();
    let is_meant = |session: &Session| plays(session) != (command == Command::Play);
    let meant = able.iter().find(|(session, _)| is_meant(session));
    meant.or_else(|| able.first().filter(|_| matches!(command, Command::Next | Command::Previous))).copied()
}

fn tell(session: &Session, command: Command) -> Result<bool> {
    let told = match command {
        Command::Play => session.TryPlayAsync()?,
        Command::Pause => session.TryPauseAsync()?,
        Command::Next => session.TrySkipNextAsync()?,
        Command::Previous => session.TrySkipPreviousAsync()?,
        Command::Stop => session.TryStopAsync()?,
    };
    finished(told, LIMIT)
}

/// Looks again and again until something is so. This asks a service each time, so it is not in a hurry.
fn becomes(looks: u32, is_so: impl Fn() -> bool) -> bool {
    (0..looks).any(|_| {
        sleep(BETWEEN);
        is_so()
    })
}

/// What the program has made of it. "Yes" from it only means that it has heard the wish.
fn watch(session: &Session, command: Command, title: Option<&String>, was_at: Option<i64>) -> Played {
    let is_another = || title_of(session).is_some_and(|now| Some(&now) != title);
    let follows = match command {
        Command::Play => becomes(LOOKS, || plays(session)),
        // A program that has ended is as silent as one that pauses.
        Command::Pause | Command::Stop => becomes(LOOKS, || !plays(session)),
        Command::Next | Command::Previous => becomes(LOOKS_FOR_ANOTHER, is_another),
    };
    let is_earlier = || position(session).zip(was_at).is_some_and(|(now, before)| now < before);
    match command {
        _ if follows => Played::Follows,
        Command::Previous if is_earlier() => Played::FromTheStart,
        Command::Next | Command::Previous if title.is_none() => Played::TellsNothing,
        _ => Played::Still,
    }
}

pub fn control(command: Command) -> ActionResult {
    // Without the service, nobody reports anything.
    let Ok(manager) = manager() else { return without_report(command, false) };
    let all = sessions(&manager);
    // "Play" may not start a second program while one plays.
    if command == Command::Play
        && let Some(session) = all.iter().find(|session| plays(session))
    {
        return readings::media(command, Played::Already, title_of(session));
    }
    let Some((session, command)) = pick(&all, command) else {
        // The one that plays says itself what it can do. A single video in the browser has no next one.
        return match command {
            Command::Next if all.iter().any(plays) => not(ResultCode::NotSupported, "What plays now has no next one."),
            Command::Previous if all.iter().any(plays) => {
                not(ResultCode::NotSupported, "What plays now has none before it.")
            }
            _ => without_report(command, !all.is_empty()),
        };
    };
    let (title, was_at) = (title_of(session), position(session));
    if !matches!(tell(session, command), Ok(true)) {
        return without_report(command, true);
    }
    let played = watch(session, command, title.as_ref(), was_at);
    readings::media(command, played, title_of(session).or(title))
}

// Programs that report nothing, such as VLC. Of them, one only knows that they can be heard.

/// The programs that can be heard within a moment.
fn loud() -> Vec<u32> {
    let (end, mut all) = (Instant::now() + HEARING, Vec::new());
    while Instant::now() < end {
        all.extend(heard());
        sleep(Duration::from_millis(50));
    }
    all
}

fn is_quiet_soon() -> bool {
    sleep(Duration::from_millis(500));
    loud().is_empty()
}

/// Tells the windows of these programs what the keys for media would tell the window in front. False if they have none: the sound of a browser
/// comes from a process of its own.
fn tell_windows(programs: &[u32], command: APPCOMMAND_ID) -> bool {
    let mut windows = all(&[], desktops().as_ref());
    windows.retain(|window| programs.contains(&window.process));
    for window in &windows {
        let to = handle(window.handle);
        let (from, what) = (WPARAM(to.0 as usize), LPARAM(isize::try_from(command.0 << 16).unwrap_or_default()));
        // SAFETY: Windows checks the handle itself, and the message holds only numbers. Nobody waits for the program.
        let _ = unsafe { PostMessageW(Some(to), WM_APPCOMMAND, from, what) };
    }
    !windows.is_empty()
}

fn press(which: VIRTUAL_KEY) {
    send(&[key(which, KEYEVENTF_EXTENDEDKEY), key(which, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP)]);
}

/// `others_wait` says that some other program is silent and could go on.
fn without_report(command: Command, others_wait: bool) -> ActionResult {
    let loud = loud();
    let (tell, which) = match command {
        Command::Play if !loud.is_empty() => return readings::media(command, Played::Already, None),
        Command::Play => {
            press(VK_MEDIA_PLAY_PAUSE);
            let why = "There is nothing that could go on. The user can say what to play.";
            return if is_quiet_soon() { not(ResultCode::NotFound, why) } else { done("It plays now.") };
        }
        _ if loud.is_empty() => return not(ResultCode::NotFound, "Nothing is playing at the moment."),
        Command::Pause => (APPCOMMAND_MEDIA_PAUSE, VK_MEDIA_PLAY_PAUSE),
        Command::Stop => (APPCOMMAND_MEDIA_STOP, VK_MEDIA_STOP),
        Command::Next => (APPCOMMAND_MEDIA_NEXTTRACK, VK_MEDIA_NEXT_TRACK),
        Command::Previous => (APPCOMMAND_MEDIA_PREVIOUSTRACK, VK_MEDIA_PREV_TRACK),
    };
    let is_told = tell_windows(&loud, tell);
    if matches!(command, Command::Next | Command::Previous) {
        if !is_told {
            press(which);
        }
        let why = "The program that plays was told so, but it does not say whether it has followed.";
        return not(ResultCode::Timeout, why);
    }
    if is_quiet_soon() {
        return done("It is quiet now.");
    }
    // Some listen only to the key. For "pause" and "play" there is one and the same, so it could start what waits.
    if command == Command::Stop || !others_wait {
        press(which);
        if is_quiet_soon() {
            return done("It is quiet now.");
        }
    }
    not(
        ResultCode::NotSupported,
        "The program that plays does not let others pause it. The user can do it in its window.",
    )
}

// Whether something begins to play.

/// Everything that is playing, as far as its program reports it: which program, and what.
fn reported(manager: Option<&Manager>) -> Vec<(String, Option<String>)> {
    let all = manager.map(sessions).unwrap_or_default();
    let playing = all.iter().filter(|session| plays(session));
    playing.map(|session| (session.SourceAppUserModelId().unwrap_or_default().to_string(), title_of(session))).collect()
}

/// Whether something begins to play within this time that did not play before. Either its program reports it, or it can be heard. A
/// single sound can be a message that has come in, so it has to be heard a few times.
pub fn begins(within: Duration) -> bool {
    const TIMES: u32 = 3;
    let manager = manager().ok();
    let (before, loud_before) = (reported(manager.as_ref()), loud());
    let (end, mut times) = (Instant::now() + within, HashMap::<u32, u32>::new());
    while Instant::now() < end {
        sleep(Duration::from_millis(200));
        for process in heard().into_iter().filter(|process| !loud_before.contains(process)) {
            *times.entry(process).or_default() += 1;
        }
        let is_heard = times.values().any(|times| *times >= TIMES);
        if is_heard || reported(manager.as_ref()).iter().any(|one| !before.contains(one)) {
            return true;
        }
    }
    false
}
