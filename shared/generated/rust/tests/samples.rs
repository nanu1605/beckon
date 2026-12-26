//! The same sample messages are read by the Rust, the TypeScript and the Dart types (spec 18.1), so that the three can
//! never drift apart.

use std::{fs, path::PathBuf};

use beckon_protocol::{
    actions::{ACTION_IDS, ActionCall, ActionTier},
    protocol::{AppToServer, OrbState, ServerToApp},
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
    assert_eq!(all.len(), 16);
    for (name, value) in all {
        let message: AppToServer = serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(message.kind(), name);
        assert_eq!(serde_json::to_value(&message).unwrap(), value, "{name}");
    }
}

#[test]
fn every_message_from_the_server_survives_the_way_there_and_back() {
    let all = samples("server-to-app");
    assert_eq!(all.len(), 17);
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
