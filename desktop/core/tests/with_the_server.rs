//! The app against the real server: signing in, moving to this PC, staying signed in and coming back. It needs Node and the
//! programs of PostgreSQL, and `npm ci` in `server/`.

use std::{
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

use beckon_core::{
    api::{Api, ApiError},
    browser::BrowserSignIn,
    link::{Link, LinkCommand, LinkEvent, envelope},
    secret::random_text,
    session::{Session, Vault},
};
use beckon_protocol::protocol::{
    AppToServer, DeviceInfo, DeviceKind, EmailVerify, GoogleSignIn, Platform, ServerToApp, SignInResult, SignedIn,
    TextInputMessage,
};
use serde_json::{Value, json};
use tokio::{sync::mpsc, time::timeout};

struct TestServer {
    process: Child,
    url: String,
    control: String,
}

impl TestServer {
    fn start() -> Self {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/server.ts");
        let mut process = Command::new("node")
            .arg(script)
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

    async fn control(&self, path: &str, body: Value) -> Value {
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

    async fn code_for(&self, email: &str) -> String {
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

    async fn notice(&self, device_id: &str, text: &str) {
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
struct Memory(Arc<Mutex<Option<String>>>);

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

fn pc(name: &str) -> DeviceInfo {
    DeviceInfo {
        installation: random_text(16),
        kind: DeviceKind::Pc,
        platform: Platform::Windows,
        name: name.into(),
        app_version: "0.1.0".into(),
    }
}

async fn sign_in(server: &TestServer, api: &Api, email: &str, device: DeviceInfo) -> SignInResult {
    server
        .control("/sql", json!({ "text": "UPDATE email_codes SET created_at = created_at - interval '2 hours'" }))
        .await;
    let started = api.email_start(email).await.unwrap();
    let code = server.code_for(email).await;
    api.email_verify(&EmailVerify { code_id: started.code_id, code, device, adult_confirmed: true }).await.unwrap()
}

fn signed_in(result: SignInResult) -> SignedIn {
    match result {
        SignInResult::SignedIn(signed_in) => signed_in,
        other => panic!("not signed in: {other:?}"),
    }
}

async fn next(events: &mut mpsc::UnboundedReceiver<LinkEvent>) -> LinkEvent {
    timeout(Duration::from_secs(10), events.recv())
        .await
        .expect("something happens in time")
        .expect("the connection still runs")
}

async fn online(events: &mut mpsc::UnboundedReceiver<LinkEvent>) -> bool {
    loop {
        if let LinkEvent::Online(welcome) = next(events).await {
            return welcome.resumed;
        }
    }
}

fn text_of(event: LinkEvent) -> String {
    match event {
        LinkEvent::Message(ServerToApp::Notice(notice)) => notice.text,
        LinkEvent::Message(ServerToApp::AnswerPanel(panel)) => panel.text,
        other => panic!("not a text: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_and_the_server_work_together() {
    let server = TestServer::start();
    let api = Api::new(&server.url);
    let config = api.config().await.unwrap();
    assert!(config.email_sign_in && config.google_client_id.is_some());

    // A wrong code gives a message for the user, and the log would only see the code of the error.
    let started = api.email_start("asha@example.com").await.unwrap();
    let wrong = EmailVerify { code_id: started.code_id, code: "000000".into(), device: pc("X"), adult_confirmed: true };
    let error = api.email_verify(&wrong).await.unwrap_err();
    assert_eq!(
        (error.message(), format!("{error:?}").as_str()),
        ("This is not the right code. Check the e-mail and try again.", "refused 401 code_wrong")
    );

    // Signing in, and what is kept.
    let vault = Memory::default();
    let session = Session::open(api.clone(), Arc::new(vault.clone()));
    assert!(session.account().await.is_none());
    let account =
        session.begin(signed_in(sign_in(&server, &api, "asha@example.com", pc("OFFICE-PC")).await)).await.unwrap();
    assert_eq!(account.email, "asha@example.com");

    // The connection, and a message that goes all the way.
    let (link, tell, mut events) = Link::new(session.clone(), "0.1.0");
    let running = tokio::spawn(link.run());
    assert!(!online(&mut events).await);
    let (id, v, ts) = envelope();
    tell.send(LinkCommand::Send(AppToServer::TextInput(TextInputMessage {
        id,
        v,
        ts,
        session_id: None,
        text: "Chrome kholo".into(),
    })))
    .await
    .unwrap();
    assert!(text_of(next(&mut events).await).contains("can't answer yet"));

    // The line is cut. What is sent meanwhile arrives afterwards, once and in order.
    server.notice(&account.device_id, "one").await;
    assert_eq!(text_of(next(&mut events).await), "one");
    server.control("/cut", json!({})).await;
    server.notice(&account.device_id, "two").await;
    server.notice(&account.device_id, "three").await;
    assert_eq!(next(&mut events).await, LinkEvent::Offline);
    assert!(online(&mut events).await, "the server knows what was missed");
    assert_eq!((text_of(next(&mut events).await), text_of(next(&mut events).await)), ("two".into(), "three".into()));

    // The network has changed: the app comes back at once.
    tell.send(LinkCommand::TryNow).await.unwrap();
    assert_eq!(next(&mut events).await, LinkEvent::Offline);
    online(&mut events).await;

    // The tokens are renewed, and the new one is kept, so that the app is still signed in after a restart.
    let (first, kept) = (session.access().await.unwrap(), vault.load());
    assert_eq!(session.access().await.unwrap(), first, "it is good for a while");
    session.distrust(&first).await;
    let several = tokio::join!(session.access(), session.access(), session.access());
    assert_eq!(several.0, several.1);
    assert_eq!(several.1, several.2, "only one refresh runs");
    assert_ne!(vault.load(), kept);
    let restarted = Session::open(api.clone(), Arc::new(vault.clone()));
    assert_eq!(restarted.account().await, Some(account.clone()));
    restarted.access().await.unwrap();
    assert!(session.access().await.is_ok());

    // Another PC wants Beckon. The user says yes there, and this one is signed out at once.
    let SignInResult::DeviceTaken(taken) = sign_in(&server, &api, "asha@example.com", pc("HOME-PC")).await else {
        panic!("two PCs")
    };
    assert_eq!((taken.other_device.as_str(), taken.moves_left), ("OFFICE-PC", 3));
    let home = Session::open(api.clone(), Arc::new(Memory::default()));
    home.begin(signed_in(api.move_here(&taken.ticket).await.unwrap())).await.unwrap();
    loop {
        if next(&mut events).await == LinkEvent::SignedOut {
            break;
        }
    }
    timeout(Duration::from_secs(5), running).await.unwrap().unwrap();

    // Signing out forgets everything, and the token is worth nothing any more.
    let access = home.access().await.unwrap();
    home.end().await;
    assert!(home.account().await.is_none());
    assert!(home.access().await.unwrap_err().is_signed_out());
    assert!(api.sign_out(&access).await.unwrap_err().is_signed_out());
}

#[tokio::test(flavor = "multi_thread")]
async fn google_signs_in_through_the_browser() {
    let server = TestServer::start();
    let api = Api::new(&server.url);
    let sign_in = BrowserSignIn::start(&api.config().await.unwrap().google_client_id.unwrap()).await.unwrap();
    let page = url::Url::parse(sign_in.page()).unwrap();
    let parameter = |name: &str| page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();

    // The browser: the user signs in on Google's page, and Google sends the browser back with a code.
    let answer = server
        .control(
            "/google",
            json!({ "sub": "g-1", "email": "ravi@gmail.com", "given_name": "Ravi", "nonce": parameter("nonce") }),
        )
        .await;
    let mut back = url::Url::parse(&parameter("redirect_uri")).unwrap();
    back.query_pairs_mut()
        .append_pair("state", &parameter("state"))
        .append_pair("code", answer["code"].as_str().unwrap())
        .append_pair("iss", "https://accounts.google.com");
    let browser = tokio::spawn(async move { reqwest::get(back).await.unwrap().text().await.unwrap() });
    let code = sign_in.finish().await.ok().unwrap();
    assert!(browser.await.unwrap().contains("go back to Beckon"));

    let body = GoogleSignIn {
        code: code.code,
        code_verifier: code.code_verifier,
        redirect_uri: code.redirect_uri,
        nonce: code.nonce,
        device: pc("OFFICE-PC"),
        adult_confirmed: true,
    };
    let signed_in = signed_in(api.google(&body).await.unwrap());
    assert_eq!((signed_in.user.email.as_str(), signed_in.new_account), ("ravi@gmail.com", true));
    assert!(matches!(api.google(&body).await, Err(ApiError::Refused { status: 401, .. })), "a code works once");
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_server_the_app_is_offline_and_keeps_its_sign_in() {
    let server = TestServer::start();
    let api = Api::new(&server.url);
    let vault = Memory::default();
    let session = Session::open(api.clone(), Arc::new(vault.clone()));
    session.begin(signed_in(sign_in(&server, &api, "offline@example.com", pc("OFFICE-PC")).await)).await.unwrap();
    let (link, tell, mut events) = Link::new(session.clone(), "0.1.0");
    tokio::spawn(link.run());
    online(&mut events).await;

    let access = session.access().await.unwrap();
    drop(server);
    assert_eq!(next(&mut events).await, LinkEvent::Offline);
    session.distrust(&access).await;
    assert_eq!(session.access().await, Err(ApiError::Offline));
    assert!(
        session.account().await.is_some() && vault.load().is_some(),
        "nobody is signed out because the internet is gone"
    );
    assert_eq!(api.config().await.map(|_| ()), Err(ApiError::Offline));
    drop(tell);
}
