//! A ready-written email (action 22): as a link for the mail program, as an address of a web mail, or as a file. It is never sent from
//! here.

use base64::{Engine, engine::general_purpose::STANDARD};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};

use super::pc::Program;

/// Longer addresses never go through the shell of Windows. Its own limit is 2083 (`INTERNET_MAX_URL_LENGTH`), and Windows 8.1
/// cut off the rest without a word. A letter of Devanagari takes nine characters of it.
pub const LINK_LIMIT: usize = 2_000;

/// Letters, digits and `-._~` stay, all else becomes `%XX` in UTF-8 (RFC 3986 and RFC 6068).
pub const TEXT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');
const PERSON: &AsciiSet = &TEXT.remove(b'@');

/// The people in it are real addresses: `split` takes the names out before.
#[derive(Debug, Clone, Default)]
pub struct Draft {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Clone)]
pub struct Attachment {
    pub name: String,
    /// Such as `application/pdf`. `application/octet-stream` if it is not known.
    pub kind: String,
    pub bytes: Vec<u8>,
}

/// The program that takes mail links on this PC (`Pc::program_for` finds out).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MailProgram {
    None,
    /// The browser itself. If no web mail is set up in it, a mail link does nothing at all, and nobody hears about it.
    Browser,
    Outlook,
    NewOutlook,
    Thunderbird,
    Other,
}

/// What the user has chosen in the settings (13.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Setting {
    DefaultProgram,
    Gmail,
    /// `work`: the account of a company or school, and not a private one.
    OutlookOnTheWeb {
        work: bool,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Way {
    /// Give this link to Windows.
    Link(String),
    /// Write the draft as a file and give it to the same program.
    File,
    /// Open this page. `without` says what the user has to put in, because an address cannot carry it.
    Page { address: String, without: Without },
    /// There is no program for mail on this PC.
    NoProgram,
}

impl Setting {
    pub const ALL: [Self; 4] = [
        Self::DefaultProgram,
        Self::Gmail,
        Self::OutlookOnTheWeb { work: false },
        Self::OutlookOnTheWeb { work: true },
    ];

    /// How it is saved.
    pub fn key(self) -> &'static str {
        match self {
            Self::DefaultProgram => "program",
            Self::Gmail => "gmail",
            Self::OutlookOnTheWeb { work: false } => "outlook",
            Self::OutlookOnTheWeb { work: true } => "outlook_work",
        }
    }

    pub fn from_key(key: &str) -> Self {
        Self::ALL.into_iter().find(|setting| setting.key() == key).unwrap_or(Self::DefaultProgram)
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Without {
    /// The text is too long. It goes to the clipboard, and the user pastes it.
    pub text: bool,
    pub attachments: bool,
}

/// What a mail program does with a link. Belongs into the configuration, because their versions differ.
#[derive(Debug, Clone, Copy)]
pub struct Habits {
    /// What stands between two people. Microsoft documents a semicolon for `mailto`, and the standard a comma.
    pub between: char,
    /// It keeps line breaks. Of the new Outlook, somebody says that it does not (February 2026).
    pub lines: bool,
    /// It reads all letters. The classic Outlook has a switch for that, and nobody says how it stands at first.
    pub letters: bool,
}

impl MailProgram {
    /// `browser` is what opens web pages.
    pub fn of(program: Option<&Program>, browser: Option<&Program>) -> Self {
        let Some(program) = program else { return Self::None };
        let file = program.path.rsplit('\\').next().unwrap_or_default().to_ascii_lowercase();
        if file == "olk.exe" || program.id.contains("OutlookForWindows") {
            Self::NewOutlook
        } else if file == "outlook.exe" {
            Self::Outlook
        } else if file == "thunderbird.exe" {
            Self::Thunderbird
        } else if browser.is_some_and(|browser| {
            (!program.path.is_empty() && browser.path.eq_ignore_ascii_case(&program.path))
                || (!program.id.is_empty() && browser.id == program.id)
        }) {
            Self::Browser
        } else {
            Self::Other
        }
    }

    pub fn habits(self) -> Habits {
        Habits {
            between: if self == Self::Outlook { ';' } else { ',' },
            lines: self != Self::NewOutlook,
            letters: self != Self::Outlook,
        }
    }
}

/// The kind of a file for an attachment, by its ending.
pub fn kind_of(ending: &str) -> &'static str {
    match ending {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "txt" | "md" | "log" => "text/plain",
        "csv" => "text/csv",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// How to open a draft.
pub fn way(setting: Setting, program: MailProgram, habits: Habits, draft: &Draft, attachments: usize) -> Way {
    let page = |forms: &[&dyn Fn(&Draft) -> String]| {
        let short = Draft { body: String::new(), ..draft.clone() };
        let whole = forms.iter().map(|form| form(draft)).find(|address| address.len() <= LINK_LIMIT);
        let without = Without { text: whole.is_none(), attachments: attachments > 0 };
        Way::Page { address: whole.unwrap_or_else(|| forms[0](&short)), without }
    };
    match (setting, program) {
        (Setting::Gmail, _) => page(&[&Draft::gmail, &Draft::gmail_shorter]),
        (Setting::OutlookOnTheWeb { work }, _) => page(&[&|draft| draft.outlook_on_the_web(work)]),
        (Setting::DefaultProgram, MailProgram::None | MailProgram::Browser) => Way::NoProgram,
        (Setting::DefaultProgram, _) => {
            let link = draft.mail_link(habits.between);
            let lines = habits.lines || !draft.body.trim().contains(['\n', '\r']);
            let letters = habits.letters || (draft.subject.is_ascii() && draft.body.is_ascii());
            let fits = attachments == 0 && link.len() <= LINK_LIMIT;
            if fits && lines && letters { Way::Link(link) } else { Way::File }
        }
    }
}

/// Addresses, and names that somebody has to look up. A name in a link or a file would become a wrong address.
pub fn split(people: &[String]) -> (Vec<String>, Vec<String>) {
    people
        .iter()
        .map(|person| person.trim().to_owned())
        .filter(|p| !p.is_empty())
        .partition(|person| is_address(person))
}

/// The rule of the HTML standard for the field "email", with a dot in the name of the domain.
pub fn is_address(text: &str) -> bool {
    let Some((user, domain)) = text.rsplit_once('@') else { return false };
    let label = |label: &str| {
        let ends = |c: Option<u8>| c.is_some_and(|c| c.is_ascii_alphanumeric());
        label.len() <= 63
            && ends(label.bytes().next())
            && ends(label.bytes().last())
            && label.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    };
    text.len() <= 254
        && !user.is_empty()
        && user.bytes().all(|c| c.is_ascii_alphanumeric() || b".!#$%&'*+/=?^_`{|}~-".contains(&c))
        && domain.contains('.')
        && domain.split('.').all(label)
}

impl Draft {
    pub fn mail_link(&self, between: char) -> String {
        let people = |list: &[String]| {
            let list: Vec<_> = list.iter().map(|person| utf8_percent_encode(person, PERSON).to_string()).collect();
            list.join(&between.to_string())
        };
        format!("mailto:{}", people(&self.to))
            + &fields(
                '?',
                &[
                    ("cc", people(&self.cc)),
                    ("subject", encoded(&one_line(&self.subject))),
                    ("body", encoded(&lines(&self.body))),
                ],
            )
    }

    /// The address that Gmail itself gives to browsers for mail links. It stands in Firefox, and in Chrome's documentation.
    pub fn gmail(&self) -> String {
        format!("https://mail.google.com/mail/?extsrc=mailto&url={}", encoded(&self.mail_link(',')))
    }

    /// The same page without the second encoding, so more fits in. Everybody uses it, and nobody documents it.
    pub fn gmail_shorter(&self) -> String {
        String::from("https://mail.google.com/mail/?view=cm&fs=1")
            + &fields(
                '&',
                &[
                    ("to", encoded(&self.to.join(","))),
                    ("cc", encoded(&self.cc.join(","))),
                    ("su", encoded(&one_line(&self.subject))),
                    ("body", encoded(&lines(&self.body))),
                ],
            )
    }

    /// Microsoft's documentation for Edge shows this page with `?to=` and a whole mail link behind it. The single fields are
    /// what users report to work.
    pub fn outlook_on_the_web(&self, work: bool) -> String {
        let place = if work { "outlook.office.com/mail" } else { "outlook.live.com/mail/0" };
        format!("https://{place}/deeplink/compose")
            + &fields(
                '?',
                &[
                    ("to", encoded(&self.to.join(";"))),
                    ("cc", encoded(&self.cc.join(";"))),
                    ("subject", encoded(&one_line(&self.subject))),
                    ("body", encoded(&lines(&self.body))),
                ],
            )
    }

    /// The draft as a file that mail programs open for writing. It holds nothing but ASCII, because the new Outlook is said to
    /// have lost text and attachments of files with UTF-8 in them. `unique` is random and made of letters and digits, and
    /// `date` such as `Mon, 28 Dec 2026 12:00:00 +0530`.
    pub fn file(&self, attachments: &[Attachment], unique: &str, date: &str) -> Vec<u8> {
        let mut file = String::from("X-Unsent: 1\r\nFrom: \r\n");
        for (name, people) in [("To", &self.to), ("Cc", &self.cc)] {
            if !people.is_empty() {
                file += &format!("{name}: {}\r\n", people.join(",\r\n "));
            }
        }
        file += &format!("Subject: {}\r\nDate: {date}\r\n", header(&one_line(&self.subject)));
        // Without this number, some versions of the new Outlook could not save the draft.
        file += &format!("Message-ID: <{unique}@draft.invalid>\r\nMIME-Version: 1.0\r\n");
        let text = format!(
            "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}",
            wrapped(lines(&self.body).as_bytes())
        );
        if attachments.is_empty() {
            return (file + &text).into_bytes();
        }
        // "_" is no sign of base64, so this line stands nowhere else.
        file += &format!("Content-Type: multipart/mixed; boundary=\"=_{unique}\"\r\n\r\n--=_{unique}\r\n{text}");
        for Attachment { name, kind, bytes } in attachments {
            let name = one_line(name);
            file += &format!(
                "--=_{unique}\r\nContent-Type: {kind};\r\n\t{}\r\nContent-Disposition: attachment;\r\n\t{}\r\n\
                 Content-Transfer-Encoding: base64\r\n\r\n{}",
                parameter("name", &name),
                parameter("filename", &name),
                wrapped(bytes)
            );
        }
        (file + &format!("--=_{unique}--\r\n")).into_bytes()
    }
}

fn encoded(text: &str) -> String {
    utf8_percent_encode(text, TEXT).to_string()
}

fn fields(mut sign: char, fields: &[(&str, String)]) -> String {
    let mut text = String::new();
    for (name, value) in fields.iter().filter(|(_, value)| !value.is_empty()) {
        text += &format!("{sign}{name}={value}");
        sign = '&';
    }
    text
}

fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_control()).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

/// With the line breaks that both standards ask for, and without other control signs.
fn lines(text: &str) -> String {
    let text = text.trim_end().replace("\r\n", "\n").replace('\r', "\n");
    text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect::<String>().replace('\n', "\r\n")
}

fn wrapped(bytes: &[u8]) -> String {
    // 57 bytes are 76 characters, which is the longest line that MIME allows.
    bytes.chunks(57).map(|line| STANDARD.encode(line) + "\r\n").collect()
}

/// Cuts a text into pieces of at most `most` units, and never through a letter.
fn pieces(text: &str, most: usize, size: impl Fn(char) -> usize) -> Vec<String> {
    let (mut all, mut used) = (vec![String::new()], 0);
    for c in text.chars() {
        if used + size(c) > most {
            all.push(String::new());
            used = 0;
        }
        used += size(c);
        all.last_mut().expect("there is always one").push(c);
    }
    all
}

/// A text for a header, encoded after RFC 2047 if it is not plain.
fn header(text: &str) -> String {
    if text.len() <= 60 && text.bytes().all(|c| c == b' ' || c.is_ascii_graphic()) && !text.contains("=?") {
        return text.to_owned();
    }
    // With "Subject: " in front, a line has at most 76 signs.
    let words = pieces(text, 39, char::len_utf8);
    words.iter().map(|word| format!("=?UTF-8?B?{}?=", STANDARD.encode(word))).collect::<Vec<_>>().join("\r\n ")
}

/// The name of a file after RFC 2231, in several pieces if it is long.
fn parameter(name: &str, value: &str) -> String {
    let plain = |c: u8| c == b' ' || (c.is_ascii_graphic() && !b"\"\\%".contains(&c));
    if value.len() <= 60 && value.bytes().all(plain) {
        return format!("{name}=\"{value}\"");
    }
    let pieces = pieces(value, 54, |c| encoded(c.encode_utf8(&mut [0; 4])).len());
    let many = pieces.len() > 1;
    let piece = |(at, piece): (usize, &String)| {
        let number = if many { format!("*{at}") } else { String::new() };
        let kind = if at == 0 { "UTF-8''" } else { "" };
        format!("{name}{number}*={kind}{}", encoded(piece))
    };
    pieces.iter().enumerate().map(piece).collect::<Vec<_>>().join(";\r\n\t")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(body: &str) -> Draft {
        Draft {
            to: vec!["a+b@example.com".into(), "c@example.org".into()],
            cc: vec!["d@example.net".into()],
            subject: "Rechnung & Angebot: 5% \"Rabatt\"".into(),
            body: body.into(),
        }
    }

    #[test]
    fn makes_links() {
        let link = draft("Hello,\nकल मिलते हैं?\r\n").mail_link(',');
        assert_eq!(
            link,
            "mailto:a%2Bb@example.com,c@example.org?cc=d@example.net&subject=Rechnung%20%26%20Angebot%3A%205%25%20%22Rabatt%22\
             &body=Hello%2C%0D%0A%E0%A4%95%E0%A4%B2%20%E0%A4%AE%E0%A4%BF%E0%A4%B2%E0%A4%A4%E0%A5%87%20%E0%A4%B9%E0%A5%88%E0%A4%82%3F"
        );
        assert!(
            draft("x")
                .gmail()
                .starts_with("https://mail.google.com/mail/?extsrc=mailto&url=mailto%3Aa%252Bb%40example.com%2C")
        );
        assert_eq!(Draft::default().mail_link(','), "mailto:");
    }

    #[test]
    fn a_link_holds_little_devanagari() {
        let room = |text: &str| {
            (1..)
                .take_while(|n| Draft { body: text.repeat(*n), ..draft("") }.mail_link(',').len() <= LINK_LIMIT)
                .count()
        };
        assert_eq!((room("a"), room("क")), (1881, 209));
    }

    #[test]
    fn chooses_the_way() {
        use MailProgram::{Browser, NewOutlook, None, Outlook, Thunderbird};
        let (short, two, hindi) = (draft("Hi"), draft("Hi\nthere"), draft("क"));
        let long = draft(&"क".repeat(300));
        let program =
            |program: MailProgram, draft, files| way(Setting::DefaultProgram, program, program.habits(), draft, files);
        assert!(matches!(program(Outlook, &two, 0), Way::Link(link) if link.contains("example.com;c@")));
        assert!(matches!(program(Thunderbird, &two, 0), Way::Link(link) if link.contains("example.com,c@")));
        assert!(matches!(program(NewOutlook, &hindi, 0), Way::Link(_)));
        for (name, draft, files) in
            [(Outlook, &hindi, 0), (NewOutlook, &two, 0), (Thunderbird, &long, 0), (Outlook, &short, 1)]
        {
            assert_eq!(program(name, draft, files), Way::File);
        }
        assert_eq!((program(Browser, &short, 0), program(None, &short, 0)), (Way::NoProgram, Way::NoProgram));
        let gmail = |draft, files| match way(Setting::Gmail, Browser, Browser.habits(), draft, files) {
            Way::Page { address, without } => (address, without),
            other => panic!("{other:?}"),
        };
        let (address, without) = gmail(&long, 1);
        assert!(
            without == Without { text: true, attachments: true }
                && address.contains("subject")
                && !address.contains("body")
        );
        // 150 letters fit only with one encoding.
        let (address, without) = gmail(&draft(&"क".repeat(150)), 0);
        assert!(without == Without::default() && address.contains("view=cm") && address.len() <= LINK_LIMIT);
    }

    #[test]
    fn knows_the_program_and_the_choice_of_the_user() {
        let program = |path: &str, id: &str| Program { name: String::new(), path: path.to_owned(), id: id.to_owned() };
        let edge = program(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", "MSEdge");
        for (path, id, expected) in [
            (r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE", "", MailProgram::Outlook),
            ("", "Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows", MailProgram::NewOutlook),
            (r"C:\Program Files\Mozilla Thunderbird\thunderbird.exe", "", MailProgram::Thunderbird),
            (r"c:\program files (x86)\microsoft\edge\application\MSEDGE.exe", "", MailProgram::Browser),
            (r"C:\Mail\mail.exe", "", MailProgram::Other),
        ] {
            assert_eq!(MailProgram::of(Some(&program(path, id)), Some(&edge)), expected, "{path}{id}");
        }
        assert_eq!(MailProgram::of(None, Some(&edge)), MailProgram::None);
        for setting in Setting::ALL {
            assert_eq!(Setting::from_key(setting.key()), setting);
        }
        assert_eq!(Setting::from_key("something else"), Setting::DefaultProgram);
    }

    #[test]
    fn tells_addresses_from_names() {
        let people =
            ["rahul@example.com", "Rahul", "rahul@localhost", "a@b@example.com", "x@-a.com", ""].map(String::from);
        let (addresses, names) = split(&people);
        assert_eq!(addresses, ["rahul@example.com"]);
        assert_eq!(names, ["Rahul", "rahul@localhost", "a@b@example.com", "x@-a.com"]);
    }

    /// `tools/check_eml.py` reads these files again with another program's eyes.
    #[test]
    fn writes_files() {
        let pdf = Attachment {
            name: "Rechnung.pdf".into(),
            kind: "application/pdf".into(),
            bytes: b"%PDF-1.4 test".to_vec(),
        };
        let long = Attachment {
            name: format!("{} \"मार्च\" 100%.txt", "बहुत लंबा नाम ".repeat(8)),
            kind: "text/plain".into(),
            bytes: "नमस्ते\r\n".repeat(200).into_bytes(),
        };
        let mut all = draft("Hello,\n\nकल मिलते हैं?\n.\nFrom me");
        all.subject = "बैठक का समय बदल गया है, कृपया नया समय देखें और जवाब दें: 5 Uhr".into();
        let folder = std::env::var_os("EML_FOLDER").map(std::path::PathBuf::from).unwrap_or_default();
        for (name, files) in [("plain.eml", vec![]), ("full.eml", vec![pdf, long])] {
            let file = all.file(&files, "k3J9x2Lq", "Mon, 28 Dec 2026 12:00:00 +0530");
            assert!(file.is_ascii() && file.split(|b| *b == b'\n').all(|line| line.len() <= 77), "{name}");
            if !folder.as_os_str().is_empty() {
                std::fs::write(folder.join(name), file).unwrap();
            }
        }
    }
}
