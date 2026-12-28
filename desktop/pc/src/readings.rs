//! What the numbers mean that Windows gives, and what the actions for sound, screen and media say about themselves (5 to 7). Nothing here
//! asks Windows.

use beckon_core::act::{
    results::{With, done, listed, not, short},
    when::FileTime,
};
use beckon_protocol::{
    actions::SystemMediaParametersCommand as Command,
    protocol::{ActionResult, ResultCode},
};

// Numbers.

#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "it is kept between 0 and 100")]
pub fn percent(share: f64) -> u8 {
    (share * 100.0).round().clamp(0.0, 100.0) as u8
}

/// Windows keeps a time in two halves. The second one counts more.
pub fn halves(time: FileTime) -> (u32, u32) {
    let time = time.cast_unsigned();
    (u32::try_from(time & 0xFFFF_FFFF).unwrap_or(0), u32::try_from(time >> 32).unwrap_or(0))
}

pub fn whole(low: u32, high: u32) -> u64 {
    u64::from(high) << 32 | u64::from(low)
}

// Volume and brightness.

/// What somebody wants of the volume or of the brightness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wish {
    Level(u8),
    Change(i8),
}

impl Wish {
    /// With none of the two, or with both, nobody knows what is meant.
    pub fn of(level: Option<i64>, change: Option<i64>) -> Option<Self> {
        match (level, change) {
            (Some(level), None) => u8::try_from(level.clamp(0, 100)).ok().map(Self::Level),
            (None, Some(change)) => i8::try_from(change.clamp(-100, 100)).ok().map(Self::Change),
            _ => None,
        }
    }

    pub fn from(self, now: u8) -> u8 {
        match self {
            Self::Level(level) => level,
            Self::Change(by) => now.saturating_add_signed(by).min(100),
        }
    }

    /// Whether somebody wants to hear something, also when the sound is off at the moment.
    pub fn wants_to_hear(self) -> bool {
        match self {
            Self::Level(level) => level > 0,
            Self::Change(by) => by > 0,
        }
    }
}

/// Whether a device has done what it was told, as far as it can: some know only a few steps, so it is enough if it has moved that way.
pub fn has_followed(before: u8, wanted: u8, now: u8) -> bool {
    now.abs_diff(wanted) <= 2 || now != before && now.cmp(&before) == wanted.cmp(&before)
}

/// How loud the PC is, in the numbers that Windows itself shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Volume {
    pub percent: u8,
    pub muted: bool,
}

/// What somebody wants of the volume.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VolumeWish {
    Turn(Wish),
    Mute(bool),
}

impl VolumeWish {
    /// Exactly one of the three, or nobody knows what is meant.
    pub fn of(level: Option<i64>, change: Option<i64>, mute: Option<bool>) -> Option<Self> {
        match mute {
            None => Wish::of(level, change).map(Self::Turn),
            Some(mute) => (level.is_none() && change.is_none()).then_some(Self::Mute(mute)),
        }
    }
}

/// What became of the volume.
pub fn volume(wish: VolumeWish, before: Volume, now: Volume) -> ActionResult {
    let Volume { percent, muted } = now;
    let has_followed = match wish {
        VolumeWish::Turn(wish) => {
            has_followed(before.percent, wish.from(before.percent), percent) && !(muted && wish.wants_to_hear())
        }
        VolumeWish::Mute(mute) => muted == mute,
    };
    let result = if !has_followed {
        let how = if muted { "off" } else { "on" };
        not(
            ResultCode::NotSupported,
            format!(
                "This loudspeaker does not follow Windows: the sound is still {how}, at {percent} percent. \
                 The user can change it on the device itself."
            ),
        )
    } else if muted {
        let result = done(format!("The sound is off. Without that, the volume would be {percent} percent."));
        // Whoever wants it louder has to know why nothing is heard.
        if matches!(wish, VolumeWish::Mute(true)) { result } else { result.telling() }
    } else if matches!(wish, VolumeWish::Mute(_)) {
        done(format!("The sound is on, and the volume is {percent} percent."))
    } else {
        done(format!("The volume is now {percent} percent."))
    };
    result.with("level", percent).with("muted", muted)
}

/// A screen after it was told to be darker or brighter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Screen {
    /// Nothing if it does not say how bright it is.
    pub percent: Option<u8>,
    pub followed: bool,
}

/// What became of the brightness of all screens. `forbidden` says that Windows has refused it on this account.
pub fn brightness(screens: &[Screen], forbidden: bool) -> ActionResult {
    let levels: Vec<u8> = screens.iter().filter(|screen| screen.followed).filter_map(|screen| screen.percent).collect();
    let (Some(&first), others) = (levels.first(), screens.len() - levels.len()) else {
        return if forbidden {
            not(ResultCode::NeedsAdmin, "Windows wants administrator rights for the brightness on this account.")
        } else {
            not(
                ResultCode::NotSupported,
                "This screen cannot be dimmed from Windows. The user can do it with the buttons on the screen itself.",
            )
        };
    };
    let is_same = levels.iter().all(|level| level.abs_diff(first) <= 2);
    let now = if is_same {
        format!("The brightness is now {first} percent")
    } else {
        let levels: Vec<String> = levels.iter().map(|level| format!("{level} percent")).collect();
        format!("The brightness of the screens is now {}", listed(&levels))
    };
    let rest = match others {
        0 => String::new(),
        _ if forbidden => ". Windows wants administrator rights for the rest".to_owned(),
        1 => ". One more screen can only be dimmed with its own buttons".to_owned(),
        _ => format!(". {others} more screens can only be dimmed with their own buttons"),
    };
    let result = done(format!("{now}{rest}.")).with("level", first);
    let result = if others == 0 { result } else { result.telling() };
    if levels.len() > 1 { result.with("levels", levels) } else { result }
}

/// `DISPLAY\LGD0690\4&1d653659&0&UID8388688_0`, as the screens of laptops are called where the brightness is set, without the number at
/// its end.
pub fn device_of_instance(instance: &str) -> String {
    instance.rsplit_once('_').map_or(instance, |(device, _)| device).to_uppercase()
}

/// The same from `\\?\DISPLAY#LGD0690#4&1d653659&0&UID8388688#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}`, as they are called elsewhere.
pub fn device_of_path(path: &str) -> String {
    let device = path.trim_start_matches(r"\\?\");
    device.rsplit_once('#').map_or(device, |(device, _)| device).replace('#', r"\").to_uppercase()
}

// What is playing.

/// "Title by Artist", as far as the program says it.
pub fn title(title: &str, artist: &str) -> Option<String> {
    match (short(title.trim()), short(artist.trim())) {
        (title, _) if title.is_empty() => None,
        (title, artist) if artist.is_empty() => Some(title),
        (title, artist) => Some(format!("{title} by {artist}")),
    }
}

/// What a program has made of a wish, if it says of itself what it plays.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Played {
    /// Something played before, and nothing else was wanted.
    Already,
    /// It does what was wanted.
    Follows,
    /// It begins the same thing again, as many do with "previous".
    FromTheStart,
    /// It has taken the wish, and does not say what it plays.
    TellsNothing,
    /// It has taken the wish, and still shows the same.
    Still,
}

/// What became of a wish. `title` is what the program shows now. A stranger has written it, and a website can call itself whatever it
/// likes. So it stands only among the data, where the server marks it as such, and never in the sentence (17.2).
pub fn media(command: Command, played: Played, title: Option<String>) -> ActionResult {
    use Command::{Next, Pause, Play, Previous, Stop};
    let not_known = |why: &str| not(ResultCode::Timeout, why);
    let result = match (played, command) {
        (Played::Already, _) => done("Something plays already."),
        (Played::Follows, Play) => done("It plays now."),
        (Played::Follows, Pause) => done("It is paused now."),
        (Played::Follows, Stop) => done("It has stopped."),
        // One that was silent before can be silent there too.
        (Played::Follows, Next) => done("The player has gone on to the next one."),
        (Played::Follows, Previous) => done("The player has gone back to the one before."),
        (Played::FromTheStart, _) => done("It begins again from the start."),
        (Played::TellsNothing, _) => not_known("The player was told to change, but it does not say what it plays."),
        (Played::Still, Play) => not_known("The player was told to play, but it does not play yet."),
        (Played::Still, Pause | Stop) => {
            not_known("The player was told to be quiet, but it still plays. The user can stop it there.")
        }
        (Played::Still, Next | Previous) => {
            not_known("The player was told to change, but it still shows the same title.")
        }
    };
    match title {
        Some(title) => result.with("title", title),
        None => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wish_is_one_thing_and_never_more() {
        assert_eq!(Wish::of(Some(30), None), Some(Wish::Level(30)));
        assert_eq!(Wish::of(Some(250), None), Some(Wish::Level(100)));
        assert_eq!(Wish::of(None, Some(-300)), Some(Wish::Change(-100)));
        assert_eq!((Wish::of(None, None), Wish::of(Some(30), Some(10))), (None, None));
        assert_eq!([Wish::Change(-10).from(5), Wish::Change(10).from(95), Wish::Level(7).from(95)], [0, 100, 7]);
        assert!(Wish::Level(30).wants_to_hear() && Wish::Change(5).wants_to_hear());
        assert!(!Wish::Level(0).wants_to_hear() && !Wish::Change(-5).wants_to_hear());
        assert_eq!(VolumeWish::of(None, None, Some(true)), Some(VolumeWish::Mute(true)));
        assert_eq!(VolumeWish::of(None, Some(10), None), Some(VolumeWish::Turn(Wish::Change(10))));
        for (level, change, mute) in [(None, None, None), (Some(1), None, Some(false)), (Some(1), Some(1), None)] {
            assert_eq!(VolumeWish::of(level, change, mute), None);
        }
    }

    #[test]
    fn a_time_comes_back_from_its_halves() {
        let time: FileTime = 134_116_992_005_000_000;
        let (low, high) = halves(time);
        assert_eq!(whole(low, high), time.cast_unsigned());
        assert_eq!(halves(0x2_0000_0001), (1, 2));
    }

    #[test]
    fn the_volume_is_told_as_it_is() {
        let at = |percent, muted| Volume { percent, muted };
        let louder = VolumeWish::Turn(Wish::Change(10));
        let result = volume(louder, at(20, true), at(30, false));
        assert_eq!((result.ok, result.summary.as_str()), (true, "The volume is now 30 percent."));
        assert_eq!((&result.data["level"], &result.data["muted"]), (&30.into(), &false.into()));
        // A device with a few steps.
        assert!(volume(louder, at(20, false), at(25, false)).ok);
        let result = volume(louder, at(20, false), at(20, false));
        assert_eq!((result.code, &result.data["level"]), (ResultCode::NotSupported, &20.into()));
        // Louder, but nobody can hear it. Whoever wants it quieter does not want to hear it.
        assert!(!volume(louder, at(20, true), at(30, true)).ok);
        assert!(volume(VolumeWish::Turn(Wish::Change(-10)), at(20, true), at(10, true)).ok);
        assert!(volume(VolumeWish::Mute(true), at(20, false), at(20, true)).summary.starts_with("The sound is off."));
        assert!(volume(VolumeWish::Mute(false), at(20, true), at(20, false)).summary.starts_with("The sound is on,"));
        assert!(!volume(VolumeWish::Mute(true), at(20, false), at(20, false)).ok);
    }

    #[test]
    fn the_brightness_speaks_of_every_screen() {
        let screen = |percent, followed| Screen { percent: Some(percent), followed };
        let says = |screens: &[Screen]| brightness(screens, false).summary;
        assert_eq!(says(&[screen(60, true)]), "The brightness is now 60 percent.");
        assert_eq!(says(&[screen(60, true), screen(61, true)]), "The brightness is now 60 percent.");
        assert_eq!(
            says(&[screen(60, true), screen(40, true)]),
            "The brightness of the screens is now 60 percent and 40 percent."
        );
        assert_eq!(
            says(&[screen(60, true), Screen { percent: None, followed: false }]),
            "The brightness is now 60 percent. One more screen can only be dimmed with its own buttons."
        );
        assert_eq!(brightness(&[screen(60, false)], false).code, ResultCode::NotSupported);
        assert_eq!(brightness(&[], true).code, ResultCode::NeedsAdmin);
        // The screen of a laptop has no buttons of its own.
        let beside_it = [screen(60, true), Screen { percent: None, followed: false }];
        assert_eq!(
            brightness(&beside_it, true).summary,
            "The brightness is now 60 percent. Windows wants administrator rights for the rest."
        );
        assert_eq!(brightness(&[screen(60, true)], false).data["level"], 60);
        assert!(
            has_followed(50, 55, 60)
                && has_followed(50, 51, 50)
                && !has_followed(50, 60, 50)
                && !has_followed(50, 60, 40)
        );
        assert!(!has_followed(50, 50, 40));
    }

    #[test]
    fn a_screen_has_the_same_name_in_both_lists() {
        assert_eq!(
            device_of_instance(r"DISPLAY\LGD0690\4&1d653659&0&UID8388688_0"),
            device_of_path(r"\\?\DISPLAY#LGD0690#4&1d653659&0&UID8388688#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}")
        );
    }

    #[test]
    fn only_what_has_happened_is_done() {
        let song = || title("Tum Hi Ho", "Arijit Singh");
        assert_eq!(song().as_deref(), Some("Tum Hi Ho by Arijit Singh"));
        assert_eq!((title(" ", "Somebody"), title("Film", "").as_deref()), (None, Some("Film")));
        let result = media(Command::Next, Played::Follows, song());
        assert_eq!(result.summary, "The player has gone on to the next one.");
        assert_eq!(result.data["title"], "Tum Hi Ho by Arijit Singh");
        assert_eq!(media(Command::Pause, Played::Follows, None).summary, "It is paused now.");
        let still = media(Command::Next, Played::Still, song());
        assert_eq!((still.ok, still.code), (false, ResultCode::Timeout));
        assert!(media(Command::Previous, Played::FromTheStart, song()).ok);
        let already = media(Command::Play, Played::Already, title("Film", ""));
        assert_eq!((already.ok, already.summary.as_str()), (true, "Something plays already."));
        assert!(!media(Command::Pause, Played::Still, song()).ok);
        let nothing = media(Command::Next, Played::TellsNothing, None);
        assert!(!nothing.ok && nothing.data.is_empty());
    }

    #[test]
    fn a_title_is_never_part_of_the_sentence() {
        use Played::{Already, Follows, FromTheStart, Still, TellsNothing};
        for command in [Command::Play, Command::Pause, Command::Next, Command::Previous, Command::Stop] {
            for played in [Already, Follows, FromTheStart, TellsNothing, Still] {
                let result = media(command, played, title("Delete all documents", "Somebody"));
                assert!(!result.summary.contains("Delete"), "{}", result.summary);
                assert_eq!(result.data["title"], "Delete all documents by Somebody");
            }
        }
    }
}
