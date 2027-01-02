//! The HTTP interface of the server (spec 12.6).

use std::{fmt, time::Duration};

use beckon_protocol::{
    protocol::{
        ActivityPage, AppConfig, ChangeReminder, ChangeSettings, EmailStart, EmailStarted, EmailVerify, ErrorAnswer,
        Fact, FactsPage, GoogleSignIn, Me, MoveDevice, NewReminder, Refresh, Reminder, RemindersPage, Routine,
        RoutineRan, RoutinesPage, SignInResult, Tokens, WriteFact, WriteRoutine,
    },
    short_name,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::{Client, Method, RequestBuilder, redirect::Policy};
use serde::{Serialize, de::DeserializeOwned};

/// A model may look at a picture for a while before the server answers. A routine can take as long.
const LONGEST_LOOK: Duration = Duration::from_secs(60);

/// What the app calls itself towards the server.
pub(crate) const USER_AGENT: &str = concat!(short_name!(), "/", env!("CARGO_PKG_VERSION"));

/// A request without a body.
const NOTHING: Option<&()> = None;

/// The address of one thing of the user. An id comes from a page, so it is written as one part of the address, whatever is in it.
fn one_of(list: &str, id: &str) -> String {
    format!("/v1/{list}/{}", utf8_percent_encode(id, NON_ALPHANUMERIC))
}

/// Something that the user can delete.
pub enum Mine {
    Reminder(String),
    Memory(String),
    Routine(String),
    /// Everything that the assistant remembers about them.
    Memories,
    Activity,
    Conversations,
}

/// Why a request did not work. The text is for the user.
#[derive(Clone, PartialEq, Eq)]
pub enum ApiError {
    /// The server cannot be reached.
    Offline,
    /// The server said no, and why.
    Refused { status: u16, code: String, message: String },
    /// The answer makes no sense. Perhaps something between the PC and the server has changed it.
    Broken,
}

impl ApiError {
    pub fn message(&self) -> &str {
        match self {
            Self::Offline => {
                "The server doesn't answer. Check your internet connection, or try again in a few minutes."
            }
            Self::Refused { message, .. } => message,
            Self::Broken => "The server gave an answer that this app does not understand. Try again in a minute.",
        }
    }

    pub fn is_signed_out(&self) -> bool {
        matches!(self, Self::Refused { status: 401, .. })
    }
}

/// For the log: the code only, because a message can hold what the user has typed.
impl fmt::Debug for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Offline => f.write_str("offline"),
            Self::Refused { status, code, .. } => write!(f, "refused {status} {code}"),
            Self::Broken => f.write_str("broken"),
        }
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// A text or a picture that belongs to a request of the server.
pub struct Belongs {
    /// `text/plain` or `image/jpeg`
    pub kind: &'static str,
    pub bytes: Vec<u8>,
    /// What a model has to know about a picture. Empty for a text.
    pub about: String,
}

#[derive(Clone)]
pub struct Api {
    server: String,
    http: Client,
}

impl Api {
    pub fn new(server: &str) -> Self {
        let http = Client::builder()
            .user_agent(USER_AGENT)
            .https_only(!server.starts_with("http://127.0.0.1:"))
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(25))
            .build()
            .expect("the settings of the HTTP client are right");
        Self { server: server.trim_end_matches('/').to_owned(), http }
    }

    pub fn server(&self) -> &str {
        &self.server
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> ApiResult<T> {
        let answer = request.send().await.map_err(|_| ApiError::Offline)?;
        let status = answer.status();
        let body = answer.bytes().await.map_err(|_| ApiError::Offline)?;
        if status.is_success() {
            let body: &[u8] = if body.is_empty() { b"null" } else { &body };
            return serde_json::from_slice(body).map_err(|_| ApiError::Broken);
        }
        match serde_json::from_slice::<ErrorAnswer>(&body) {
            Ok(ErrorAnswer { error }) => {
                Err(ApiError::Refused { status: status.as_u16(), code: error.code, message: error.message })
            }
            // Something in front of the server has answered in its place, while the server is down.
            Err(_) if status.is_server_error() => Err(ApiError::Offline),
            Err(_) => Err(ApiError::Broken),
        }
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http.request(method, format!("{}{path}", self.server))
    }

    async fn post<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> ApiResult<T> {
        self.send(self.request(Method::POST, path).json(body)).await
    }

    pub async fn config(&self) -> ApiResult<AppConfig> {
        self.send(self.request(Method::GET, "/v1/app/config")).await
    }

    pub async fn google(&self, body: &GoogleSignIn) -> ApiResult<SignInResult> {
        self.post("/v1/auth/google", body).await
    }

    pub async fn email_start(&self, email: &str) -> ApiResult<EmailStarted> {
        self.post("/v1/auth/email/start", &EmailStart { email: email.to_owned() }).await
    }

    pub async fn email_verify(&self, body: &EmailVerify) -> ApiResult<SignInResult> {
        self.post("/v1/auth/email/verify", body).await
    }

    /// Moves Beckon to this PC, after the user has said yes.
    pub async fn move_here(&self, ticket: &str) -> ApiResult<SignInResult> {
        self.post("/v1/devices", &MoveDevice { ticket: ticket.to_owned() }).await
    }

    pub async fn refresh(&self, refresh_token: &str) -> ApiResult<Tokens> {
        self.post("/v1/auth/refresh", &Refresh { refresh_token: refresh_token.to_owned() }).await
    }

    pub async fn change_settings(&self, access_token: &str, change: &ChangeSettings) -> ApiResult<Me> {
        self.send(self.request(Method::PATCH, "/v1/me").bearer_auth(access_token).json(change)).await
    }

    /// What the assistant has done, the newest first. `before` is the number of a line, for the older ones.
    pub async fn activity(&self, access_token: &str, before: Option<i64>) -> ApiResult<ActivityPage> {
        let path = before.map_or_else(|| "/v1/activity".to_owned(), |before| format!("/v1/activity?before={before}"));
        self.send(self.request(Method::GET, &path).bearer_auth(access_token)).await
    }

    /// Takes a text or a picture to the server that belongs to a request (12.10). Returns when the server does not need it any more.
    pub async fn content(&self, access_token: &str, request: &str, content: &Belongs) -> ApiResult<()> {
        let written = |text: &str| utf8_percent_encode(text, NON_ALPHANUMERIC).to_string();
        let about =
            if content.about.is_empty() { String::new() } else { format!("?about={}", written(&content.about)) };
        let path = format!("/v1/actions/{}/content{about}", written(request));
        let request = self.request(Method::POST, &path).bearer_auth(access_token).timeout(LONGEST_LOOK);
        self.send(request.header("content-type", content.kind).body(content.bytes.clone())).await
    }

    // The user's own lists (13.4).

    /// Asks for something in the name of the user, or sends something for it.
    async fn mine<T: DeserializeOwned>(
        &self,
        access_token: &str,
        method: Method,
        path: &str,
        body: Option<&impl Serialize>,
    ) -> ApiResult<T> {
        let request = self.request(method, path).bearer_auth(access_token);
        self.send(if let Some(body) = body { request.json(body) } else { request }).await
    }

    pub async fn reminders(&self, access_token: &str) -> ApiResult<RemindersPage> {
        self.mine(access_token, Method::GET, "/v1/reminders", NOTHING).await
    }

    pub async fn add_reminder(&self, access_token: &str, new: &NewReminder) -> ApiResult<Reminder> {
        self.mine(access_token, Method::POST, "/v1/reminders", Some(new)).await
    }

    pub async fn change_reminder(&self, access_token: &str, id: &str, change: &ChangeReminder) -> ApiResult<Reminder> {
        self.mine(access_token, Method::PATCH, &one_of("reminders", id), Some(change)).await
    }

    pub async fn memories(&self, access_token: &str) -> ApiResult<Vec<Fact>> {
        let page: FactsPage = self.mine(access_token, Method::GET, "/v1/memories", NOTHING).await?;
        Ok(page.facts)
    }

    pub async fn add_memory(&self, access_token: &str, text: &str) -> ApiResult<Fact> {
        let fact = WriteFact { text: text.to_owned() };
        self.mine(access_token, Method::POST, "/v1/memories", Some(&fact)).await
    }

    pub async fn change_memory(&self, access_token: &str, id: &str, text: &str) -> ApiResult<Fact> {
        let fact = WriteFact { text: text.to_owned() };
        self.mine(access_token, Method::PATCH, &one_of("memories", id), Some(&fact)).await
    }

    pub async fn routines(&self, access_token: &str) -> ApiResult<Vec<Routine>> {
        let page: RoutinesPage = self.mine(access_token, Method::GET, "/v1/routines", NOTHING).await?;
        Ok(page.routines)
    }

    pub async fn add_routine(&self, access_token: &str, routine: &WriteRoutine) -> ApiResult<Routine> {
        self.mine(access_token, Method::POST, "/v1/routines", Some(routine)).await
    }

    pub async fn change_routine(&self, access_token: &str, id: &str, routine: &WriteRoutine) -> ApiResult<Routine> {
        self.mine(access_token, Method::PUT, &one_of("routines", id), Some(routine)).await
    }

    pub async fn run_routine(&self, access_token: &str, id: &str) -> ApiResult<RoutineRan> {
        let path = format!("{}/run", one_of("routines", id));
        self.send(self.request(Method::POST, &path).bearer_auth(access_token).timeout(LONGEST_LOOK)).await
    }

    /// Deletes one thing of the user, or a whole list.
    pub async fn delete(&self, access_token: &str, what: &Mine) -> ApiResult<()> {
        let path = match what {
            Mine::Reminder(id) => one_of("reminders", id),
            Mine::Memory(id) => one_of("memories", id),
            Mine::Routine(id) => one_of("routines", id),
            Mine::Memories => "/v1/memories".to_owned(),
            Mine::Activity => "/v1/activity".to_owned(),
            Mine::Conversations => "/v1/conversations".to_owned(),
        };
        self.mine(access_token, Method::DELETE, &path, NOTHING).await
    }

    pub async fn sign_out(&self, access_token: &str) -> ApiResult<()> {
        self.send(self.request(Method::POST, "/v1/auth/signout").bearer_auth(access_token)).await
    }
}
