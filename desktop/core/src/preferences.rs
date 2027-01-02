//! What the user has set (spec 13.6). Some of it belongs to the user and is kept by the server, so that it is the same on all
//! devices. The rest belongs to this PC.

use beckon_protocol::protocol::{self, ChangeSettings, Character, GreetingMode, HindiScript, Humour, ReplyLength};
use serde::{Deserialize, Serialize};

use crate::{
    act::{MAIL, history, mail},
    devices::Pick,
    quiet::{self, Hours},
    settings::Settings,
};

/// Whether the floating orb is always there, or only while there is something to hear or to see (13.2).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrbShown {
    #[default]
    Always,
    Active,
}

/// Whether the app holds back while a game is on (13.7).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Game {
    #[default]
    Automatic,
    On,
    Off,
}

/// Everything that the page of the main window shows and changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[expect(clippy::struct_excessive_bools, reason = "each of them is a switch in the settings")]
pub struct Preferences {
    pub character: Character,
    /// How the assistant addresses the user. Empty for not at all.
    pub address: String,
    pub name: Option<String>,
    pub humour: Humour,
    pub reply_length: ReplyLength,
    pub hindi_script: HindiScript,
    pub greeting: GreetingMode,
    /// What the first greeting of the day may speak of (7.4).
    pub greeting_weather: bool,
    pub greeting_news: bool,
    pub greeting_pc: bool,
    /// For the weather. Empty as long as nobody has said it.
    pub city: String,
    /// Whether the microphone stays open for a moment after a reply (7.7).
    pub follow_up: bool,
    pub sounds: bool,
    /// The sound when something needs an approval.
    pub approval_sounds: bool,
    /// How loud the assistant speaks, in percent.
    pub volume: u8,
    /// The devices that the user has picked. Without one, it is the one that Windows uses.
    pub microphone: Option<Pick>,
    pub speaker: Option<Pick>,
    /// Where the assistant opens an email that it has written: `program`, `gmail`, `outlook` or `outlook_work`.
    pub email: String,
    /// The glass of the main window (13.3).
    pub glass: bool,
    pub orb: OrbShown,
    /// The large orb leans towards the mouse (15.6).
    pub follow_mouse: bool,
    /// Whether what is said stands on the screen as well.
    pub captions: bool,
    pub reduce_motion: bool,
    pub nudges: bool,
    pub nudges_a_day: u8,
    /// At these times, nothing comes by itself, and nothing is said aloud by itself.
    pub quiet_hours: bool,
    pub quiet_from: String,
    pub quiet_to: String,
    /// The same until the user switches it off again.
    pub quiet_mode: bool,
    pub game: Game,
    /// Windows itself keeps this, because the user can change it there as well. Whoever knows Windows fills it in.
    pub start_with_windows: bool,
}

/// One of them changes. A page sends it as `{ "sounds": false }`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Character(Character),
    Address(String),
    Name(Option<String>),
    Humour(Humour),
    ReplyLength(ReplyLength),
    Greeting(GreetingMode),
    GreetingWeather(bool),
    GreetingNews(bool),
    GreetingPc(bool),
    HindiScript(HindiScript),
    City(String),
    /// As the PC has it, such as Asia/Kolkata. Nobody chooses it here.
    TimeZone(String),
    FollowUp(bool),
    Sounds(bool),
    ApprovalSounds(bool),
    Volume(u8),
    Microphone(Option<Pick>),
    Speaker(Option<Pick>),
    Email(String),
    Glass(bool),
    Orb(OrbShown),
    FollowMouse(bool),
    Captions(bool),
    ReduceMotion(bool),
    Nudges(bool),
    NudgesADay(u8),
    QuietHours(bool),
    QuietFrom(String),
    QuietTo(String),
    QuietMode(bool),
    Game(Game),
    StartWithWindows(bool),
}

const ACCOUNT: &str = "account";
const FOLLOW_UP: &str = "follow_up";
const SOUNDS: &str = "sounds";
const APPROVAL_SOUNDS: &str = "approval_sounds";
const VOLUME: &str = "volume";
const GLASS: &str = "glass";
const ORB: &str = "orb_shown";
const FOLLOW_MOUSE: &str = "follow_mouse";
const CAPTIONS: &str = "captions";
const REDUCE_MOTION: &str = "reduce_motion";
const NUDGES: &str = "nudges";
const NUDGES_A_DAY: &str = "nudges_a_day";
const QUIET_HOURS: &str = "quiet_hours";
const QUIET_FROM: &str = "quiet_from";
const QUIET_TO: &str = "quiet_to";
const QUIET_MODE: &str = "quiet_mode";
const GAME: &str = "game";
const MICROPHONE: &str = "microphone";
const SPEAKER: &str = "speaker";
const TIME_ZONE: &str = "time_zone";

const ON: &str = "on";
const OFF: &str = "off";

/// So many a day at most, whatever a page says. "At most N a day" (13.8) starts with three.
const MOST_NUDGES: u8 = 5;
const USUAL_NUDGES: u8 = 3;
const USUAL_NIGHT: (&str, &str) = ("22:00", "08:00");

impl Preferences {
    /// What is known on this PC. For what belongs to the user, that is what the server has said the last time.
    pub fn open(settings: &Settings) -> Self {
        let on = |key| settings.get(key).as_deref() != Some(OFF);
        let off = |key| settings.get(key).as_deref() == Some(ON);
        let number = |key| settings.get(key).and_then(|text| text.parse::<u8>().ok());
        let time =
            |key, usual: &str| settings.get(key).and_then(|text| quiet::clock(&text)).unwrap_or(usual.to_owned());
        let device = |key| settings.get(key).and_then(|text| serde_json::from_str(&text).ok());
        let mut preferences = Self {
            character: Character::Sterling,
            address: String::new(),
            name: None,
            humour: Humour::Light,
            reply_length: ReplyLength::Normal,
            hindi_script: HindiScript::Roman,
            greeting: GreetingMode::Spoken,
            greeting_weather: true,
            greeting_news: false,
            greeting_pc: true,
            city: String::new(),
            follow_up: on(FOLLOW_UP),
            sounds: on(SOUNDS),
            approval_sounds: on(APPROVAL_SOUNDS),
            volume: number(VOLUME).unwrap_or(100).min(100),
            microphone: device(MICROPHONE),
            speaker: device(SPEAKER),
            email: mail::Setting::from_key(&settings.get(MAIL).unwrap_or_default()).key().to_owned(),
            glass: on(GLASS),
            orb: kept(settings, ORB),
            follow_mouse: on(FOLLOW_MOUSE),
            captions: on(CAPTIONS),
            reduce_motion: off(REDUCE_MOTION),
            nudges: on(NUDGES),
            nudges_a_day: number(NUDGES_A_DAY).unwrap_or(USUAL_NUDGES).clamp(1, MOST_NUDGES),
            quiet_hours: on(QUIET_HOURS),
            quiet_from: time(QUIET_FROM, USUAL_NIGHT.0),
            quiet_to: time(QUIET_TO, USUAL_NIGHT.1),
            quiet_mode: off(QUIET_MODE),
            game: kept(settings, GAME),
            start_with_windows: false,
        };
        if let Some(known) = settings.get(ACCOUNT).and_then(|text| serde_json::from_str(&text).ok()) {
            preferences.take_over(known);
        }
        preferences
    }

    fn take_over(&mut self, account: protocol::Settings) {
        self.character = account.character;
        self.address = account.address;
        self.name = account.name;
        self.humour = account.humour;
        self.hindi_script = account.hindi_script;
        self.city = account.city.unwrap_or_default();
        // An older server does not know all of these.
        self.greeting = account.greeting.unwrap_or(GreetingMode::Spoken);
        self.reply_length = account.reply_length.unwrap_or(ReplyLength::Normal);
        self.greeting_weather = account.greeting_weather.unwrap_or(true);
        self.greeting_news = account.greeting_news.unwrap_or(false);
        self.greeting_pc = account.greeting_pc.unwrap_or(true);
    }

    /// When nothing comes by itself every day, if the user wants that.
    pub fn night(&self) -> Option<Hours> {
        self.quiet_hours.then(|| Hours::new(&self.quiet_from, &self.quiet_to)).flatten()
    }

    /// The server has said what the user has set.
    pub fn hear(&mut self, settings: &Settings, account: &protocol::Settings) {
        self.take_over(account.clone());
        if let Ok(text) = serde_json::to_string(account) {
            settings.set(ACCOUNT, &text);
        }
    }

    /// Nobody is signed in any more, so nothing of the user stays on this PC.
    pub fn forget(settings: &Settings) {
        settings.remove(ACCOUNT);
        settings.remove(TIME_ZONE);
        // The server sends these lines again when the same person comes back.
        settings.remove(history::KEY);
    }

    /// "At four" means the clock of this PC. If the server knows another time zone, this is what it has to hear. Windows and the server do
    /// not always use the same name for one, so each is told only once. If the clock is wrong as well, somebody has set it by hand on a PC with
    /// a wrong time zone, and `here` has to be none: the time zone that the server has is the better one.
    pub fn other_time_zone(settings: &Settings, at_the_server: &str, here: Option<String>) -> Option<Change> {
        let here = here.filter(|zone| zone.contains('/'))?;
        let is_known = here == at_the_server || settings.get(TIME_ZONE).as_ref() == Some(&here);
        (!is_known).then_some(Change::TimeZone(here))
    }

    /// The server has taken this time zone. Without that, it is told again with the next connection.
    pub fn told_time_zone(settings: &Settings, zone: &str) {
        settings.set(TIME_ZONE, zone);
    }

    /// Changes what belongs to this PC. What belongs to the user goes to the server first, and this says what to send there.
    pub fn change(&mut self, settings: &Settings, change: Change) -> Option<ChangeSettings> {
        let on_or_off = |on: bool| (if on { ON } else { OFF }).to_owned();
        let written = |pick: &Option<Pick>| serde_json::to_string(pick).unwrap_or_default();
        let nothing = ChangeSettings {
            character: None,
            address: None,
            name: None,
            time_zone: None,
            city: None,
            humour: None,
            hindi_script: None,
            greeting: None,
            reply_length: None,
            greeting_weather: None,
            greeting_news: None,
            greeting_pc: None,
        };
        let (key, value) = match change {
            Change::Character(character) => return Some(ChangeSettings { character: Some(character), ..nothing }),
            Change::Address(address) => return Some(ChangeSettings { address: Some(address), ..nothing }),
            // An empty name takes the last one away.
            Change::Name(name) => return Some(ChangeSettings { name: Some(name.unwrap_or_default()), ..nothing }),
            Change::Humour(humour) => return Some(ChangeSettings { humour: Some(humour), ..nothing }),
            Change::ReplyLength(length) => return Some(ChangeSettings { reply_length: Some(length), ..nothing }),
            Change::GreetingWeather(on) => return Some(ChangeSettings { greeting_weather: Some(on), ..nothing }),
            Change::GreetingNews(on) => return Some(ChangeSettings { greeting_news: Some(on), ..nothing }),
            Change::GreetingPc(on) => return Some(ChangeSettings { greeting_pc: Some(on), ..nothing }),
            Change::Greeting(greeting) => return Some(ChangeSettings { greeting: Some(greeting), ..nothing }),
            Change::HindiScript(script) => return Some(ChangeSettings { hindi_script: Some(script), ..nothing }),
            Change::City(city) => return Some(ChangeSettings { city: Some(city), ..nothing }),
            Change::TimeZone(zone) => return Some(ChangeSettings { time_zone: Some(zone), ..nothing }),
            Change::FollowUp(on) => {
                self.follow_up = on;
                (FOLLOW_UP, on_or_off(on))
            }
            Change::Sounds(on) => {
                self.sounds = on;
                (SOUNDS, on_or_off(on))
            }
            Change::ApprovalSounds(on) => {
                self.approval_sounds = on;
                (APPROVAL_SOUNDS, on_or_off(on))
            }
            Change::Volume(percent) => {
                self.volume = percent.min(100);
                (VOLUME, self.volume.to_string())
            }
            Change::Microphone(pick) => {
                let value = written(&pick);
                self.microphone = pick;
                (MICROPHONE, value)
            }
            Change::Speaker(pick) => {
                let value = written(&pick);
                self.speaker = pick;
                (SPEAKER, value)
            }
            Change::Email(key) => {
                let key = mail::Setting::from_key(&key).key();
                key.clone_into(&mut self.email);
                (MAIL, key.to_owned())
            }
            Change::Glass(on) => {
                self.glass = on;
                (GLASS, on_or_off(on))
            }
            Change::Orb(shown) => {
                self.orb = shown;
                (ORB, word(&shown))
            }
            Change::FollowMouse(on) => {
                self.follow_mouse = on;
                (FOLLOW_MOUSE, on_or_off(on))
            }
            Change::Captions(on) => {
                self.captions = on;
                (CAPTIONS, on_or_off(on))
            }
            Change::ReduceMotion(on) => {
                self.reduce_motion = on;
                (REDUCE_MOTION, on_or_off(on))
            }
            Change::Nudges(on) => {
                self.nudges = on;
                (NUDGES, on_or_off(on))
            }
            Change::NudgesADay(most) => {
                self.nudges_a_day = most.clamp(1, MOST_NUDGES);
                (NUDGES_A_DAY, self.nudges_a_day.to_string())
            }
            Change::QuietHours(on) => {
                self.quiet_hours = on;
                (QUIET_HOURS, on_or_off(on))
            }
            // A page only sends times. Anything else changes nothing.
            Change::QuietFrom(time) => {
                self.quiet_from = quiet::clock(&time).unwrap_or_else(|| self.quiet_from.clone());
                (QUIET_FROM, self.quiet_from.clone())
            }
            Change::QuietTo(time) => {
                self.quiet_to = quiet::clock(&time).unwrap_or_else(|| self.quiet_to.clone());
                (QUIET_TO, self.quiet_to.clone())
            }
            Change::QuietMode(on) => {
                self.quiet_mode = on;
                (QUIET_MODE, on_or_off(on))
            }
            Change::Game(game) => {
                self.game = game;
                (GAME, word(&game))
            }
            // Only Windows knows it.
            Change::StartWithWindows(on) => {
                self.start_with_windows = on;
                return None;
            }
        };
        settings.set(key, &value);
        None
    }
}

/// How one of a few choices is written down.
fn word<T: Serialize>(choice: &T) -> String {
    serde_json::to_value(choice).ok().and_then(|value| value.as_str().map(str::to_owned)).unwrap_or_default()
}

fn kept<T: for<'a> Deserialize<'a> + Default>(settings: &Settings, key: &str) -> T {
    settings.get(key).and_then(|word| serde_json::from_value(word.into()).ok()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secret::random_text;

    fn settings() -> Settings {
        Settings::open(&std::env::temp_dir().join(format!("beckon-preferences-{}", random_text(6))))
    }

    fn change(text: &str) -> Change {
        serde_json::from_str(text).unwrap()
    }

    fn account(text: &str) -> protocol::Settings {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn the_server_hears_once_which_time_zone_the_pc_has() {
        let settings = Settings::in_memory();
        let zone = |settings: &Settings, server: &str, here: Option<&str>| match Preferences::other_time_zone(
            settings,
            server,
            here.map(str::to_owned),
        ) {
            Some(Change::TimeZone(zone)) => zone,
            _ => String::new(),
        };
        assert_eq!(zone(&settings, "Asia/Kolkata", Some("Asia/Kolkata")), "");
        assert_eq!(zone(&settings, "Asia/Kolkata", None), "");
        assert_eq!(zone(&settings, "Asia/Kolkata", Some("+05:30")), "");
        // Windows still calls it so.
        assert_eq!(zone(&settings, "Asia/Kolkata", Some("Asia/Calcutta")), "Asia/Calcutta");
        let mut mine = Preferences::open(&settings);
        let change = mine.change(&settings, Change::TimeZone("Asia/Calcutta".to_owned())).unwrap();
        assert_eq!((change.time_zone.as_deref(), change.city), (Some("Asia/Calcutta"), None));
        assert_eq!(
            zone(&settings, "Asia/Kolkata", Some("Asia/Calcutta")),
            "Asia/Calcutta",
            "the server has not answered"
        );
        Preferences::told_time_zone(&settings, "Asia/Calcutta");
        assert_eq!(zone(&settings, "Asia/Kolkata", Some("Asia/Calcutta")), "");
        assert_eq!(zone(&settings, "Asia/Kolkata", Some("Europe/London")), "Europe/London");
        Preferences::forget(&settings);
        assert_eq!(
            zone(&settings, "Asia/Kolkata", Some("Asia/Calcutta")),
            "Asia/Calcutta",
            "somebody else may sign in"
        );
    }

    #[test]
    fn what_belongs_to_this_pc_is_kept_here_and_the_rest_goes_to_the_server() {
        let settings = settings();
        let mut preferences = Preferences::open(&settings);
        assert!(preferences.follow_up && preferences.sounds && preferences.microphone.is_none());

        assert_eq!(preferences.change(&settings, change(r#"{"follow_up":false}"#)), None);
        assert_eq!(preferences.change(&settings, change(r#"{"sounds":false}"#)), None);
        assert_eq!(preferences.change(&settings, change(r#"{"microphone":{"id":"mic-7","name":"Headset"}}"#)), None);
        assert_eq!(Preferences::open(&settings), preferences);
        let headset = Pick { id: "mic-7".into(), name: "Headset".into() };
        assert_eq!(
            (preferences.follow_up, preferences.sounds, preferences.microphone.as_ref()),
            (false, false, Some(&headset))
        );
        assert_eq!(preferences.email, "program");
        assert_eq!(preferences.change(&settings, change(r#"{"email":"outlook_work"}"#)), None);
        assert_eq!(Preferences::open(&settings).email, "outlook_work");
        preferences.change(&settings, change(r#"{"email":"carrier pigeon"}"#));
        assert_eq!(Preferences::open(&settings).email, "program");
        preferences.change(&settings, change(r#"{"microphone":null}"#));
        assert_eq!(Preferences::open(&settings).microphone, None);

        let sent = preferences.change(&settings, change(r#"{"character":"vesper"}"#)).unwrap();
        assert_eq!(serde_json::to_string(&sent).unwrap(), r#"{"character":"vesper"}"#);
        assert_eq!(preferences.character, Character::Sterling, "it counts when the server has it");
        let sent = preferences.change(&settings, change(r#"{"hindi_script":"devanagari"}"#)).unwrap();
        assert_eq!(serde_json::to_string(&sent).unwrap(), r#"{"hindi_script":"devanagari"}"#);
        assert!(serde_json::from_str::<Change>(r#"{"wake_word":true}"#).is_err());
        let sent = preferences.change(&settings, change(r#"{"name":""}"#)).unwrap();
        assert_eq!(serde_json::to_string(&sent).unwrap(), r#"{"name":""}"#);
        let sent = preferences.change(&settings, change(r#"{"greeting_news":true}"#)).unwrap();
        assert_eq!(serde_json::to_string(&sent).unwrap(), r#"{"greeting_news":true}"#);
    }

    #[test]
    fn what_this_pc_looks_like_and_when_it_is_quiet_stays_over_a_restart() {
        let settings = settings();
        let mut mine = Preferences::open(&settings);
        let usual = (mine.glass, mine.captions, mine.reduce_motion, mine.quiet_mode, mine.orb, mine.game);
        assert_eq!(usual, (true, true, false, false, OrbShown::Always, Game::Automatic));
        assert_eq!((mine.volume, mine.nudges_a_day, mine.quiet_from.as_str()), (100, 3, "22:00"));
        for text in [
            r#"{"glass":false}"#,
            r#"{"orb":"active"}"#,
            r#"{"follow_mouse":false}"#,
            r#"{"captions":false}"#,
            r#"{"reduce_motion":true}"#,
            r#"{"nudges":false}"#,
            r#"{"nudges_a_day":200}"#,
            r#"{"quiet_from":"9:30"}"#,
            r#"{"quiet_to":"25:00"}"#,
            r#"{"quiet_mode":true}"#,
            r#"{"game":"off"}"#,
            r#"{"volume":140}"#,
            r#"{"approval_sounds":false}"#,
        ] {
            assert_eq!(mine.change(&settings, change(text)), None, "{text}");
        }
        assert_eq!(Preferences::open(&settings), mine);
        assert_eq!((mine.volume, mine.nudges_a_day), (100, 5));
        assert_eq!((mine.quiet_from.as_str(), mine.quiet_to.as_str()), ("09:30", "08:00"), "25:00 is no time");
        assert!(mine.night().is_some());
        mine.change(&settings, change(r#"{"quiet_hours":false}"#));
        assert!(mine.night().is_none());
        // What Windows keeps is not written down here.
        mine.change(&settings, change(r#"{"start_with_windows":true}"#));
        assert!(mine.start_with_windows && !Preferences::open(&settings).start_with_windows);
    }

    #[test]
    fn what_the_server_says_is_there_at_the_next_start_until_the_user_signs_out() {
        let settings = settings();
        let mut preferences = Preferences::open(&settings);
        preferences.hear(
            &settings,
            &account(
                r#"{"character":"vesper","address":"boss","name":"Asha","time_zone":"Asia/Kolkata","humour":"light",
                    "hindi_script":"roman","greeting":"text"}"#,
            ),
        );
        let again = Preferences::open(&settings);
        assert_eq!(again, preferences);
        assert_eq!(
            (again.address.as_str(), again.name.as_deref(), again.greeting),
            ("boss", Some("Asha"), GreetingMode::Text)
        );
        assert_eq!(serde_json::to_value(&again).unwrap()["character"], "vesper");
        Preferences::forget(&settings);
        assert_eq!(Preferences::open(&settings).address, "");
    }
}
