//! Which web addresses may be opened, and the addresses of the searches (actions 23 and 24).

use beckon_protocol::protocol::{ActionResult, ResultCode};
use percent_encoding::utf8_percent_encode;
use url::{Host, Url};

use super::{
    mail::{LINK_LIMIT, TEXT},
    results::not,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    NotAnAddress,
    /// Anything but `http` and `https`: other schemes start other programs.
    OtherKind,
    /// `https://bank.example@evil.example` leads to `evil.example`.
    NameInFront,
    /// Signs that nobody sees, or that browsers read in another way than people do.
    HiddenSigns,
    /// Letters that can look like others. The assistant offers a search instead.
    LookAlike,
    /// Numbers and names without a dot: this PC, the router and other devices in the house.
    NotPublic,
    TooLong,
}

impl Refusal {
    pub fn result(self) -> ActionResult {
        let why = match self {
            Self::NotAnAddress => "This is no web address.",
            Self::OtherKind => "Only web pages that begin with https or http can be opened.",
            Self::NameInFront => "This address hides where it really leads, so it was not opened.",
            Self::HiddenSigns => "This address holds signs that nobody can see, so it was not opened.",
            Self::LookAlike => {
                "This address has letters that look like others, so it was not opened. Offer a web search instead."
            }
            Self::NotPublic => {
                "This address leads to this PC or to a device in the house, and not to the web, so it was not opened."
            }
            Self::TooLong => "This address is too long to be opened.",
        };
        not(ResultCode::NotSupported, why)
    }
}

/// The name of a site as people say it: "youtube.com".
pub fn site_of(address: &Url) -> String {
    let host = address.host_str().unwrap_or_default();
    let readable = idna::domain_to_unicode(host).0;
    readable.strip_prefix("www.").unwrap_or(&readable).to_owned()
}

/// Whether this is the page of one video or song, which begins to play by itself.
pub fn is_video(address: &Url) -> bool {
    let site = site_of(address);
    (site == "youtube.com" || site == "music.youtube.com") && address.path() == "/watch"
}

/// The address in the form in which it goes to the browser: only plain letters, and no spaces or quotation marks. The name of
/// the site in the answer to the user has to come from here (`host_str`) and never from the text that came in.
pub fn check(text: &str) -> Result<Url, Refusal> {
    let text = text.trim_matches(' ');
    // The parser would drop line breaks and tabs without a word, and take "\" for "/".
    if text.chars().any(is_hidden) || text.contains('\\') {
        return Err(Refusal::HiddenSigns);
    }
    let url = Url::parse(text).map_err(|_| Refusal::NotAnAddress)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(Refusal::OtherKind);
    }
    // The parser also takes "https:example.com" and "https:///example.com".
    let rest = text[url.scheme().len()..].strip_prefix("://").filter(|rest| !rest.starts_with('/'));
    let rest = rest.ok_or(Refusal::NotAnAddress)?;
    if rest.split(['/', '?', '#']).next().is_some_and(|front| front.contains('@')) {
        return Err(Refusal::NameInFront);
    }
    let Some(Host::Domain(name)) = url.host() else { return Err(Refusal::NotPublic) };
    let name = name.trim_end_matches('.');
    if !name.contains('.') || [".local", ".localhost", ".internal"].iter().any(|end| name.ends_with(end)) {
        return Err(Refusal::NotPublic);
    }
    let (readable, result) = idna::domain_to_unicode(name);
    if result.is_err() || !readable.split('.').all(|label| label.is_ascii() || one_indian_script(label)) {
        return Err(Refusal::LookAlike);
    }
    if url.as_str().len() > LINK_LIMIT { Err(Refusal::TooLong) } else { Ok(url) }
}

/// Control signs, spaces, and everything in Unicode that is not drawn (its list `Default_Ignorable_Code_Point`), with the
/// signs that turn the direction of writing.
fn is_hidden(c: char) -> bool {
    c.is_control()
        || c.is_whitespace()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
            | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// Whether a part of a name is written in one Indian script, such as those under `.भारत`. Unicode has these scripts in blocks
/// of 128 signs, from Devanagari to Malayalam. All others are refused, above all Latin mixed with Greek or Cyrillic.
fn one_indian_script(label: &str) -> bool {
    let block = |c: char| (0x0900..=0x0d7f).contains(&u32::from(c)).then_some(u32::from(c) >> 7);
    let mut blocks = label.chars().filter(|c| !c.is_ascii_digit() && *c != '-').map(block);
    let first = blocks.next().flatten();
    first.is_some() && blocks.all(|block| block == first)
}

#[derive(Debug, Clone, Copy)]
pub enum Place {
    Web,
    Images,
    Maps,
    YouTube,
    YouTubeMusic,
    /// Only if Windows knows a program for it.
    SpotifyApp,
    SpotifyWeb,
}

/// The page with the results.
pub fn search(place: Place, query: &str) -> String {
    let query =
        query.split(|c: char| c.is_control() || c.is_whitespace()).filter(|w| !w.is_empty()).collect::<Vec<_>>();
    let text = utf8_percent_encode(&query.join(" "), TEXT).to_string();
    match place {
        Place::Web => format!("https://www.google.com/search?q={text}"),
        Place::Images => format!("https://www.google.com/search?udm=2&q={text}"),
        Place::Maps => format!("https://www.google.com/maps/search/?api=1&query={text}"),
        Place::YouTube => format!("https://www.youtube.com/results?search_query={text}"),
        Place::YouTubeMusic => format!("https://music.youtube.com/search?q={text}"),
        Place::SpotifyApp => format!("spotify:search:{text}"),
        Place::SpotifyWeb => format!("https://open.spotify.com/search/{text}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_ordinary_addresses() {
        for (text, opened) in [
            ("https://www.wikipedia.org", "https://www.wikipedia.org/"),
            (" http://Example.COM/a b?q=\"x\" ", "http://example.com/a%20b?q=%22x%22"),
            (
                "https://example.com/hindi/हिंदी?u=me@example.com",
                "https://example.com/hindi/%E0%A4%B9%E0%A4%BF%E0%A4%82%E0%A4%A6%E0%A5%80?u=me@example.com",
            ),
            ("https://डाटामेल.भारत/", "https://xn--c2bd4bq1db8d.xn--h2brj9c/"),
        ] {
            // A space inside is refused, so the second one is tried without it.
            let text = text.replace("a b", "a%20b");
            assert_eq!(check(&text).map(|url| url.to_string()).as_deref(), Ok(opened), "{text}");
        }
    }

    #[test]
    fn refuses_the_others() {
        use Refusal::{HiddenSigns, LookAlike, NameInFront, NotAnAddress, NotPublic, OtherKind, TooLong};
        let long = format!("https://example.com/{}", "a".repeat(2_000));
        for (text, why) in [
            ("example.com", NotAnAddress),
            ("https:example.com", NotAnAddress),
            ("https:///example.com", NotAnAddress),
            ("file:///C:/Windows/System32/calc.exe", OtherKind),
            ("javascript:alert(1)", OtherKind),
            ("ms-settings:privacy", OtherKind),
            ("search-ms:query=x", OtherKind),
            ("\\\\server\\share", HiddenSigns),
            ("https:\\\\example.com", HiddenSigns),
            ("https://example.com/a b", HiddenSigns),
            ("https://example.com/\r\nx", HiddenSigns),
            ("https://exam\u{200b}ple.com", HiddenSigns),
            ("https://example.com/\u{202e}gpj.exe", HiddenSigns),
            ("https://bank.example@evil.example/", NameInFront),
            ("https://me:secret@example.com/", NameInFront),
            ("https://@example.com/", NameInFront),
            ("https://аpple.com/", LookAlike),        // the first letter is Cyrillic
            ("https://xn--pple-43d.com/", LookAlike), // the same, written out
            ("https://bücher.example/", LookAlike),
            ("https://हिंदीa.com/", LookAlike),
            ("http://127.0.0.1:8080/", NotPublic),
            ("http://0x7f.1/", NotPublic),
            ("http://2130706433/", NotPublic),
            ("http://[::1]/", NotPublic),
            ("http://localhost/", NotPublic),
            ("http://router/", NotPublic),
            ("http://nas.local/", NotPublic),
            (&long, TooLong),
        ] {
            assert_eq!(check(text).map(|url| url.to_string()), Err(why), "{text}");
        }
    }

    #[test]
    fn makes_the_addresses_of_searches() {
        assert_eq!(
            search(Place::Web, " C++ & \"Rust\"\n100% "),
            "https://www.google.com/search?q=C%2B%2B%20%26%20%22Rust%22%20100%25"
        );
        assert_eq!(search(Place::SpotifyApp, "tum hi ho/arijit"), "spotify:search:tum%20hi%20ho%2Farijit");
        let known = |address: &str| check(address).map(|url| (site_of(&url), is_video(&url))).unwrap();
        assert_eq!(known("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), ("youtube.com".to_owned(), true));
        assert_eq!(known("https://music.youtube.com/watch?v=dQw4w9WgXcQ"), ("music.youtube.com".to_owned(), true));
        assert_eq!(known("https://www.youtube.com/"), ("youtube.com".to_owned(), false));
        assert_eq!(known("https://डाटामेल.भारत/"), ("डाटामेल.भारत".to_owned(), false));
    }
}
