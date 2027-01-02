//! The other actions: lock, sleep and power, pictures, web pages, notes, documents and emails, the clipboard and typing.

use std::{cmp::Reverse, time::Duration};

use beckon_protocol::{
    actions::{
        ActionTier, ClipboardParameters, ClipboardParametersOp, CreateDocumentParameters,
        CreateDocumentParametersFormat, CreateEmailDraftParameters, CreateNoteParameters, CreateSpreadsheetParameters,
        ScreenExplainParametersArea, SystemPowerParametersMode, SystemScreenshotParametersArea as Area,
        TypeTextParameters, WebOpenParameters, WebSearchPlayParameters, WebSearchPlayParametersWhere as Where,
    },
    identity::SHORT_NAME,
    protocol::{ActionResult, ResultCode, Source},
};

use super::{
    approval::Kind as Allowed,
    documents,
    hands::{
        Act, BEFORE_POWER, BEFORE_SLEEP, Content, Countdown, Hands, LOCKING, Outside, RESTARTING, Report, Request,
        SHUTTING_DOWN, SLEEPING,
    },
    index::{Entry, Wanted},
    kinds,
    mail::{self, Attachment, Draft, MailProgram, Setting, Way, Without},
    names::{Meant, Query, pick},
    paths,
    pc::Pc,
    results::{Or, With, done, ends_of, lines, listed, not, pieces, short, whole},
    scope::{Known, label},
    web,
    when::{Local, to_unix},
};
use crate::{link::written, secret::random_text};

/// Where the settings keep how emails are opened.
pub const MAIL: &str = "mail";
/// What one action types at most, and what the clipboard takes (10.3).
const LONGEST_TYPED: usize = 5_000;
const LONGEST_COPIED: usize = 20_000;
/// A text up to this size goes with the result, and a longer one by itself.
const SMALL: usize = 8_000;
/// Outlook.com takes 25 MB, and on its way an attachment grows by a third.
const LARGEST_ATTACHMENTS: usize = 18 * 1024 * 1024;
/// So long it can take until a page begins to play.
const BEGINS_TO_PLAY: Duration = Duration::from_secs(4);
/// Our own folders in Documents: the one for what is made, and the one for reports.
const OWN: &[&str] = &[SHORT_NAME];
const REPORTS: &[&str] = &[SHORT_NAME, "Reports"];
/// More than these, nobody looks through.
const MOST_REPORTS: usize = 200;

/// Where something goes that is made.
enum SaveIn {
    /// One of ours. It is made if it is not there.
    Own(&'static [&'static str]),
    /// The one that the user has named, which has to be there.
    Named(String),
}

fn asked_by_nobody(source: Source) -> bool {
    matches!(source, Source::Routine | Source::Task)
}

impl<P: Pc, O: Outside> Hands<P, O> {
    // -- Lock, sleep, power ---------------------------------------------------------------------

    pub(super) fn lock(&self, request: &Request<'_>) -> Act<P, O> {
        let act = Act::everyday("Lock the PC?", |hands: &mut Self| hands.pc.lock());
        if request.source != Source::Routine {
            return act;
        }
        // At its time, a routine can come in the middle of a sentence.
        let result = done("The PC locks in 5 seconds, unless the user stops it.")
            .with("countdown_seconds", BEFORE_SLEEP.as_secs());
        Act { countdown: Some(Countdown { text: LOCKING, lasts: BEFORE_SLEEP, result }), ..act }
    }

    pub(super) fn sleep(&self) -> Or<Act<P, O>> {
        self.pc.can_sleep()?;
        let result = done("The PC goes to sleep in 5 seconds, unless the user stops it.")
            .with("countdown_seconds", BEFORE_SLEEP.as_secs());
        Ok(Act {
            countdown: Some(Countdown { text: SLEEPING, lasts: BEFORE_SLEEP, result }),
            ..Act::everyday("Let the PC sleep?", |hands: &mut Self| hands.pc.sleep())
        })
    }

    pub(super) fn power(&self, mode: SystemPowerParametersMode) -> Or<Act<P, O>> {
        if let Some(one) = self.aside.first() {
            let why =
                format!("{} is not finished yet, so the PC stays on. When it is, the PC can be shut down.", one.what);
            return Err(not(ResultCode::Failed, why));
        }
        let restart = mode == SystemPowerParametersMode::Restart;
        let (question, text, does) = if restart {
            ("Restart the PC?", RESTARTING, "restarts")
        } else {
            ("Shut down the PC?", SHUTTING_DOWN, "shuts down")
        };
        let result = done(format!("The PC {does} in 10 seconds, unless the user stops it."))
            .with("countdown_seconds", BEFORE_POWER.as_secs());
        Ok(Act {
            tier: ActionTier::Risky,
            kind: Some(Allowed::Power),
            note: Some("Apps with unsaved work ask before they close."),
            countdown: Some(Countdown { text, lasts: BEFORE_POWER, result }),
            ..Act::everyday(question, move |hands: &mut Self| hands.pc.shut_down(restart))
        })
    }

    // -- Pictures of the screen -----------------------------------------------------------------

    pub(super) fn screenshot(&mut self, area: Area) -> Or<ActionResult> {
        let folder = self.own_folder(Known::Pictures, &[SHORT_NAME, "Screenshots"])?;
        let now = self.pc.now();
        let name = format!("Screenshot {}.png", Local::at(now, self.pc.offset(now)).for_a_name());
        let path = self.pc.screenshot(area, &folder, &name)?;
        self.saved(&path, "Saved a screenshot")
    }

    pub(super) fn look(&self, area: ScreenExplainParametersArea, request: &Request<'_>) -> Act<P, O> {
        let (id, conversation, source) = (request.id.to_owned(), request.conversation.to_owned(), request.source);
        Act::everyday("Look at the screen?", move |hands: &mut Self| {
            // Never on a schedule, and never on anybody else's wish (10.3, action 27).
            if asked_by_nobody(source) {
                return not(ResultCode::Denied, "The screen is only looked at when the user asks for it themselves.");
            }
            let mut look = match hands.pc.look(area == ScreenExplainParametersArea::ActiveWindow) {
                Ok(look) => look,
                Err(result) => return result,
            };
            hands.mark_outside(&conversation);
            let picture = look.jpeg();
            // It returns when nobody needs the picture any more, and only then the glow goes.
            let arrived = !picture.is_empty() && hands.app.upload(&id, Content::Jpeg, picture, &look.about());
            drop(look);
            if arrived {
                done("Looked at the screen.")
            } else {
                not(ResultCode::Failed, "The picture of the screen could not be sent, so nobody has seen it.")
            }
        })
    }

    // -- The web --------------------------------------------------------------------------------

    pub(super) fn open_page(wish: &WebOpenParameters) -> Or<Act<P, O>> {
        let Some(address) = wish.url.as_deref() else {
            return Err(not(ResultCode::Failed, "It is not clear which website is meant."));
        };
        Self::open_address(address)
    }

    pub(super) fn open_address(address: &str) -> Or<Act<P, O>> {
        let address = web::check(address).map_err(web::Refusal::result)?;
        let site = web::site_of(&address);
        // All of it can be seen, because the end of an address can carry something away.
        let is_long = address.as_str().len() > 200;
        let question = if is_long {
            format!("Open this long address on {site}? {}", ends_of(address.as_str(), 100, 40))
        } else {
            format!("Open {address}?")
        };
        let details = if is_long { pieces(address.as_str(), 300) } else { Vec::new() };
        let act = Act::everyday(question, move |hands: &mut Self| match hands.pc.open_address(address.as_str()) {
            Ok(()) if web::is_video(&address) => {
                let plays = hands.pc.plays_soon(BEGINS_TO_PLAY);
                let said = if plays {
                    "It plays."
                } else {
                    "It is open, but nothing plays yet: the browser may wait for a click on Play."
                };
                let result = done(format!("Opened {site}. {said}")).with("playing", plays);
                if plays { result } else { result.telling() }
            }
            Ok(()) => done(format!("Opened {site}.")),
            Err(result) => result,
        });
        Ok(Act { details, ..act })
    }

    pub(super) fn search(&self, wish: &WebSearchPlayParameters) -> Act<P, O> {
        let spotify = wish.r#where == Where::Spotify && self.pc.program_for("spotify").is_some();
        let (place, name) = match wish.r#where {
            Where::Web => (web::Place::Web, "Google"),
            Where::Images => (web::Place::Images, "Google Images"),
            Where::Maps => (web::Place::Maps, "Google Maps"),
            Where::Youtube => (web::Place::YouTube, "YouTube"),
            Where::YoutubeMusic => (web::Place::YouTubeMusic, "YouTube Music"),
            Where::Spotify if spotify => (web::Place::SpotifyApp, "Spotify"),
            Where::Spotify => (web::Place::SpotifyWeb, "Spotify in the browser"),
        };
        let (query, address) = (short(&wish.query), web::search(place, &wish.query));
        let (to_play, details) = (wish.play || matches!(wish.r#where, Where::Spotify), whole(&wish.query));
        let act = Act::everyday(format!("Search {name} for {query}?"), move |hands: &mut Self| {
            if address.len() > mail::LINK_LIMIT {
                return not(ResultCode::NotSupported, "This is too long for a search.");
            }
            match hands.pc.open_address(&address) {
                Ok(()) if to_play => done(format!(
                    "The results for {query} are open on {name}. Nothing plays yet: the user has to choose one."
                ))
                .with("playing", false),
                Ok(()) => done(format!("The results for {query} are open on {name}.")),
                Err(result) => result,
            }
        });
        Act { details, ..act }
    }

    // -- Notes, documents, emails ---------------------------------------------------------------

    /// A folder of our own, such as `Documents\Beckon\Notes`. It is made if it is not there.
    fn own_folder(&self, base: Known, parts: &[&str]) -> Or<String> {
        let start = self
            .pc
            .known(base)
            .ok_or_else(|| not(ResultCode::NotFound, format!("Windows does not say where {} is.", base.name())))?;
        let folders = self.folders();
        parts.iter().try_fold(start, |parent, part| {
            self.pc
                .new_folder(&folders, &parent, part)
                .map(|(item, _)| item.path)
                .map_err(|refused| refused.result(part))
        })
    }

    /// The reports that are still in their folder, the newest first. Nothing is made for this: without a report, there is no such folder.
    pub(super) fn reports(&mut self) -> Vec<Report> {
        let folders = self.folders();
        let Some(start) = self.pc.known(Known::Documents) else { return Vec::new() };
        let folder = REPORTS.iter().fold(start, |parent, part| paths::join(&parent, part));
        let mut files: Vec<Entry> = self.pc.inside(&folders, &folder).unwrap_or_default();
        files
            .retain(|file| !file.folder && [".docx", ".pdf"].iter().any(|end| file.name.to_lowercase().ends_with(end)));
        files.sort_by_key(|file| Reverse(file.changed));
        files.truncate(MOST_REPORTS);
        let place = label(&folder, &self.places());
        files
            .into_iter()
            .map(|file| Report {
                reference: self.refs.of(&paths::join(&folder, &file.name)),
                name: file.name,
                folder: place.clone(),
                at: written(Duration::from_secs(to_unix(file.changed).try_into().unwrap_or_default())),
                bytes: file.size,
            })
            .collect()
    }

    /// How many files lie directly in Downloads.
    pub(super) fn downloads(&self) -> Option<usize> {
        let folder = self.pc.known(Known::Downloads)?;
        let all = self.pc.inside(&self.folders(), &folder).ok()?;
        Some(all.iter().filter(|one| !one.folder).count())
    }

    /// Something new is on the disk. `what` begins the sentence: "Saved a screenshot".
    fn saved(&mut self, path: &str, what: &str) -> Or<ActionResult> {
        let item = self.item(path)?;
        self.know(&item);
        let (folder, name) = paths::split(&item.path).unwrap_or_default();
        let place = label(folder, &self.places());
        Ok(done(format!("{what} in {place}."))
            .with("ref", self.refs.of(&item.path))
            .with("name", name)
            .with("folder", place))
    }

    /// The same for what the user or a task has made. They can still open it from the card of the task when the app was closed meanwhile.
    fn made(&mut self, path: &str, what: &str) -> Or<ActionResult> {
        let result = self.saved(path, what)?;
        self.refs.keep(result.data["ref"].as_str().unwrap_or_default(), self.pc.now());
        Ok(result)
    }

    pub(super) fn note(&mut self, wish: CreateNoteParameters) -> Or<Act<P, O>> {
        if wish.text.trim().is_empty() {
            return Err(not(ResultCode::Failed, "There is nothing to write down yet. Ask what the note is to say."));
        }
        Ok(Act::everyday("Save a note?", move |hands: &mut Self| {
            hands.write_note(&wish).unwrap_or_else(|result| result)
        }))
    }

    fn write_note(&mut self, wish: &CreateNoteParameters) -> Or<ActionResult> {
        let folder = self.own_folder(Known::Documents, &[SHORT_NAME, "Notes"])?;
        let text = wish.text.trim().replace("\r\n", "\n");
        if let Some(title) = wish.append_to.as_deref().map(str::trim).filter(|title| !title.is_empty()) {
            let path = self.note_called(&folder, title)?;
            self.pc.append(&self.folders(), &path, &format!("\n{text}\n"))?;
            let name = paths::split(&path).map_or(title, |(_, name)| name.trim_end_matches(".md"));
            return Ok(done(format!("Added it to the note {}.", short(name))).with("ref", self.refs.of(&path)));
        }
        let title = wish.title.as_deref().map(str::trim).filter(|title| !title.is_empty());
        let title = title.map_or_else(|| text.split_whitespace().take(6).collect::<Vec<_>>().join(" "), str::to_owned);
        let content = format!("# {}\n\n{text}\n", title.replace(['\n', '\r'], " "));
        let path = self.pc.save(
            &self.folders(),
            &folder,
            &format!("{}.md", clean_name(&title, "Note")),
            content.as_bytes(),
        )?;
        self.made(&path, &format!("Saved the note {}", short(&title)))
    }

    /// The note with this title.
    fn note_called(&self, folder: &str, title: &str) -> Or<String> {
        let wanted = Wanted { folders: vec![folder.to_owned()], endings: vec!["md".to_owned()], ..Wanted::default() };
        let notes = self.index.find(&wanted, self.pc.now()).unwrap_or_default();
        let titles: Vec<(String, String)> =
            notes.into_iter().map(|hit| (hit.entry.name.trim_end_matches(".md").to_owned(), hit.path)).collect();
        match pick(&Query::of(title), &titles, |(name, _)| vec![name]) {
            Meant::One((_, path)) => Ok(path.clone()),
            Meant::Nothing => Err(not(
                ResultCode::NotFound,
                format!("There is no note called {}. A new one can be made.", short(title)),
            )),
            Meant::Unsure(several) => {
                let options: Vec<serde_json::Value> = several.iter().map(|(name, _)| name.clone().into()).collect();
                Err(not(ResultCode::NeedsChoice, format!("{} could mean {} notes.", short(title), options.len()))
                    .with("options", options))
            }
        }
    }

    pub(super) fn spreadsheet(&mut self, wish: CreateSpreadsheetParameters) -> Or<Act<P, O>> {
        let folder = self.folder_to_save(wish.save_to.as_deref())?;
        Ok(Act::everyday("Make an Excel file?", move |hands: &mut Self| {
            let made = documents::spreadsheet(&wish);
            hands.make(made, folder, &wish.title, "xlsx", "Excel file", wish.open_after).unwrap_or_else(|result| result)
        }))
    }

    pub(super) fn document(&mut self, wish: CreateDocumentParameters) -> Or<Act<P, O>> {
        let folder = self.folder_to_save(wish.save_to.as_deref())?;
        let (ending, what) =
            if wish.format == CreateDocumentParametersFormat::Pdf { ("pdf", "PDF") } else { ("docx", "Word document") };
        Ok(Act::everyday(format!("Make a {what}?"), move |hands: &mut Self| {
            let made = documents::document(&wish);
            hands.make(made, folder, &wish.title, ending, what, wish.open_after).unwrap_or_else(|result| result)
        }))
    }

    fn folder_to_save(&self, said: Option<&str>) -> Or<SaveIn> {
        let Some(said) = said.map(str::trim).filter(|said| !said.is_empty()) else { return Ok(SaveIn::Own(OWN)) };
        let plain = said.replace('/', r"\").to_lowercase();
        let plain = plain.trim_end_matches('\\');
        let is_it = |own: &&[&str]| plain == format!(r"documents\{}", own.join(r"\")).to_lowercase();
        if let Some(own) = [OWN, REPORTS].into_iter().find(is_it) {
            return Ok(SaveIn::Own(own));
        }
        let folder = self.folder_meant(said)?;
        self.folder_there(&folder)?;
        Ok(SaveIn::Named(folder))
    }

    fn make(
        &mut self,
        made: Result<Vec<u8>, String>,
        folder: SaveIn,
        title: &str,
        ending: &str,
        what: &str,
        open: Option<bool>,
    ) -> Or<ActionResult> {
        let content = made.map_err(|why| not(ResultCode::Failed, why))?;
        let folder = match folder {
            SaveIn::Named(folder) => folder,
            SaveIn::Own(parts) => self.own_folder(Known::Documents, parts)?,
        };
        let path =
            self.pc.save(&self.folders(), &folder, &format!("{}.{ending}", clean_name(title, "Document")), &content)?;
        let result = self.made(&path, &format!("Made the {what} {}", short(title)))?;
        if !open.unwrap_or(false) {
            return Ok(result);
        }
        // It is made, whatever becomes of opening it.
        Ok(match self.pc.open(&self.folders(), &path, false) {
            Ok(()) => ActionResult { summary: format!("{} It is open now.", result.summary), ..result },
            Err(why) => ActionResult {
                summary: format!("{} It could not be opened: {}", result.summary, why.summary),
                ..result.telling()
            },
        })
    }

    pub(super) fn email(&mut self, wish: &CreateEmailDraftParameters) -> Or<Act<P, O>> {
        let (to, mut unknown) = mail::split(wish.to.as_deref().unwrap_or_default());
        let (cc, others) = mail::split(wish.cc.as_deref().unwrap_or_default());
        unknown.extend(others);
        let mut files = Vec::new();
        for reference in wish.attachments.as_deref().unwrap_or_default() {
            let path = self.known(reference).ok_or_else(|| {
                not(ResultCode::NotFound, "One of the files to attach is not known. Look for it first.")
            })?;
            let item = self.item(&path)?;
            if item.folder {
                return Err(not(ResultCode::NotSupported, "A folder cannot be attached to an email. Its files can."));
            }
            files.push(item);
        }
        let size: u64 = files.iter().map(|item| item.size).sum();
        if size > LARGEST_ATTACHMENTS as u64 {
            return Err(not(
                ResultCode::NotSupported,
                "These files are too large for an email. Together they may have 18 MB.",
            ));
        }
        let draft = Draft { to, cc, subject: wish.subject.clone(), body: wish.body.clone() };
        Ok(Act::everyday("Open an email that is ready?", move |hands: &mut Self| {
            let names: Vec<String> = files.iter().map(|item| item.path.clone()).collect();
            hands.open_draft(&draft, &names, &unknown).unwrap_or_else(|result| result)
        }))
    }

    fn open_draft(&mut self, draft: &Draft, files: &[String], unknown: &[String]) -> Or<ActionResult> {
        let program = self.pc.program_for("mailto");
        let kind = MailProgram::of(program.as_ref(), self.pc.program_for("https").as_ref());
        let chosen = Setting::from_key(&self.settings.get(MAIL).unwrap_or_default());
        let (way, instead) = match mail::way(chosen, kind, kind.habits(), draft, files.len()) {
            // Most people here have Gmail. The settings can say otherwise.
            Way::NoProgram => (mail::way(Setting::Gmail, kind, kind.habits(), draft, files.len()), true),
            way => (way, false),
        };
        let (place, without) = match way {
            Way::Link(link) => {
                self.pc.open_address(&link)?;
                (program.map(|program| program.name).unwrap_or_default(), Without::default())
            }
            Way::File => {
                let folders = self.folders();
                let mut attachments = Vec::new();
                for path in files {
                    let name = paths::split(path).map_or(path.as_str(), |(_, name)| name).to_owned();
                    let bytes = self.pc.read(&folders, path, LARGEST_ATTACHMENTS as u64)?;
                    attachments.push(Attachment { kind: mail::kind_of(&kinds::ending(&name)).to_owned(), name, bytes });
                }
                let unique: String = random_text(18).chars().filter(char::is_ascii_alphanumeric).collect();
                self.pc.open_draft(&draft.file(&attachments, &unique, &self.date_for_mail()))?;
                (program.map(|program| program.name).unwrap_or_default(), Without::default())
            }
            Way::Page { address, without } => {
                self.pc.open_address(&address)?;
                if without.text {
                    self.pc.copy(&draft.body)?;
                }
                let web = if chosen == Setting::DefaultProgram || chosen == Setting::Gmail {
                    "Gmail in the browser"
                } else {
                    "Outlook in the browser"
                };
                (web.to_owned(), without)
            }
            Way::NoProgram => {
                return Err(not(
                    ResultCode::NotFound,
                    "There is no program for email on this PC. The user can choose Gmail or Outlook on the web in the settings.",
                ));
            }
        };
        let place = if place.is_empty() { "the program for email".to_owned() } else { place };
        let mut said =
            format!("The email is open in {place}. It was not sent: the user has to check it and press Send.");
        if !unknown.is_empty() {
            let names: Vec<String> = unknown.iter().map(|name| short(name)).collect();
            said += &format!(" No address is known for {}, so the user has to put it in.", listed(&names));
        }
        if without.text {
            said += " The text was too long for the address of the page. It is copied, and the user can paste it.";
        }
        if without.attachments {
            said += " The files have to be attached by hand, because a web page does not take them.";
        }
        if instead {
            said += " There is no program for email on this PC, so Gmail was used. The settings can change that.";
        }
        let is_all = unknown.is_empty() && !without.text && !without.attachments && !instead;
        Ok(if is_all { done(said) } else { done(said).telling() })
    }

    /// Such as `Mon, 28 Dec 2026 12:00:00 +0530`.
    fn date_for_mail(&self) -> String {
        let now = self.pc.now();
        let offset = self.pc.offset(now);
        Local::at(now, offset).for_mail(offset)
    }

    // -- The clipboard and typing ---------------------------------------------------------------

    pub(super) fn clipboard(&mut self, wish: ClipboardParameters, request: &Request<'_>) -> Or<Act<P, O>> {
        let (id, conversation, source) = (request.id.to_owned(), request.conversation.to_owned(), request.source);
        if wish.op == ClipboardParametersOp::Read {
            return Ok(Act::everyday("Read what is copied?", move |hands: &mut Self| {
                if asked_by_nobody(source) {
                    return not(
                        ResultCode::Denied,
                        "What is copied is only read when the user asks for it themselves.",
                    );
                }
                let (text, more) = match hands.pc.copied() {
                    Ok(copied) => copied,
                    Err(result) => return result,
                };
                hands.mark_outside(&conversation);
                let read = if more {
                    done("Read the first 20,000 letters of what is copied. There is more of it.").telling()
                } else {
                    done("Read what is copied.")
                };
                if text.len() <= SMALL {
                    return read.with("text", text);
                }
                if hands.app.upload(&id, Content::Text, text.into_bytes(), "") {
                    read
                } else {
                    not(ResultCode::Offline, "The text could not be sent, so it was not read.")
                }
            }));
        }
        let text = wish
            .text
            .filter(|text| !text.is_empty())
            .ok_or_else(|| not(ResultCode::Failed, "There is nothing to copy."))?;
        if text.chars().count() > LONGEST_COPIED {
            return Err(not(
                ResultCode::NotSupported,
                "This is too long to be copied. At most 20,000 letters are possible.",
            ));
        }
        Ok(Act::everyday("Copy a text?", move |hands: &mut Self| match hands.pc.copy(&text) {
            Ok(()) => done("It is copied, and can be pasted anywhere."),
            Err(result) => result,
        }))
    }

    pub(super) fn type_text(wish: TypeTextParameters) -> Or<Act<P, O>> {
        let letters = wish.text.chars().count();
        if letters == 0 && !wish.press_enter.unwrap_or(false) {
            return Err(not(ResultCode::Failed, "There is nothing to type."));
        }
        if letters > LONGEST_TYPED {
            return Err(not(
                ResultCode::NotSupported,
                "This is too long to be typed at once. At most 5,000 letters are possible.",
            ));
        }
        // This is only asked when the user has not asked for it themselves. Then they have to see what it is.
        let enter = wish.press_enter.unwrap_or(false);
        let text = lines(&wish.text);
        let question = format!(
            "Type this into the window in front{}? {}",
            if enter { ", and press Enter" } else { "" },
            ends_of(&text, 160, 40)
        );
        let details = if text.chars().count() > 200 { pieces(&text, 300) } else { Vec::new() };
        let act =
            Act::everyday(question, move |hands: &mut Self| hands.pc.type_text(&wish.text, enter, &hands.lane.stop));
        Ok(Act { details, ..act })
    }
}

/// A title as the name of a file: without the letters that Windows does not take, and not too long.
fn clean_name(title: &str, instead: &str) -> String {
    const MOST: usize = 80;
    let plain: String = title
        .chars()
        .map(|letter| if letter.is_control() || r#"<>:"/\|?*"#.contains(letter) { ' ' } else { letter })
        .collect();
    let mut name = String::new();
    for word in plain.split_whitespace() {
        if name.chars().count() + word.chars().count() >= MOST {
            break;
        }
        if !name.is_empty() {
            name.push(' ');
        }
        name.push_str(word);
    }
    let name = name.trim_matches(['.', ' ']);
    // CON and NUL are no names, and an empty title says nothing.
    if paths::check_new_name(name).is_ok() { name.to_owned() } else { instead.to_owned() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_becomes_a_name_that_windows_takes() {
        for (title, name) in [
            ("Budget: 2026/27", "Budget 2026 27"),
            ("  What's \"new\"? ", "What's new"),
            ("बिजली का बिल", "बिजली का बिल"),
            ("nul", "Note"),
            ("...", "Note"),
            ("", "Note"),
            ("Report v1.2.", "Report v1.2"),
        ] {
            assert_eq!(clean_name(title, "Note"), name, "{title}");
        }
        assert!(clean_name(&"word ".repeat(100), "Note").chars().count() <= 80);
    }
}
