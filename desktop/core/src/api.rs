//! The HTTP interface of the server (spec 12.6).

use std::{fmt, time::Duration};

use beckon_protocol::{
    protocol::{
        AppConfig, ChangeSettings, EmailStart, EmailStarted, EmailVerify, ErrorAnswer, GoogleSignIn, Me, MoveDevice,
        Refresh, SignInResult, Tokens,
    },
    short_name,
};
use reqwest::{Client, Method, RequestBuilder, redirect::Policy};
use serde::{Serialize, de::DeserializeOwned};

/// What the app calls itself towards the server.
pub(crate) const USER_AGENT: &str = concat!(short_name!(), "/", env!("CARGO_PKG_VERSION"));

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

    pub async fn sign_out(&self, access_token: &str) -> ApiResult<()> {
        self.send(self.request(Method::POST, "/v1/auth/signout").bearer_auth(access_token)).await
    }
}
