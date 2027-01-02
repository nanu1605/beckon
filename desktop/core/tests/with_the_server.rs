//! The app against the real server: signing in, moving to this PC, staying signed in and coming back. It needs Node and the
//! programs of PostgreSQL, and `npm ci` in `server/`.

mod common;

use std::{sync::Arc, time::Duration};

use beckon_core::{
    api::{Api, ApiError, Belongs, Mine},
    browser::BrowserSignIn,
    link::{Link, LinkCommand, LinkEvent, envelope},
    session::{Session, Vault},
    sign_in::{SignIn, Step, Ways},
};
use beckon_protocol::protocol::{
    ActivityReportMessage, AppToServer, ChangeReminder, ChangeReminderRepeat, ChangeSettings, EmailVerify,
    GoogleSignIn, NewReminder, PersonalChangedWhat as What, Repeat, ReplyLength, ResultCode, RoutineStep, ServerToApp,
    SignInResult, Source, TextInputMessage, WriteRoutine,
};
use common::{Memory, TestServer, pc, sign_in, signed_in};
use serde_json::json;
use tokio::{sync::mpsc, time::timeout};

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
    let LinkEvent::Message(message) = event else { panic!("not a message: {event:?}") };
    match *message {
        ServerToApp::Notice(notice) => notice.text,
        ServerToApp::AnswerPanel(panel) => panel.text,
        other => panic!("not a text: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_and_the_server_work_together() {
    let server = TestServer::start(false);
    let api = Api::new(&server.url);
    let config = api.config().await.unwrap();
    assert!(config.email_sign_in && config.google_client_id.is_some());

    // A wrong code gives a message for the user, and the log would only see the code of the error.
    let started = api.email_start("asha@example.com").await.unwrap();
    let wrong = EmailVerify { code_id: started.code_id, code: "000000".into(), device: pc("X"), adult_confirmed: true };
    let error = api.email_verify(&wrong).await.unwrap_err();
    assert_eq!(
        (error.message(), format!("{error:?}").as_str()),
        ("This is not the right code. Check the email and try again.", "refused 401 code_wrong")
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
    let typed = AppToServer::TextInput(TextInputMessage { id, v, ts, session_id: None, text: "Chrome kholo".into() });
    tell.send(LinkCommand::Send(Box::new(typed))).await.unwrap();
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

    // What stands in front of the server may turn away a caller that does not say what it is.
    let me = concat!("Beckon/", env!("CARGO_PKG_VERSION"));
    assert_eq!(server.control("/callers", json!({})).await, json!([format!("request {me}"), format!("upgrade {me}")]));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_was_done_reaches_the_server_also_after_a_break() {
    // Without the voice, the server knows no actions either.
    let server = TestServer::start(true);
    let api = Api::new(&server.url);
    let session = Session::open(api.clone(), Arc::new(Memory::default()));
    session.begin(signed_in(sign_in(&server, &api, "asha@example.com", pc("OFFICE-PC")).await)).await.unwrap();
    let (link, tell, mut events) = Link::new(session.clone(), "0.2.0");
    tokio::spawn(link.run());
    let say = async |summary: &str| {
        let (id, v, ts) = envelope();
        let (action, summary, code) = ("undo_last".to_owned(), summary.to_owned(), ResultCode::Done);
        let report = AppToServer::ActivityReport(ActivityReportMessage { id, v, ts, action, summary, code });
        tell.send(LinkCommand::Send(Box::new(report))).await.unwrap();
    };
    let added = async |events: &mut mpsc::UnboundedReceiver<LinkEvent>| loop {
        if let LinkEvent::Message(message) = next(events).await
            && let ServerToApp::ActivityAdded(added) = *message
        {
            break added.item;
        }
    };

    // Before the server has said welcome, it takes nothing. This one waits for it.
    say("First.").await;
    online(&mut events).await;
    assert_eq!(
        (added(&mut events).await.summary.as_str(), session.activity(None).await.unwrap().items.len()),
        ("First.", 1)
    );

    // The line breaks, and the user undoes something meanwhile.
    server.control("/cut", json!({})).await;
    while next(&mut events).await != LinkEvent::Offline {}
    say("Second.").await;
    say("Third.").await;
    assert_eq!(
        (added(&mut events).await.summary, added(&mut events).await.summary),
        ("Second.".into(), "Third.".into())
    );
    let page = session.activity(None).await.unwrap();
    let texts: Vec<_> = page.items.iter().map(|item| (item.summary.as_str(), item.source)).collect();
    assert_eq!(texts, [("Third.", Source::App), ("Second.", Source::App), ("First.", Source::App)]);
    assert!(!page.more);
    let older = session.activity(Some(page.items[1].activity_id)).await.unwrap();
    assert_eq!(older.items.len(), 1);

    // Nobody can send a text or a picture that the server has not asked for.
    let picture =
        Belongs { kind: "image/jpeg", bytes: vec![0xff, 0xd8, 0xff], about: "Screen 1 of 2 & more".to_owned() };
    assert_eq!(format!("{:?}", session.content("some/id?x", &picture).await.unwrap_err()), "refused 404 not_asked");
}

#[tokio::test(flavor = "multi_thread")]
async fn google_signs_in_through_the_browser() {
    let server = TestServer::start(false);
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
async fn the_page_signs_in_step_by_step() {
    let server = TestServer::start(false);
    let api = Api::new(&server.url);
    let office = Session::open(api.clone(), Arc::new(Memory::default()));
    let steps = Arc::new(SignIn::new(api.clone(), office.clone(), pc("OFFICE-PC")));
    let google = |steps: Arc<SignIn>| tokio::spawn(async move { steps.google(|_| true).await });

    // Google's button works only after the server has said that it is there.
    assert_eq!(steps.google(|_| true).await.unwrap_err().code, "no_google");
    assert_eq!(steps.ways().await, Ok(Ways { google: true, email: true }));
    assert_eq!(steps.google(|_| false).await.unwrap_err().code, "no_browser");

    // The user opens the page, looks at it again, and changes their mind.
    let waiting = google(steps.clone());
    while steps.page().is_none() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(steps.page().unwrap().starts_with("https://accounts.google.com/"));
    steps.cancel();
    assert_eq!(waiting.await.unwrap().unwrap_err().message, "Signing in was cancelled.");
    assert_eq!(steps.page(), None);

    // This time they go through with it.
    let waiting = google(steps.clone());
    while steps.page().is_none() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let page = url::Url::parse(&steps.page().unwrap()).unwrap();
    let parameter = |name: &str| page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
    let user = json!({ "sub": "g-7", "email": "mira@gmail.com", "nonce": parameter("nonce") });
    let answer = server.control("/google", user).await;
    let mut back = url::Url::parse(&parameter("redirect_uri")).unwrap();
    back.query_pairs_mut()
        .append_pair("state", &parameter("state"))
        .append_pair("code", answer["code"].as_str().unwrap());
    reqwest::get(back).await.unwrap();
    assert_eq!(waiting.await.unwrap(), Ok(Step::Done));
    assert_eq!(office.account().await.unwrap().email, "mira@gmail.com");

    // On another PC, by email. What the user types is checked before it goes anywhere.
    let home = Session::open(api.clone(), Arc::new(Memory::default()));
    let steps = SignIn::new(api, home.clone(), pc("HOME-PC"));
    assert_eq!(steps.code("123456").await.unwrap_err().code, "no_code");
    assert_eq!(steps.send_code("mira").await.unwrap_err().code, "address");
    assert_eq!(steps.send_code(" mira@gmail.com ").await, Ok(60));
    for wrong in ["", "12345", "1234567", "12345a", "१२३४५६"] {
        assert_eq!(steps.code(wrong).await.unwrap_err().code, "code", "{wrong}");
    }
    let taken = steps.code(&server.code_for("mira@gmail.com").await).await.unwrap();
    assert_eq!(taken, Step::DeviceTaken { other_device: "OFFICE-PC".into(), moves_left: 3 });
    assert!(home.account().await.is_none());
    assert_eq!(steps.move_here().await, Ok(Step::Done));
    assert_eq!(steps.move_here().await.unwrap_err().code, "no_ticket", "a yes counts once");
    assert!(home.account().await.is_some());
    assert!(office.access().await.is_ok_and(|_| true), "the token of the other PC is good for a few minutes");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_lists_of_the_user_are_kept_by_the_server_and_every_change_is_told() {
    let server = TestServer::start(true);
    let api = Api::new(&server.url);
    let session = Session::open(api.clone(), Arc::new(Memory::default()));
    session.begin(signed_in(sign_in(&server, &api, "asha@example.com", pc("OFFICE-PC")).await)).await.unwrap();
    let (link, tell, mut events) = Link::new(session.clone(), "0.5.0");
    tokio::spawn(link.run());
    online(&mut events).await;
    /// Waits until the server has told that this list has changed.
    async fn told(events: &mut mpsc::UnboundedReceiver<LinkEvent>, what: What) {
        loop {
            if let LinkEvent::Message(message) = next(events).await
                && let ServerToApp::PersonalChanged(changed) = *message
                && changed.what == what
            {
                return;
            }
        }
    }
    let why = |error: ApiError| error.message().to_owned();

    // Reminders and timers.
    let nothing = || NewReminder { text: None, when: None, repeat: None, seconds: None };
    let next_month = json!({ "text": "SELECT to_char(now() + interval '30 days', 'YYYY-MM-DD') || 'T16:00' AS day" });
    let day = server.control("/sql", next_month).await[0]["day"].as_str().unwrap().to_owned();
    let bank = NewReminder {
        text: Some("Call the bank".into()),
        when: Some(day.clone()),
        repeat: Some(Repeat::Weekly),
        ..nothing()
    };
    let bank = session.add_reminder(&bank).await.unwrap();
    assert_eq!(
        (bank.text.as_str(), bank.when.as_str(), bank.repeat),
        ("Call the bank", day.as_str(), Some(Repeat::Weekly))
    );
    told(&mut events, What::Reminders).await;
    session.add_reminder(&NewReminder { seconds: Some(600), ..nothing() }).await.unwrap();
    let change = ChangeReminder {
        text: Some("Call the other bank".into()),
        when: None,
        repeat: Some(ChangeReminderRepeat::Never),
        snooze_minutes: None,
    };
    let changed = session.change_reminder(&bank.id, &change).await.unwrap();
    assert_eq!((changed.text.as_str(), changed.repeat), ("Call the other bank", None));
    let page = session.reminders().await.unwrap();
    assert_eq!((page.coming.len(), page.coming[0].seconds, page.past.len()), (2, Some(600), 0));
    session.delete(&Mine::Reminder(bank.id.clone())).await.unwrap();
    assert_eq!(session.reminders().await.unwrap().coming.len(), 1);
    let past = NewReminder { text: Some("Too late".into()), when: Some("2020-01-01T09:00".into()), ..nothing() };
    assert!(!why(session.add_reminder(&past).await.unwrap_err()).is_empty());

    // What is remembered.
    let fact = session.add_memory("The car is due for service in March.").await.unwrap();
    told(&mut events, What::Memories).await;
    let fact = session.change_memory(&fact.id, "The car is due for service in April.").await.unwrap();
    assert_eq!(session.memories().await.unwrap(), [fact]);
    let secret = why(session.add_memory("My PIN is 4821").await.unwrap_err());
    assert!(secret.contains("never") && !secret.contains("Ask the user"), "{secret}");
    session.delete(&Mine::Memories).await.unwrap();
    assert!(session.memories().await.unwrap().is_empty());

    // Routines. One that waits for a yes can't run by itself.
    let step = |action: &str, parameters: serde_json::Value| RoutineStep {
        action: action.into(),
        parameters: serde_json::from_value(parameters).unwrap(),
    };
    let day = WriteRoutine {
        name: "Start my work day".into(),
        phrases: vec!["good morning".into()],
        steps: vec![step("system.volume", json!({ "level": 30 }))],
        schedule: Some("weekdays 09:00".into()),
    };
    let made = session.add_routine(&day).await.unwrap();
    told(&mut events, What::Routines).await;
    assert!(made.next_run.is_some() && made.steps.len() == 1);
    let off = WriteRoutine { steps: vec![step("system.power", json!({ "mode": "shutdown" }))], ..day.clone() };
    assert!(!why(session.change_routine(&made.id, &off).await.unwrap_err()).is_empty());
    let by_hand = WriteRoutine { schedule: None, ..day.clone() };
    assert_eq!(session.change_routine(&made.id, &by_hand).await.unwrap().next_run, None);
    // This app does nothing with the request, so the server says at some time that it did not work, or that it goes on.
    assert!(!session.run_routine("00000000-0000-4000-8000-000000000000").await.is_ok_and(|ran| ran.ok));
    session.delete(&Mine::Routine(made.id)).await.unwrap();
    assert!(session.routines().await.unwrap().is_empty());

    // Settings that an older server would not know.
    let settings: ChangeSettings =
        serde_json::from_value(json!({ "reply_length": "short", "greeting_news": true })).unwrap();
    let me = session.change_settings(&settings).await.unwrap();
    assert_eq!((me.settings.reply_length, me.settings.greeting_news), (Some(ReplyLength::Short), Some(true)));

    session.delete(&Mine::Activity).await.unwrap();
    session.delete(&Mine::Conversations).await.unwrap();
    assert!(session.activity(None).await.unwrap().items.is_empty());
    // Whatever an id holds, it is one part of the address.
    for id in ["../me", "x?y=1", "", "a/b"] {
        assert!(session.delete(&Mine::Reminder(id.to_owned())).await.is_err(), "{id}");
    }
    drop(tell);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_server_the_app_is_offline_and_keeps_its_sign_in() {
    let server = TestServer::start(false);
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

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_forgets_everything_at_once_also_when_the_network_does_not_answer() {
    let server = TestServer::start(false);
    let api = Api::new(&server.url);
    let vault = Memory::default();
    let account = signed_in(sign_in(&server, &api, "hotel@example.com", pc("LAPTOP")).await);
    Session::open(api, Arc::new(vault.clone())).begin(account.clone()).await.unwrap();
    // It takes connections and says nothing, as many networks do that want a click in the browser first.
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", silent.local_addr().unwrap());
    let session = Session::open(Api::new(&address), Arc::new(vault.clone()));
    assert!(session.account().await.is_some());
    let of_task = session.clone();
    let ending = tokio::spawn(async move { of_task.end().await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!ending.is_finished());
    assert!(vault.load().is_none() && session.account().await.is_none());
    // Somebody else can sign in, without waiting for that.
    timeout(Duration::from_secs(1), session.begin(account)).await.unwrap().unwrap();
    assert!(vault.load().is_some());
    ending.abort();
}
