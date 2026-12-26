//! Signing in with Google through the system browser (spec 12.2). The browser comes back to an address that only this PC can
//! reach, and brings a code. The server exchanges the code, because only the server has the secret that belongs to it.

use std::{collections::HashMap, io, time::Duration};

use beckon_protocol::{identity::SHORT_NAME, short_name};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};
use url::Url;

use crate::secret::{Pkce, random_text};

const SIGN_IN_PAGE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const ISSUER: &str = "https://accounts.google.com";
/// Longer than any answer of Google.
const LONGEST_REQUEST: usize = 16 * 1024;

/// What the server needs to finish the sign-in.
pub struct Code {
    pub code: String,
    pub code_verifier: String,
    pub redirect_uri: String,
    pub nonce: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum BrowserError {
    /// The user has said no on Google's page.
    Cancelled,
    /// Google could not sign the user in, or somebody else has called.
    Refused,
}

/// Waits for the browser. The port stays open from the beginning, so that no other program can take it in between.
pub struct BrowserSignIn {
    listener: TcpListener,
    pkce: Pkce,
    state: String,
    nonce: String,
    redirect_uri: String,
    page: Url,
}

impl BrowserSignIn {
    pub async fn start(client_id: &str) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let redirect_uri = format!("http://127.0.0.1:{}/callback", listener.local_addr()?.port());
        let (pkce, state, nonce) = (Pkce::new(), random_text(24), random_text(24));
        let page = Url::parse_with_params(
            SIGN_IN_PAGE,
            [
                ("client_id", client_id),
                ("redirect_uri", &redirect_uri),
                ("response_type", "code"),
                ("scope", "openid email profile"),
                ("code_challenge", &pkce.challenge),
                ("code_challenge_method", "S256"),
                ("state", &state),
                ("nonce", &nonce),
                ("prompt", "select_account"),
            ],
        )
        .expect("the address of Google's page is right");
        Ok(Self { listener, pkce, state, nonce, redirect_uri, page })
    }

    /// The page to open in the browser.
    pub fn page(&self) -> &str {
        self.page.as_str()
    }

    /// Waits until the browser comes back. The caller decides for how long.
    pub async fn finish(self) -> Result<Code, BrowserError> {
        let Self { listener, pkce, state, nonce, redirect_uri, .. } = self;
        // Browsers open connections in advance and send nothing on them, so each one is looked at on its own.
        let (found, mut answers) = mpsc::channel(4);
        loop {
            tokio::select! {
                connection = listener.accept() => {
                    if let Ok((stream, _)) = connection {
                        let (found, state) = (found.clone(), state.clone());
                        tokio::spawn(async move {
                            if let Some(answer) = serve(stream, &state).await {
                                let _ = found.send(answer).await;
                            }
                        });
                    }
                }
                Some(answer) = answers.recv() => {
                    return answer.map(|code| Code { code, code_verifier: pkce.verifier, redirect_uri, nonce });
                }
            }
        }
    }
}

/// Answers one request. Returns something only if it was the browser that came back from Google.
async fn serve(mut stream: TcpStream, state: &str) -> Option<Result<String, BrowserError>> {
    let head = timeout(Duration::from_secs(10), read_head(&mut stream)).await.ok()??;
    let target = head.lines().next()?.strip_prefix("GET ")?.split(' ').next()?;
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    if url.path() != "/callback" {
        reply(&mut stream, "404 Not Found", "There is nothing here.", "").await;
        return None;
    }
    let mut query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    // Without the right state, the request does not belong to this sign-in. The real one can still come.
    if query.get("state").map(String::as_str) != Some(state) || query.get("iss").is_some_and(|iss| iss != ISSUER) {
        reply(
            &mut stream,
            "400 Bad Request",
            "This sign-in does not belong here.",
            concat!("Go back to ", short_name!(), " and try again."),
        )
        .await;
        return None;
    }
    let answer = match (query.remove("code"), query.get("error").map(String::as_str)) {
        (Some(code), None) if !code.is_empty() => Ok(code),
        (_, Some("access_denied")) => Err(BrowserError::Cancelled),
        _ => Err(BrowserError::Refused),
    };
    match &answer {
        Ok(_) => {
            reply(
                &mut stream,
                "200 OK",
                "Thank you.",
                concat!("You can close this tab and go back to ", short_name!(), "."),
            )
            .await
        }
        Err(_) => {
            reply(
                &mut stream,
                "200 OK",
                "You were not signed in.",
                concat!("You can close this tab and try again in ", short_name!(), "."),
            )
            .await
        }
    }
    Some(answer)
}

async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut part = [0; 2048];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let read = stream.read(&mut part).await.ok()?;
        if read == 0 || head.len() + read > LONGEST_REQUEST {
            return None;
        }
        head.extend_from_slice(&part[..read]);
    }
    String::from_utf8(head).ok()
}

async fn reply(stream: &mut TcpStream, status: &str, title: &str, text: &str) {
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>{SHORT_NAME}</title><style>body{{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;\
         background:#0C1F1A;color:#F4F1E8;font:19px/28px Outfit,'Segoe UI',sans-serif}}h1{{margin:0 0 8px;font-size:32px;line-height:40px;font-weight:500}}p{{margin:0;color:#B9C6BC}}</style>\
         <h1>{title}</h1><p>{text}</p></html>"
    );
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        page.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(page.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn get(sign_in_uri: &str, path_and_query: &str) -> String {
        let address = sign_in_uri.trim_start_matches("http://").trim_end_matches("/callback");
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream.write_all(format!("GET {path_and_query} HTTP/1.1\r\nHost: {address}\r\n\r\n").as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    fn parameter(sign_in: &BrowserSignIn, name: &str) -> String {
        sign_in.page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned()
    }

    #[tokio::test]
    async fn the_page_asks_google_for_no_more_than_needed() {
        let sign_in = BrowserSignIn::start("client-1").await.unwrap();
        assert!(sign_in.page().starts_with("https://accounts.google.com/o/oauth2/v2/auth?client_id=client-1&"));
        assert_eq!(parameter(&sign_in, "scope"), "openid email profile");
        assert_eq!(parameter(&sign_in, "code_challenge"), sign_in.pkce.challenge);
        assert!(!sign_in.page().contains(&sign_in.pkce.verifier), "the verifier never goes through the browser");
        assert_eq!(parameter(&sign_in, "redirect_uri"), sign_in.redirect_uri);
    }

    #[tokio::test]
    async fn the_browser_brings_the_code_even_if_others_call_before() {
        let sign_in = BrowserSignIn::start("client-1").await.unwrap();
        let (uri, state, nonce, verifier) =
            (sign_in.redirect_uri.clone(), sign_in.state.clone(), sign_in.nonce.clone(), sign_in.pkce.verifier.clone());
        let waiting = tokio::spawn(sign_in.finish());

        // A connection that is opened in advance and never used.
        let idle = TcpStream::connect(uri.trim_start_matches("http://").trim_end_matches("/callback")).await.unwrap();
        assert!(get(&uri, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
        assert!(get(&uri, "/callback?code=stolen&state=wrong").await.starts_with("HTTP/1.1 400"));
        assert!(get(&uri, "/callback?code=stolen").await.starts_with("HTTP/1.1 400"));
        assert!(
            get(&uri, &format!("/callback?code=stolen&state={state}&iss=https%3A%2F%2Fevil.example"))
                .await
                .starts_with("HTTP/1.1 400")
        );

        let page = get(
            &uri,
            &format!("/callback?state={state}&code=4%2F0AbC&iss=https%3A%2F%2Faccounts.google.com&scope=email"),
        )
        .await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains(concat!("go back to ", short_name!())));
        assert!(!page.contains("0AbC"), "the page does not repeat what it was given");
        let code = waiting.await.unwrap().ok().unwrap();
        assert_eq!(
            (code.code.as_str(), code.redirect_uri, code.nonce, code.code_verifier),
            ("4/0AbC", uri, nonce, verifier)
        );
        drop(idle);
    }

    #[tokio::test]
    async fn a_no_on_googles_page_is_a_no() {
        for (error, expected) in [("access_denied", BrowserError::Cancelled), ("server_error", BrowserError::Refused)] {
            let sign_in = BrowserSignIn::start("client-1").await.unwrap();
            let (uri, state) = (sign_in.redirect_uri.clone(), sign_in.state.clone());
            let waiting = tokio::spawn(sign_in.finish());
            assert!(get(&uri, &format!("/callback?error={error}&state={state}")).await.contains("not signed in"));
            assert_eq!(waiting.await.unwrap().err(), Some(expected));
        }
    }
}
