//! Which server the app talks to. Its address and all names of the product stand in `shared/app-identity.json` (spec 5.4).

use beckon_protocol::identity::STAGING_API_HOST;

/// The server that this version talks to. Test versions use the test server until the product is live (Phase 6).
///
/// For tests, another server can be named, but only one on this PC. So nobody can send the app, and with it the user's
/// sign-in, to a stranger's server.
pub fn server(wanted: Option<&str>) -> String {
    match wanted.and_then(|w| url::Url::parse(w).ok()) {
        Some(url) if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") => {
            url.origin().ascii_serialization()
        }
        _ => format!("https://{STAGING_API_HOST}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_server_on_this_pc_can_take_the_place_of_the_real_one() {
        let real = server(None);
        assert!(real.starts_with("https://") && !real.ends_with('/'), "{real}");
        assert_eq!(server(Some("http://127.0.0.1:8123/anything")), "http://127.0.0.1:8123");
        for wrong in [
            "",
            "nonsense",
            "https://evil.example",
            "http://localhost:80",
            "http://127.0.0.1.evil.example",
            "http://user@evil.example:80/127.0.0.1",
            "https://127.0.0.1:8123",
        ] {
            assert_eq!(server(Some(wrong)), real, "{wrong}");
        }
    }
}
