//! What the user has set (spec 13.6). Some of it belongs to the user and is kept by the server, so that it is the same on all
//! devices. The rest belongs to this PC.

use beckon_protocol::protocol::{self, ChangeSettings, Character, GreetingMode, HindiScript};
use serde::{Deserialize, Serialize};

use crate::{
    act::{MAIL, history, mail},
    devices::Pick,
    settings::Settings,
};

/// Everything that the page of the main window shows and changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Preferences {
    pub character: Character,
    /// How the assistant addresses the user. Empty for not at all.
    pub address: String,
    pub name: Option<String>,
    pub greeting: GreetingMode,
    pub hindi_script: HindiScript,
    /// For the weather. Empty as long as nobody has said it.
    pub city: String,
    /// Whether the microphone stays open for a moment after a reply (7.7).
    pub follow_up: bool,
    pub sounds: bool,
    /// The devices that the user has picked. Without one, it is the one that Windows uses.
    pub microphone: Option<Pick>,
    pub speaker: Option<Pick>,
    /// Where the assistant opens an email that it has written: `program`, `gmail`, `outlook` or `outlook_work`.
    pub email: String,
}

/// One of them changes. A page sends it as `{ "sounds": false }`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Character(Character),
    Address(String),
    Greeting(GreetingMode),
    HindiScript(HindiScript),
    City(String),
    /// As the PC has it, such as Asia/Kolkata. Nobody chooses it here.
    TimeZone(String),
    FollowUp(bool),
    Sounds(bool),
    Microphone(Option<Pick>),
    Speaker(Option<Pick>),
    Email(String),
}

const ACCOUNT: &str = "account";
const FOLLOW_UP: &str = "follow_up";
const SOUNDS: &str = "sounds";
const MICROPHONE: &str = "microphone";
const SPEAKER: &str = "speaker";
const TIME_ZONE: &str = "time_zone";

const OFF: &str = "off";

impl Preferences {
    /// What is known on this PC. For what belongs to the user, that is what the server has said the last time.
    pub fn open(settings: &Settings) -> Self {
        let on = |key| settings.get(key).as_deref() != Some(OFF);
        let device = |key| settings.get(key).and_then(|text| serde_json::from_str(&text).ok());
        let mut preferences = Self {
            character: Character::Sterling,
            address: String::new(),
            name: None,
            greeting: GreetingMode::Spoken,
            hindi_script: HindiScript::Roman,
            city: String::new(),
            follow_up: on(FOLLOW_UP),
            sounds: on(SOUNDS),
            microphone: device(MICROPHONE),
            speaker: device(SPEAKER),
            email: mail::Setting::from_key(&settings.get(MAIL).unwrap_or_default()).key().to_owned(),
        };
        if let Some(known) = settings.get(ACCOUNT).and_then(|text| serde_json::from_str(&text).ok()) {
            preferences.take_over(known);
        }
        preferences
    }

    fn take_over(&mut self, account: protocol::Settings) {
        let protocol::Settings { character, address, name, greeting, hindi_script, city, .. } = account;
        // An older server knows no greeting.
        let greeting = greeting.unwrap_or(GreetingMode::Spoken);
        let city = city.unwrap_or_default();
        *self = Self { character, address, name, greeting, hindi_script, city, ..self.clone() };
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
        let on_or_off = |on| if on { "on" } else { OFF };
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
        };
        let (key, value) = match change {
            Change::Character(character) => return Some(ChangeSettings { character: Some(character), ..nothing }),
            Change::Address(address) => return Some(ChangeSettings { address: Some(address), ..nothing }),
            Change::Greeting(greeting) => return Some(ChangeSettings { greeting: Some(greeting), ..nothing }),
            Change::HindiScript(script) => return Some(ChangeSettings { hindi_script: Some(script), ..nothing }),
            Change::City(city) => return Some(ChangeSettings { city: Some(city), ..nothing }),
            Change::TimeZone(zone) => return Some(ChangeSettings { time_zone: Some(zone), ..nothing }),
            Change::FollowUp(on) => {
                self.follow_up = on;
                (FOLLOW_UP, on_or_off(on).to_owned())
            }
            Change::Sounds(on) => {
                self.sounds = on;
                (SOUNDS, on_or_off(on).to_owned())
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
        };
        settings.set(key, &value);
        None
    }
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
        assert!(serde_json::from_str::<Change>(r#"{"glass":true}"#).is_err());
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
