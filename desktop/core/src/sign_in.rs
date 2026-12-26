//! Signing in, step by step (spec 12.2, 12.3, 13.5). The page of the main window only asks for the next step. It never sees a
//! token, a ticket or a code from Google.

use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

use beckon_protocol::protocol::{DeviceInfo, EmailVerify, GoogleSignIn, SignInResult};
use serde::Serialize;
use tokio::{sync::oneshot, time::timeout};

use crate::{
    api::{Api, ApiError},
    browser::{BrowserError, BrowserSignIn},
    session::Session,
};

/// How long the app waits for the user in the browser.
const IN_THE_BROWSER: Duration = Duration::from_secs(5 * 60);

/// Which buttons the page can offer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Ways {
    pub google: bool,
    pub email: bool,
}

/// Where a step has led.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum Step {
    Done,
    /// The account has another PC. The user has to say whether Beckon moves to this one.
    DeviceTaken {
        other_device: String,
        moves_left: i64,
    },
}

/// Why a step did not work: a text for the user and a code for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub message: String,
    pub code: String,
}

impl Failure {
    fn new(code: &str, message: &str) -> Self {
        Self { message: message.to_owned(), code: code.to_owned() }
    }
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self { message: error.message().to_owned(), code: format!("{error:?}") }
    }
}

/// What has to be remembered between two steps.
#[derive(Default)]
struct Pending {
    google_client_id: Option<String>,
    /// Google's page, and what ends the wait for it.
    browser: Option<(String, oneshot::Sender<()>)>,
    code_id: Option<String>,
    /// Where the last code went, and until when the server sends no other one there.
    sent: Option<(String, Instant)>,
    ticket: Option<String>,
}

pub struct SignIn {
    api: Api,
    session: Session,
    device: DeviceInfo,
    pending: Mutex<Pending>,
}

impl SignIn {
    pub fn new(api: Api, session: Session, device: DeviceInfo) -> Self {
        Self { api, session, device, pending: Mutex::default() }
    }

    fn pending(&self) -> MutexGuard<'_, Pending> {
        self.pending.lock().expect("no other thread has failed while signing in")
    }

    pub async fn ways(&self) -> Result<Ways, Failure> {
        let config = self.api.config().await?;
        let ways = Ways { google: config.google_client_id.is_some(), email: config.email_sign_in };
        self.pending().google_client_id = config.google_client_id;
        Ok(ways)
    }

    /// Opens Google's page in the browser with `show`, and waits until the user is done there.
    pub async fn google(&self, show: impl Fn(&str) -> bool) -> Result<Step, Failure> {
        let client_id = self.pending().google_client_id.clone();
        let client_id = client_id.ok_or_else(|| {
            Failure::new("no_google", "Signing in with Google is not set up yet. Use your email address instead.")
        })?;
        let browser = BrowserSignIn::start(&client_id).await.map_err(|_| {
            Failure::new("no_port", "This PC could not wait for your browser. Try again, or use your email address.")
        })?;
        let page = browser.page().to_owned();
        let (cancel, cancelled) = oneshot::channel();
        self.pending().browser = Some((page.clone(), cancel));
        if !show(&page) {
            self.pending().browser = None;
            return Err(Failure::new(
                "no_browser",
                "Your browser could not be opened. Use your email address instead.",
            ));
        }
        let code = tokio::select! {
            _ = cancelled => return Err(Failure::new("cancelled", "Signing in was cancelled.")),
            code = timeout(IN_THE_BROWSER, browser.finish()) => code,
        };
        self.pending().browser = None;
        let code = match code {
            Ok(Ok(code)) => code,
            Ok(Err(BrowserError::Cancelled)) => {
                return Err(Failure::new("cancelled", "Signing in was cancelled."));
            }
            Ok(Err(BrowserError::Refused)) => {
                return Err(Failure::new("google_refused", "Google did not sign you in. Try again."));
            }
            Err(_) => return Err(Failure::new("too_long", "This took too long. Try again.")),
        };
        let body = GoogleSignIn {
            code: code.code,
            code_verifier: code.code_verifier,
            redirect_uri: code.redirect_uri,
            nonce: code.nonce,
            device: self.device.clone(),
            adult_confirmed: true,
        };
        self.follow(self.api.google(&body).await?).await
    }

    /// Google's page once more, for a user who has closed it.
    pub fn page(&self) -> Option<String> {
        self.pending().browser.as_ref().map(|(page, _)| page.clone())
    }

    /// Stops waiting for the browser.
    pub fn cancel(&self) {
        if let Some((_, cancel)) = self.pending().browser.take() {
            let _ = cancel.send(());
        }
    }

    /// Sends a code by email. Returns after how many seconds another one can be sent.
    pub async fn send_code(&self, email: &str) -> Result<i64, Failure> {
        let email = email.trim();
        if email.len() > 254 || !email.contains('@') {
            return Err(Failure::new("address", "This is not an email address. Check it and try again."));
        }
        // The code from a moment ago still works, so the page can go straight to its field.
        if let Some((to, until)) = &self.pending().sent
            && to.eq_ignore_ascii_case(email)
            && let Some(left) = until.checked_duration_since(Instant::now())
        {
            return Ok(i64::try_from(left.as_secs()).unwrap_or(0) + 1);
        }
        let started = self.api.email_start(email).await?;
        let wait = Duration::from_secs(started.resend_after_seconds.max(0).unsigned_abs());
        let mut pending = self.pending();
        pending.code_id = Some(started.code_id);
        pending.sent = Some((email.to_owned(), Instant::now() + wait));
        Ok(started.resend_after_seconds)
    }

    pub async fn code(&self, code: &str) -> Result<Step, Failure> {
        if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Failure::new("code", "The code has six digits. Check the email and try again."));
        }
        let code_id = self.pending().code_id.clone();
        let code_id = code_id.ok_or_else(|| Failure::new("no_code", "Ask for a new code first."))?;
        let body = EmailVerify { code_id, code: code.to_owned(), device: self.device.clone(), adult_confirmed: true };
        self.follow(self.api.email_verify(&body).await?).await
    }

    /// The user has said yes to moving Beckon to this PC.
    pub async fn move_here(&self) -> Result<Step, Failure> {
        let ticket = self.pending().ticket.take();
        let ticket = ticket.ok_or_else(|| Failure::new("no_ticket", "This took too long. Please sign in again."))?;
        let result = self.api.move_here(&ticket).await;
        if result == Err(ApiError::Offline) {
            // It may work in a moment.
            self.pending().ticket = Some(ticket);
        }
        self.follow(result?).await
    }

    async fn follow(&self, result: SignInResult) -> Result<Step, Failure> {
        match result {
            SignInResult::SignedIn(signed_in) => {
                self.session.begin(signed_in).await.map_err(|_| {
                    Failure::new("vault", "Windows could not keep your sign-in in its safe place. Try again.")
                })?;
                *self.pending() = Pending::default();
                Ok(Step::Done)
            }
            SignInResult::DeviceTaken(taken) => {
                self.pending().ticket = Some(taken.ticket);
                Ok(Step::DeviceTaken { other_device: taken.other_device, moves_left: taken.moves_left })
            }
            SignInResult::Unknown => Err(ApiError::Broken.into()),
        }
    }
}
