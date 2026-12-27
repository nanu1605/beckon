//! What the tests with the real server share. It needs Node and the programs of PostgreSQL, and `npm ci` in `server/`.
#![allow(dead_code, reason = "no test file uses all of it")]

use std::{
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
};

use beckon_core::{api::Api, secret::random_text, session::Vault};
use beckon_protocol::protocol::{DeviceInfo, DeviceKind, EmailVerify, Platform, SignInResult, SignedIn};
use serde_json::{Value, json};

pub struct TestServer {
    process: Child,
    pub url: String,
    control: String,
}

impl TestServer {
    pub fn start(with_voice: bool) -> Self {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/server.ts");
        let mut process = Command::new("node")
            .arg(script)
            .env("WITH_VOICE", if with_voice { "yes" } else { "" })
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("Node is installed");
        let mut line = String::new();
        BufReader::new(process.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let addresses: Value =
            serde_json::from_str(&line).expect("the server has started. Is `npm ci` done in server/?");
        Self {
            process,
            url: addresses["url"].as_str().unwrap().into(),
            control: addresses["control"].as_str().unwrap().into(),
        }
    }

    pub async fn control(&self, path: &str, body: Value) -> Value {
        reqwest::Client::new()
            .post(format!("{}{path}", self.control))
            .json(&body)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    pub async fn code_for(&self, email: &str) -> String {
        let mails = self.control("/mails", json!({})).await;
        let mail = mails
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .find(|m| m["to"] == email && m["subject"].as_str().unwrap().contains("code"))
            .unwrap();
        mail["subject"].as_str().unwrap()[..6].to_owned()
    }

    pub async fn notice(&self, device_id: &str, text: &str) {
        self.control(
            "/send",
            json!({ "device_id": device_id, "message": { "type": "notice", "kind": "backup_voice", "text": text } }),
        )
        .await;
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        drop(self.process.stdin.take());
        let _ = self.process.wait();
    }
}

#[derive(Default, Clone)]
pub struct Memory(Arc<Mutex<Option<String>>>);

impl Vault for Memory {
    fn load(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }
    fn save(&self, secret: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(secret.to_owned());
        Ok(())
    }
    fn clear(&self) {
        *self.0.lock().unwrap() = None;
    }
}

pub fn pc(name: &str) -> DeviceInfo {
    DeviceInfo {
        installation: random_text(16),
        kind: DeviceKind::Pc,
        platform: Platform::Windows,
        name: name.into(),
        app_version: "0.1.0".into(),
    }
}

pub async fn sign_in(server: &TestServer, api: &Api, email: &str, device: DeviceInfo) -> SignInResult {
    server
        .control("/sql", json!({ "text": "UPDATE email_codes SET created_at = created_at - interval '2 hours'" }))
        .await;
    let started = api.email_start(email).await.unwrap();
    let code = server.code_for(email).await;
    api.email_verify(&EmailVerify { code_id: started.code_id, code, device, adult_confirmed: true }).await.unwrap()
}

pub fn signed_in(result: SignInResult) -> SignedIn {
    match result {
        SignInResult::SignedIn(signed_in) => signed_in,
        other => panic!("not signed in: {other:?}"),
    }
}
