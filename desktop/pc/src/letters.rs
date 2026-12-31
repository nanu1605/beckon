//! What goes letter by letter to other programs: what is typed and into which fields, what a line break becomes in which program
//! (action 29), and what stands in a notification (action 30). Needs no Windows.

use beckon_core::act::results::{Or, With, done, not};
use beckon_protocol::protocol::{
    ActionResult,
    ResultCode::{Cancelled, Failed, NotFound, NotSupported, Timeout},
};

/// What a program does with letters and with Enter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Program {
    /// Enter runs the line.
    Terminal,
    /// A window to another computer. It passes real keys on, but no letters that come from a program.
    Remote,
    /// Enter goes to the next cell, and Alt + Enter breaks the line.
    Spreadsheet,
    /// A web page with cells. In a spreadsheet, Shift + Enter goes to the cell above, and what follows would be written over it.
    /// In a Jupyter notebook, it runs the code.
    WebCells,
    /// Enter is a new line and nothing else.
    Document,
    /// Enter sends, and Shift + Enter is a new line. Only for chats that do not say themselves whether a field has several lines.
    /// Those made like a web page do.
    Chat,
    /// Browsers, and everything that is not known. Enter can send, run or press something.
    Other,
}

/// Window classes, in small letters. The list is that of OpenWhispr (MIT), with those of NVDA for Tera Term and conhost's own.
const TERMINAL_CLASSES: [&str; 12] = [
    "alacritty",
    "cascadia_hosting_window_class",
    "consolewindowclass",
    "hyper",
    "kitty",
    "mintty",
    "org.wezfurlong.wezterm",
    "pseudoconsolewindow",
    "putty",
    "tmobaxterm",
    "virtualconsoleclass",
    "vtwin32",
];
/// Those that share their window class with browsers, or whose class changes. Tabby, Termius, Wave and Rio are from the same
/// list. The others are from memory.
const TERMINALS: [&str; 10] = [
    "alacritty.exe",
    "hyper.exe",
    "rio.exe",
    "securecrt.exe",
    "tabby.exe",
    "termius.exe",
    "warp.exe",
    "wave.exe",
    "wezterm-gui.exe",
    "windowsterminal.exe",
];
/// Programs that KeePass types into with real keys only, and Hyper-V (`vmconnect.exe`), after a report in its list of bugs.
const REMOTES: [&str; 13] = [
    "dwrcc.exe",
    "kaseyaliveconnect.exe",
    "msrdc.exe",
    "mstsc.exe",
    "virtualbox.exe",
    "virtualboxvm.exe",
    "vmconnect.exe",
    "vmplayer.exe",
    "vmrc.exe",
    "vmware-view.exe",
    "vmware-vmx.exe",
    "vmware.exe",
    "vpxclient.exe",
];
/// The main windows of programs that are for writing. Their dialogs have other classes, and there Enter presses a button.
const DOCUMENTS: [(&str, &str); 5] = [
    ("notepad++.exe", "notepad++"),
    ("notepad.exe", "notepad"),
    ("onenote.exe", "framework::cframe"),
    ("winword.exe", "opusapp"),
    ("wordpad.exe", "wordpadclass"),
];
const SPREADSHEET: (&str, &str) = ("excel.exe", "xlmain");
const CHATS: [&str; 1] = ["telegram.exe"];

/// Which kind of program a window belongs to. `class` is its window class, and `file` the name of its program. The title of a
/// browser is that of the page.
pub fn program(class: &str, file: &str, title: &str) -> Program {
    let (class, file, title) = (class.to_lowercase(), file.to_lowercase(), title.to_lowercase());
    let (class, file) = (class.as_str(), file.as_str());
    if TERMINAL_CLASSES.contains(&class) || TERMINALS.contains(&file) {
        Program::Terminal
    } else if REMOTES.contains(&file) {
        Program::Remote
    } else if SPREADSHEET == (file, class) {
        Program::Spreadsheet
    } else if is_web(class) && ["sheet", "excel", ".xls", "jupyter"].iter().any(|word| title.contains(word)) {
        Program::WebCells
    } else if DOCUMENTS.contains(&(file, class)) {
        Program::Document
    } else if CHATS.contains(&file) {
        Program::Chat
    } else {
        Program::Other
    }
}

/// Whether a window shows a web page: a browser, or an app that is made like one, such as Slack or Visual Studio Code.
pub fn is_web(class: &str) -> bool {
    let class = class.to_lowercase();
    class.starts_with("chrome_") || class.starts_with("mozilla")
}

/// Whether a window class is that of a field that Windows itself brings, which says in its style what it is. Windows Forms uses
/// them as `WindowsForms10.EDIT.app.0.1`. The newest one, in the Notepad of Windows 11, is another thing, and nobody says that
/// its style tells the truth.
pub fn is_plain_field(class: &str) -> bool {
    let class = class.to_lowercase();
    let class = class.strip_prefix("windowsforms10.").unwrap_or(&class);
    (class == "edit" || class.starts_with("edit.") || class.starts_with("richedit")) && !class.contains("d2d")
}

/// Whether a field gets a text as a whole, and not letter by letter. In the Notepad of Windows 11, letters from a program come out wrong,
/// however slowly they come: it looks at the last one that has arrived, and writes that one for all that were still waiting.
pub fn takes_whole_texts(class: &str) -> bool {
    let class = class.to_lowercase();
    class.starts_with("richedit") && class.contains("d2d")
}

/// What a program says about its field with the cursor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Field {
    pub password: bool,
    /// Nothing if the program does not know. Then typing is worth a try.
    pub takes_text: Option<bool>,
    /// Whether it has several lines, and Shift + Enter is only a new one.
    pub new_lines: Option<bool>,
}

/// Whether anything may be typed into the field with the cursor. `field` is what its program has answered, and `has_to_know`
/// whether only a clear answer counts, as from a browser.
pub fn may_type(field: Option<Field>, has_to_know: bool) -> Or<Field> {
    // Without an answer, it could be a field for a password.
    let field = field.ok_or_else(does_not_answer)?;
    if field.password {
        let why = "The cursor is in a field for a password, and nothing is ever typed into those.";
        return Err(not(NotSupported, why));
    }
    // Many programs know nothing about their fields, so there that is no reason to stop. While a web page says nothing, it could
    // be a password again.
    if field.takes_text == Some(false) || (field.takes_text.is_none() && has_to_know) {
        return Err(not(NotFound, "No field for text has the cursor. The user has to click into one first."));
    }
    Ok(field)
}

pub fn does_not_answer() -> ActionResult {
    not(Timeout, "This app does not answer at the moment, so nothing was typed. The user can try again.")
}

/// What a line break in the text becomes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineBreak {
    Space,
    Enter,
    ShiftEnter,
    AltEnter,
}

/// Never Enter where it could send, run or press something. `new_lines` is whether the field has several lines and Shift + Enter
/// only begins a new one, as far as that is known. In a field for one line it sends the form, and in a notebook it runs the code.
pub fn line_break(program: Program, new_lines: Option<bool>) -> LineBreak {
    match (program, new_lines) {
        (Program::Terminal | Program::Remote | Program::WebCells, _)
        | (_, Some(false))
        | (Program::Document | Program::Other, None) => LineBreak::Space,
        (Program::Spreadsheet, _) => LineBreak::AltEnter,
        (Program::Document, Some(true)) => LineBreak::Enter,
        (Program::Chat, _) | (Program::Other, Some(true)) => LineBreak::ShiftEnter,
    }
}

/// What goes to Windows in one go.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Piece {
    Letters(String),
    LineBreak,
}

/// Cuts a text into pieces of at most `most` units of 16 bits, and never through the middle of a letter. A tab becomes a space,
/// because the key would go to the next field, perhaps a button that the next space presses. All other control characters are
/// left out: in a terminal, they are commands.
pub fn pieces(text: &str, most: usize) -> Vec<Piece> {
    let mut all = Vec::new();
    // How many units the last piece has. Nothing if the next letter begins a new one.
    let mut units = None;
    for letter in text.replace("\r\n", "\n").chars() {
        let letter = match letter {
            '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}' => {
                all.push(Piece::LineBreak);
                units = None;
                continue;
            }
            '\t' => ' ',
            letter if letter.is_control() => continue,
            letter => letter,
        };
        let more = letter.len_utf16();
        match (all.last_mut(), units) {
            (Some(Piece::Letters(letters)), Some(before)) if before + more <= most => {
                letters.push(letter);
                units = Some(before + more);
            }
            _ => {
                all.push(Piece::Letters(letter.into()));
                units = Some(more);
            }
        }
    }
    all
}

/// Why the typing has ended too early.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stopped {
    /// The user has said "stop typing".
    ByTheUser,
    /// The user has gone to another window or field, or something has opened there.
    Elsewhere,
    /// Shift, Ctrl, Alt or the Windows key is held down all the time.
    KeyHeld,
    /// Windows has taken no more keys.
    Refused,
}

/// Says how much was typed, and never what. `text` is whether all of it was, and `enter` whether Enter was pressed after it, if
/// the user wanted that.
pub fn typed(letters: usize, text: Result<(), Stopped>, enter: Option<Result<(), Stopped>>) -> ActionResult {
    let ended = |how: &str, why| {
        not(if why == Stopped::ByTheUser { Cancelled } else { Failed }, format!("{how} {}.", because(why)))
    };
    let result = match (letters, text, enter) {
        (0, Ok(()), None) => not(Failed, "There was nothing to type."),
        (_, Ok(()), None) => done("Typed it."),
        (0, Ok(()), Some(Ok(()))) => done("Pressed Enter."),
        (_, Ok(()), Some(Ok(()))) => done("Typed it and pressed Enter."),
        (0, Ok(()), Some(Err(why))) => ended("Enter was not pressed, because", why),
        (_, Ok(()), Some(Err(why))) => ended("Typed it, but did not press Enter, because", why),
        (0, Err(why), _) => ended("Nothing was typed, because", why),
        (1, Err(why), _) => ended("Typed only the first letter, then", why),
        (_, Err(why), _) => ended(&format!("Typed the first {letters} letters, then"), why),
    };
    result.with("letters", letters)
}

fn because(why: Stopped) -> &'static str {
    match why {
        Stopped::ByTheUser => "the user stopped it",
        Stopped::Elsewhere => "another window or field got the keyboard",
        Stopped::KeyHeld => "Shift, Ctrl, Alt or the Windows key was held down",
        Stopped::Refused => "Windows took no more letters",
    }
}

/// A notification with two buttons, "Done" and "Snooze".
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    /// The id of the reminder. A second one with the same id takes the place of the first.
    pub id: String,
    pub title: String,
    pub text: String,
}

/// What the user has clicked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Click {
    Done,
    Snooze,
    /// The notification itself.
    Open,
}

/// What Windows wants to know of a reminder. It stays on the screen until the user answers, but only because it has a button.
pub fn reminder(Toast { id, title, text }: &Toast) -> String {
    let id = for_xml(id);
    format!(
        "<toast scenario=\"reminder\" launch=\"open {id}\">{}<actions>\
         <action content=\"Done\" arguments=\"done {id}\"/>\
         <action content=\"Snooze 10 minutes\" arguments=\"snooze {id}\"/>\
         </actions><audio src=\"ms-winsoundevent:Notification.Reminder\"/></toast>",
        lines(&[title, text])
    )
}

/// A notification of one line, without a button and without a sound. It goes by itself.
pub fn remark(text: &str) -> String {
    format!("<toast>{}<audio silent=\"true\"/></toast>", lines(&[text]))
}

fn lines(texts: &[&str]) -> String {
    let texts = texts.iter().filter(|text| !text.trim().is_empty());
    let texts: String = texts.map(|text| format!("<text>{}</text>", for_xml(text))).collect();
    format!("<visual><binding template=\"ToastGeneric\">{texts}</binding></visual>")
}

/// Which reminder the user has clicked, and what of it, from what `reminder` has written. Nothing if it was a mere remark.
pub fn clicked(arguments: &str) -> Option<(String, Click)> {
    let (what, id) = arguments.split_once(' ')?;
    let click = match what {
        "done" => Click::Done,
        "snooze" => Click::Snooze,
        "open" => Click::Open,
        _ => return None,
    };
    Some((id.to_owned(), click))
}

/// A text of the user inside of XML. One letter that may not stand there, and Windows would show nothing at all.
fn for_xml(text: &str) -> String {
    let mut safe = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' => safe.push_str("&amp;"),
            '<' => safe.push_str("&lt;"),
            '>' => safe.push_str("&gt;"),
            '"' => safe.push_str("&quot;"),
            '\'' => safe.push_str("&apos;"),
            '\n' | '\t' => safe.push(' '),
            '\u{fffe}' | '\u{ffff}' => {}
            letter if letter.is_control() => {}
            letter => safe.push(letter),
        }
    }
    safe
}

#[cfg(test)]
mod tests {
    use super::*;
    use beckon_protocol::protocol::ResultCode::Done;

    fn letters(text: &str) -> Piece {
        Piece::Letters(text.to_owned())
    }

    #[test]
    fn an_emoji_is_never_cut_in_two() {
        assert_eq!(pieces("ab😀c", 3), [letters("ab"), letters("😀c")]);
        assert_eq!(pieces("😀😀", 1), [letters("😀"), letters("😀")]);
        assert_eq!(pieces("abcdefg", 3), [letters("abc"), letters("def"), letters("g")]);
        assert_eq!(pieces("", 3), []);
    }

    #[test]
    fn hindi_stays_as_it_is() {
        // The joiner U+200D is a letter of its own, and has to arrive too.
        let text = "क्‍या हाल है? ";
        let typed: String = pieces(text, 4)
            .into_iter()
            .map(|piece| if let Piece::Letters(letters) = piece { letters } else { String::new() })
            .collect();
        assert_eq!(typed, text);
    }

    #[test]
    fn a_line_break_stands_alone() {
        assert_eq!(
            pieces("a\r\nb\n\nc", 9),
            [letters("a"), Piece::LineBreak, letters("b"), Piece::LineBreak, Piece::LineBreak, letters("c")]
        );
        assert_eq!(pieces("abc\ndefg", 3), [letters("abc"), Piece::LineBreak, letters("def"), letters("g")]);
    }

    #[test]
    fn nothing_that_a_terminal_takes_for_a_command() {
        assert_eq!(pieces("a\tb\u{3}\u{1b}[A\u{7f}\u{9b}", 9), [letters("a b[A")]);
    }

    #[test]
    fn enter_is_never_pressed_where_it_could_do_something() {
        let pressed =
            |class: &str, file: &str, title: &str, new_lines| line_break(program(class, file, title), new_lines);
        for file in ["WhatsApp.exe", "slack.exe", "chrome.exe", "Code.exe", "Telegram.exe"] {
            for new_lines in [Some(true), Some(false), None] {
                assert_ne!(pressed("Chrome_WidgetWin_1", file, "", new_lines), LineBreak::Enter, "{file}");
            }
        }
        for (class, file) in [
            ("CASCADIA_HOSTING_WINDOW_CLASS", "WindowsTerminal.exe"),
            ("ConsoleWindowClass", "cmd.exe"),
            ("mintty", "mintty.exe"),
            ("Chrome_WidgetWin_1", "Tabby.exe"),
            ("TscShellContainerClass", "mstsc.exe"),
        ] {
            assert_eq!(pressed(class, file, "", Some(true)), LineBreak::Space, "{file}");
        }
        // The text of a document, a field beside it, a dialog of the same program.
        assert_eq!(pressed("OpusApp", "WINWORD.EXE", "Letter", Some(true)), LineBreak::Enter);
        assert_eq!(pressed("OpusApp", "WINWORD.EXE", "Letter", None), LineBreak::Space);
        assert_eq!(pressed("#32770", "notepad.exe", "Save as", None), LineBreak::Space);
        assert_eq!(pressed("XLMAIN", "EXCEL.EXE", "Budget", None), LineBreak::AltEnter);
        assert_eq!(pressed("NUIDialog", "EXCEL.EXE", "Sort", None), LineBreak::Space);
        // A cell in the browser would send what follows to the cell above, or run it.
        let browser = "Chrome_WidgetWin_1";
        for title in ["Budget - Google Sheets - Chrome", "Untitled - Jupyter Notebook - Chrome"] {
            assert_eq!(pressed(browser, "chrome.exe", title, Some(true)), LineBreak::Space, "{title}");
        }
        assert_eq!(pressed(browser, "chrome.exe", "Inbox - Gmail - Chrome", Some(true)), LineBreak::ShiftEnter);
        assert_eq!(pressed(browser, "chrome.exe", "Inbox - Gmail - Chrome", None), LineBreak::Space);
    }

    #[test]
    fn nothing_is_typed_where_a_password_could_be() {
        let field = |password, takes_text| Some(Field { password, takes_text, new_lines: None });
        for (field, has_to_know, code) in [
            (field(true, Some(true)), false, NotSupported),
            (field(true, None), true, NotSupported),
            (None, false, Timeout),
            (None, true, Timeout),
            (field(false, Some(false)), false, NotFound),
            // A page that is not ready yet names no field.
            (field(false, None), true, NotFound),
        ] {
            assert_eq!(may_type(field, has_to_know).unwrap_err().code, code, "{field:?} {has_to_know}");
        }
        let ordinary = field(false, Some(true));
        assert_eq!((may_type(ordinary, true).ok(), may_type(ordinary, false).ok()), (ordinary, ordinary));
        assert!(may_type(field(false, None), false).is_ok(), "many programs know nothing about their fields");
    }

    #[test]
    fn browsers_and_apps_made_like_them_show_web_pages() {
        for class in ["Chrome_WidgetWin_1", "Chrome_RenderWidgetHostHWND", "MozillaWindowClass"] {
            assert!(is_web(class));
        }
        assert!(!is_web("Notepad") && !is_web("CASCADIA_HOSTING_WINDOW_CLASS"));
    }

    #[test]
    fn only_fields_of_windows_itself_say_what_they_are() {
        for class in
            ["Edit", "RICHEDIT50W", "WindowsForms10.EDIT.app.0.141b42a_r9_ad1", "WindowsForms10.RichEdit20W.app.0"]
        {
            assert!(is_plain_field(class), "{class}");
        }
        for (class, whole) in
            [("RichEditD2DPT", true), ("RichEdit20W", false), ("Edit", false), ("Chrome_WidgetWin_1", false)]
        {
            assert_eq!(takes_whole_texts(class), whole, "{class}");
        }
        for class in ["RichEditD2DPT", "TSynEdit", "Scintilla", "Chrome_WidgetWin_1", "WindowsForms10.Window.8.app"] {
            assert!(!is_plain_field(class), "{class}");
        }
    }

    #[test]
    fn a_result_says_how_much_was_typed() {
        let (stopped, elsewhere) = (Err(Stopped::ByTheUser), Err(Stopped::Elsewhere));
        for (letters, text, enter, code, summary) in [
            (5, Ok(()), None, Done, "Typed it."),
            (5, Ok(()), Some(Ok(())), Done, "Typed it and pressed Enter."),
            (0, Ok(()), Some(Ok(())), Done, "Pressed Enter."),
            (0, Ok(()), None, Failed, "There was nothing to type."),
            (120, stopped, None, Cancelled, "Typed the first 120 letters, then the user stopped it."),
            (1, stopped, None, Cancelled, "Typed only the first letter, then the user stopped it."),
            (0, elsewhere, None, Failed, "Nothing was typed, because another window or field got the keyboard."),
            (
                9,
                Ok(()),
                Some(elsewhere),
                Failed,
                "Typed it, but did not press Enter, because another window or field got the keyboard.",
            ),
        ] {
            let result = typed(letters, text, enter);
            assert_eq!((result.code, result.summary.as_str(), result.ok), (code, summary, code == Done));
            assert_eq!(result.data["letters"], letters);
        }
    }

    #[test]
    fn what_a_user_has_written_cannot_break_a_notification() {
        let toast = Toast {
            id: "0b6f-1".to_owned(),
            title: "Reminder".to_owned(),
            text: "</text><action content='x'/> & \"b\"\n\u{1}\u{ffff}क".to_owned(),
        };
        let xml = reminder(&toast);
        assert!(xml.contains(
            "<text>Reminder</text><text>&lt;/text&gt;&lt;action content=&apos;x&apos;/&gt; &amp; &quot;b&quot; क</text>"
        ));
        assert_eq!(xml.matches("<action ").count(), 2, "only our own buttons");
        assert!(xml.contains("Notification.Reminder") && !xml.contains("silent"), "whoever does not look hears it");
        assert_eq!(
            remark("A & B"),
            "<toast><visual><binding template=\"ToastGeneric\"><text>A &amp; B</text></binding></visual>\
             <audio silent=\"true\"/></toast>"
        );
    }

    #[test]
    fn a_click_comes_back_as_it_was_written() {
        let toast = Toast { id: "0b6f-1".to_owned(), title: "Call".to_owned(), text: String::new() };
        let xml = reminder(&toast);
        assert!(!xml.contains("<text></text>"), "an empty line would only take room");
        let clicks: Vec<_> = xml.split('"').filter_map(clicked).collect();
        assert_eq!(clicks, [Click::Open, Click::Done, Click::Snooze].map(|click| (toast.id.clone(), click)));
        assert_eq!((clicked(""), clicked("done"), clicked("reply x")), (None, None, None));
    }
}
