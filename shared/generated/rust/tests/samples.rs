//! The same sample messages are read by the Rust, the TypeScript and the Dart types (spec 18.1), so that the three can
//! never drift apart.

use std::{fs, path::PathBuf};

use beckon_protocol::{
    actions::{ACTION_IDS, ActionCall, ActionTier},
    protocol::{AppToServer, Codec, OrbState, ServerToApp},
    sound::SoundFrame,
};
use serde_json::{Value, json};

fn samples(folder: &str) -> Vec<(String, Value)> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../protocol/samples").join(folder);
    let mut all: Vec<_> = fs::read_dir(path)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            (name, serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap())
        })
        .collect();
    all.sort_by(|a, b| a.0.cmp(&b.0));
    all
}

#[test]
fn every_message_from_the_apps_survives_the_way_there_and_back() {
    let all = samples("app-to-server");
    assert_eq!(all.len(), 20);
    for (name, value) in all {
        let message: AppToServer = serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(message.kind(), name);
        assert_eq!(serde_json::to_value(&message).unwrap(), value, "{name}");
    }
}

#[test]
fn every_message_from_the_server_survives_the_way_there_and_back() {
    let all = samples("server-to-app");
    assert_eq!(all.len(), 22);
    for (name, value) in all {
        let message: ServerToApp = serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(message.kind(), name);
        assert_eq!(serde_json::to_value(&message).unwrap(), value, "{name}");
    }
}

#[test]
fn an_older_app_carries_on_when_the_server_is_newer() {
    for (name, value) in samples("newer-server") {
        let message: ServerToApp = serde_json::from_value(value).unwrap_or_else(|e| panic!("{name}: {e}"));
        match name.as_str() {
            "unknown-type" => {
                assert_eq!(message, ServerToApp::Unknown);
                assert!(serde_json::to_value(&message).is_err(), "an unknown message can never be sent on");
            }
            "unknown-field" => assert_eq!(message.kind(), "notice"),
            "unknown-value" => {
                assert!(matches!(&message, ServerToApp::State(m) if m.state == OrbState::Unknown));
                assert!(serde_json::to_value(&message).is_err(), "an unknown value can never be sent on");
            }
            other => panic!("no test for {other}"),
        }
    }
}

/// When the owner sets the server back to the version before, the new app has to go on.
#[test]
fn a_newer_app_carries_on_when_the_server_is_older() {
    for (name, value) in samples("older-server") {
        let message: ServerToApp = serde_json::from_value(value).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(message.kind(), "welcome");
    }
}

#[test]
fn a_printed_message_never_shows_its_content() {
    for (name, value) in samples("app-to-server") {
        let message: AppToServer = serde_json::from_value(value).unwrap();
        let printed = format!("{message:?}");
        assert!(printed.starts_with(&format!("{name}(msg-")), "{printed}");
        assert!(printed.len() < 60, "{printed}");
    }
}

#[test]
fn actions_are_read_strictly() {
    let call = |action: &str, parameters: Value| {
        serde_json::from_value::<ActionCall>(json!({ "action": action, "parameters": parameters }))
    };

    let volume = call("system.volume", json!({ "level": 30 })).unwrap();
    assert_eq!((volume.action(), volume.tier()), ("system.volume", ActionTier::Everyday));
    assert_eq!(call("files.delete", json!({ "items": ["a.txt"] })).map(|c| c.tier()).ok(), Some(ActionTier::Risky));
    assert_eq!(format!("{:?}", call("web.open", json!({ "url": "https://example.com/secret" })).unwrap()), "web.open");

    assert!(call("shell.run", json!({ "command": "whoami" })).is_err());
    assert!(call("system.volume", json!({ "level": 30, "as_admin": true })).is_err());
    assert!(call("system.volume", json!({ "level": "loud" })).is_err());
    assert_eq!(ACTION_IDS.len(), 40);
}

fn bytes_of(hex: &Value) -> Vec<u8> {
    let digits: String = hex.as_str().unwrap().split(' ').collect();
    (0..digits.len()).step_by(2).map(|i| u8::from_str_radix(&digits[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn a_piece_of_sound_survives_the_way_there_and_back() {
    let all = samples("sound");
    assert_eq!(all.len(), 2);
    for (name, value) in all {
        let bytes = bytes_of(&value["bytes"]);
        let frame = SoundFrame::read(&bytes).unwrap_or_else(|| panic!("{name}"));
        let number = |key: &str| u32::try_from(value[key].as_u64().unwrap()).unwrap();
        assert_eq!(
            (frame.session_id.as_str(), frame.turn, frame.number),
            (value["session_id"].as_str().unwrap(), number("turn"), number("number"))
        );
        assert_eq!(serde_json::to_value(frame.codec).unwrap(), value["codec"]);
        assert_eq!(json!([frame.quiet, frame.first_words]), json!([value["quiet"], value["first_words"]]));
        assert_eq!(frame.sound, bytes_of(&value["sound"]));
        assert_eq!(frame.pack().unwrap(), bytes, "{name}");
        assert_eq!(format!("{frame:?}"), format!("SoundFrame({}, {})", frame.turn, frame.number));

        assert!(SoundFrame::read(&bytes[..28]).is_none(), "a head without any sound");
        for (at, wrong) in [(0, 2), (1, 9)] {
            let mut other = bytes.clone();
            other[at] = wrong;
            assert!(SoundFrame::read(&other).is_none());
        }
        assert!(SoundFrame { codec: Codec::Unknown, ..frame.clone() }.pack().is_none());
        assert!(SoundFrame { session_id: "conv-0001".to_owned(), ..frame }.pack().is_none());
    }
    assert!(SoundFrame::read(&[]).is_none());
}
