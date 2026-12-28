//! Web pages, and the program for mail (actions 22 to 24).

use std::{path::Path, time::Duration};

use beckon_core::act::{
    pc::Program,
    results::{Or, not},
};
use beckon_protocol::protocol::ResultCode;
use windows::{
    Win32::{
        Foundation::ERROR_NO_ASSOCIATION,
        System::Com::IDataObject,
        UI::Shell::{
            ASSOC_FILTER_NONE, BHID_DataObject, IAssocHandler, IObjectWithAppUserModelID, SHAssocEnumHandlers,
        },
    },
    core::{Interface, Result, w},
};

use crate::{
    file_rules,
    files::programs::{self, is_same, let_the_next_come_forward, see_it_come, start},
    shell::{self, take},
};

/// Windows may show a window of its own and wait for the user, for example to ask for a browser.
const PATIENCE: Duration = Duration::from_secs(10);

pub fn open_address(address: &str) -> Or<()> {
    let Some(kind) = file_rules::kind_of(address) else {
        return Err(not(ResultCode::Failed, "This is no address that can be opened."));
    };
    let (what, is_page) = match kind {
        "http" | "https" => ("the page", true),
        "mailto" => ("the email", false),
        _ => ("this address", false),
    };
    let program = program_for(kind);
    // Windows would send the user to its Store then. For a page, there is always something that opens it.
    if program.is_none() && !is_page {
        return Err(not(ResultCode::NotFound, format!("This PC has no program for {what}.")));
    }
    let address = address.to_owned();
    finish(shell::with_shell(PATIENCE, move || start(&address, "")), what)?;
    if let Some(program) = program {
        see_it_come(program);
    }
    Ok(())
}

/// What came of opening something. Without an answer, Windows is mostly waiting for the user.
fn finish(opened: Option<Result<()>>, what: &str) -> Or<()> {
    match opened {
        Some(Ok(())) => Ok(()),
        Some(Err(error)) => Err(programs::reason(&error, what)),
        None => {
            let summary = format!("Windows has not opened {what} yet. Perhaps it is asking something on the screen.");
            Err(not(ResultCode::WaitingForUser, summary))
        }
    }
}

/// The program that Windows uses for addresses of this kind, such as `mailto`.
pub fn program_for(kind: &str) -> Option<Program> {
    let kind = kind.to_owned();
    shell::with_shell(Duration::from_secs(5), move || programs::program_for(&kind)).flatten()
}

/// Opens an email that is ready in the program that also gets the mail links. The one for files ending in .eml may be another one.
pub fn open_draft(content: &[u8], folder: &Path) -> Or<()> {
    let Some(mail) = program_for("mailto") else {
        return Err(not(ResultCode::NotFound, "This PC has no program for email."));
    };
    // A browser would show the file as a page full of signs.
    let is_browser = program_for("https").is_some_and(|browser| is_same(&browser, &mail));
    let cannot = || not(ResultCode::NotSupported, format!("{} cannot open an email that is ready.", mail.name));
    if is_browser {
        return Err(cannot());
    }
    let Ok(file) = file_rules::keep_draft(content, folder) else {
        return Err(not(ResultCode::Failed, "The email could not be saved on this PC, so it was not opened."));
    };
    let (program, file) = (mail.clone(), file.to_string_lossy().into_owned());
    match shell::with_shell(PATIENCE, move || hand_over(&file, &program)) {
        Some(Err(error)) if error.code() == ERROR_NO_ASSOCIATION.to_hresult() => return Err(cannot()),
        opened => finish(opened, "the email")?,
    }
    see_it_come(mail);
    Ok(())
}

/// Gives an email to a program, as "Open with" does.
fn hand_over(file: &str, program: &Program) -> Result<()> {
    let name = program.path.rsplit('\\').next().unwrap_or_default().to_ascii_lowercase();
    match handler_for(program) {
        Ok(handler) => {
            let_the_next_come_forward();
            // SAFETY: all objects free themselves, and the shell keeps the file as long as it needs it.
            unsafe {
                let file: IDataObject = shell::item(file)?.BindToHandler(None, &BHID_DataObject)?;
                handler.Invoke(&file)
            }
        }
        // The two Outlooks are not always in the list, and take a file all the same.
        Err(_) if name == "olk.exe" || program.id.starts_with("Microsoft.OutlookForWindows_") => {
            start("olk.exe", &format!("\"{file}\""))
        }
        Err(_) if name == "outlook.exe" => start(&program.path, &format!("/eml \"{file}\"")),
        Err(error) => Err(error),
    }
}

/// The entry of a program in the list "Open with" for emails.
fn handler_for(program: &Program) -> Result<IAssocHandler> {
    // SAFETY: all objects free themselves, `take` frees each text once, and Windows writes no more than there is room for.
    unsafe {
        let all = SHAssocEnumHandlers(w!(".eml"), ASSOC_FILTER_NONE)?;
        loop {
            let mut next = [None];
            all.Next(&mut next, None)?;
            // At the end, it says that all is well, and gives nothing.
            let [Some(handler)] = next else { return Err(ERROR_NO_ASSOCIATION.into()) };
            let id = handler.cast::<IObjectWithAppUserModelID>().and_then(|handler| handler.GetAppID());
            let own = Program {
                name: String::new(),
                path: handler.GetName().map(take).unwrap_or_default(),
                id: id.map(take).unwrap_or_default(),
            };
            // An app from the Store may give its id for its path.
            if is_same(&own, program) || (!own.path.is_empty() && own.path.eq_ignore_ascii_case(&program.id)) {
                return Ok(handler);
            }
        }
    }
}
