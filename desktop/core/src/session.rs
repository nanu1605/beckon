//! Who is signed in on this PC, and the tokens that prove it.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use beckon_protocol::protocol::{
    ActivityPage, ChangeReminder, ChangeSettings, Character, Fact, Me, NewReminder, Reminder, RemindersPage, Routine,
    RoutineRan, SignedIn, User, WriteRoutine,
};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::api::{Api, ApiError, ApiResult, Belongs, Mine};

/// A safe place of the system for secrets. On Windows that is the Credential Manager (spec 13.9).
pub trait Vault: Send + Sync {
    fn load(&self) -> Option<String>;
    fn save(&self, secret: &str) -> Result<(), String>;
    fn clear(&self);
}

/// What the app keeps to stay signed in.
#[derive(Clone, Serialize, Deserialize)]
struct Kept {
    refresh_token: String,
    device_id: String,
    email: String,
    character: Character,
}

/// Who is signed in, for the windows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Account {
    pub device_id: String,
    pub email: String,
    pub character: Character,
}

impl From<&Kept> for Account {
    fn from(kept: &Kept) -> Self {
        Self { device_id: kept.device_id.clone(), email: kept.email.clone(), character: kept.character }
    }
}

struct Inside {
    kept: Option<Kept>,
    access: Option<(String, Instant)>,
}

#[derive(Clone)]
pub struct Session {
    api: Api,
    vault: Arc<dyn Vault>,
    /// The lock also makes sure that only one refresh runs at a time. Two of them would look like a theft to the server.
    inside: Arc<Mutex<Inside>>,
}

/// A new access token is fetched this long before the old one ends.
const EARLY: Duration = Duration::from_secs(60);

impl Session {
    pub fn open(api: Api, vault: Arc<dyn Vault>) -> Self {
        let kept = vault.load().and_then(|text| serde_json::from_str(&text).ok());
        Self { api, vault, inside: Arc::new(Mutex::new(Inside { kept, access: None })) }
    }

    pub fn server(&self) -> &str {
        self.api.server()
    }

    pub async fn account(&self) -> Option<Account> {
        self.inside.lock().await.kept.as_ref().map(Account::from)
    }

    /// Keeps what a sign-in has brought.
    pub async fn begin(&self, signed_in: SignedIn) -> Result<Account, String> {
        let SignedIn { tokens, device_id, user, .. } = signed_in;
        let kept =
            Kept { refresh_token: tokens.refresh_token, device_id, email: user.email, character: user.character };
        let mut inside = self.inside.lock().await;
        self.keep(&kept)?;
        inside.access = Some((tokens.access_token, ends(tokens.expires_in_seconds)));
        let account = Account::from(&kept);
        inside.kept = Some(kept);
        Ok(account)
    }

    /// Takes over what the server says about the user now.
    pub async fn update(&self, user: &User) -> Option<Account> {
        let mut inside = self.inside.lock().await;
        let kept = inside.kept.as_mut()?;
        if (&kept.email, kept.character) != (&user.email, user.character) {
            kept.email.clone_from(&user.email);
            kept.character = user.character;
            // If this fails, the old name is shown at the next start until the server answers. Nothing else happens.
            let _ = self.keep(kept);
        }
        Some(Account::from(&*kept))
    }

    /// An access token that is still good for a while. `Refused` with 401 means that this PC is signed out.
    pub async fn access(&self) -> ApiResult<String> {
        let mut inside = self.inside.lock().await;
        if let Some((token, ends)) = &inside.access
            && Instant::now() < *ends
        {
            return Ok(token.clone());
        }
        let Some(kept) = &inside.kept else { return Err(signed_out()) };
        match self.api.refresh(&kept.refresh_token).await {
            Ok(tokens) => {
                let kept = Kept { refresh_token: tokens.refresh_token, ..kept.clone() };
                // Without the new token on the disk, the next start would show the old one, and the server would take that
                // for a theft. There is nothing better to do than to go on, and to ask for a sign-in then.
                let _ = self.keep(&kept);
                inside.kept = Some(kept);
                inside.access = Some((tokens.access_token.clone(), ends(tokens.expires_in_seconds)));
                Ok(tokens.access_token)
            }
            Err(error) => {
                if error.is_signed_out() {
                    self.forget(&mut inside);
                }
                Err(error)
            }
        }
    }

    /// The server did not accept the access token, so the next one has to be new.
    pub async fn distrust(&self, access_token: &str) {
        let mut inside = self.inside.lock().await;
        if inside.access.as_ref().is_some_and(|(token, _)| token == access_token) {
            inside.access = None;
        }
    }

    /// Asks the server for something in the name of the user.
    async fn ask<T, F: Future<Output = ApiResult<T>>>(&self, ask: impl Fn(String) -> F) -> ApiResult<T> {
        let access = self.access().await?;
        match ask(access.clone()).await {
            // The server may have forgotten the token, for example after a move to another database. Once is enough.
            Err(error) if error.is_signed_out() => {
                self.distrust(&access).await;
                ask(self.access().await?).await
            }
            result => result,
        }
    }

    /// Changes what the user has set, for all devices. Returns what counts from now on.
    pub async fn change_settings(&self, change: &ChangeSettings) -> ApiResult<Me> {
        self.ask(|access| async move { self.api.change_settings(&access, change).await }).await
    }

    /// What the assistant has done (13.4).
    pub async fn activity(&self, before: Option<i64>) -> ApiResult<ActivityPage> {
        self.ask(|access| async move { self.api.activity(&access, before).await }).await
    }

    // The user's own lists (13.4).

    pub async fn reminders(&self) -> ApiResult<RemindersPage> {
        self.ask(|access| async move { self.api.reminders(&access).await }).await
    }

    pub async fn add_reminder(&self, new: &NewReminder) -> ApiResult<Reminder> {
        self.ask(|access| async move { self.api.add_reminder(&access, new).await }).await
    }

    pub async fn change_reminder(&self, id: &str, change: &ChangeReminder) -> ApiResult<Reminder> {
        self.ask(|access| async move { self.api.change_reminder(&access, id, change).await }).await
    }

    pub async fn memories(&self) -> ApiResult<Vec<Fact>> {
        self.ask(|access| async move { self.api.memories(&access).await }).await
    }

    pub async fn add_memory(&self, text: &str) -> ApiResult<Fact> {
        self.ask(|access| async move { self.api.add_memory(&access, text).await }).await
    }

    pub async fn change_memory(&self, id: &str, text: &str) -> ApiResult<Fact> {
        self.ask(|access| async move { self.api.change_memory(&access, id, text).await }).await
    }

    pub async fn routines(&self) -> ApiResult<Vec<Routine>> {
        self.ask(|access| async move { self.api.routines(&access).await }).await
    }

    pub async fn add_routine(&self, routine: &WriteRoutine) -> ApiResult<Routine> {
        self.ask(|access| async move { self.api.add_routine(&access, routine).await }).await
    }

    pub async fn change_routine(&self, id: &str, routine: &WriteRoutine) -> ApiResult<Routine> {
        self.ask(|access| async move { self.api.change_routine(&access, id, routine).await }).await
    }

    pub async fn run_routine(&self, id: &str) -> ApiResult<RoutineRan> {
        self.ask(|access| async move { self.api.run_routine(&access, id).await }).await
    }

    pub async fn delete(&self, what: &Mine) -> ApiResult<()> {
        self.ask(|access| async move { self.api.delete(&access, what).await }).await
    }

    /// Takes something to the server that belongs to one of its requests.
    pub async fn content(&self, request: &str, content: &Belongs) -> ApiResult<()> {
        self.ask(|access| async move { self.api.content(&access, request, content).await }).await
    }

    /// Signs this PC out. It is forgotten here at once, and only then the server hears of it, which can take a while: the user may
    /// switch the PC off now, and somebody else may sign in.
    pub async fn end(&self) {
        // Also before the lock, because a refresh may hold it that waits for the network.
        self.vault.clear();
        let (kept, access) = {
            let mut inside = self.inside.lock().await;
            let known = (inside.kept.take(), inside.access.take());
            self.forget(&mut inside);
            known
        };
        let access = match (access, kept) {
            (Some((token, ends)), _) if Instant::now() < ends => Some(token),
            (_, Some(kept)) => self.api.refresh(&kept.refresh_token).await.ok().map(|tokens| tokens.access_token),
            _ => None,
        };
        if let Some(access) = access {
            let _ = self.api.sign_out(&access).await;
        }
    }

    fn keep(&self, kept: &Kept) -> Result<(), String> {
        self.vault.save(&serde_json::to_string(kept).expect("what is kept can be written"))
    }

    fn forget(&self, inside: &mut Inside) {
        self.vault.clear();
        *inside = Inside { kept: None, access: None };
    }
}

fn ends(in_seconds: i64) -> Instant {
    Instant::now() + Duration::from_secs(in_seconds.max(0).unsigned_abs()).saturating_sub(EARLY)
}

fn signed_out() -> ApiError {
    ApiError::Refused { status: 401, code: "signed_out".to_owned(), message: "Please sign in again.".to_owned() }
}
