//! Pictures of the screen, and the glow while the assistant looks (actions 12 and 27).
//!
//! The picture comes first, and in the same moment the screen shows that it was taken. If it cannot show that, the picture is
//! thrown away, so that nobody is ever looked at without a sign (17.7, 17.8). The other way round, the glow would be in it.

mod glow;
mod jpeg;
mod take;
mod view;

use std::{
    fs::{File, remove_file},
    io::{Error, ErrorKind, Write},
    mem,
    time::Duration,
};

use beckon_core::act::{
    paths,
    pc::Look,
    results::{Or, not},
};
use beckon_protocol::{
    actions::SystemScreenshotParametersArea as Area,
    identity::APP_ID,
    protocol::{
        ActionResult,
        ResultCode::{Failed, NotSupported, Timeout},
    },
};

use crate::{
    Home, apps,
    pictures::{Picture, about},
    shell::with_com,
    toast,
};
use glow::Glow;
use take::Problem;
use view::View;

const SWITCHED_OFF: &str = "Windows does not let apps take pictures of the screen. The user can allow it in the settings of \
    Windows, under Privacy & security, Screenshots and screen recording.";
/// How long saving may take. The folder can lie on a server that does not answer.
const SAVING: Duration = Duration::from_secs(10);

/// Takes a picture of what is meant, if anything may be looked at now.
fn picture<H: Home>(home: &H, area: Area) -> Or<(View, Picture)> {
    view::may_look(home.is_locked())?;
    let own = home.windows();
    let view = view::view(area, apps::in_use(home.before(), &own))?;
    let picture = take::take(view.area, &view.screens, own).map_err(|problem| match problem {
        Problem::SwitchedOff => not(NotSupported, SWITCHED_OFF),
        Problem::Silent => not(Timeout, "Windows did not answer in time, so there is no picture of the screen."),
        Problem::Other => not(Failed, "Windows could not take a picture of the screen."),
    })?;
    // Once more, because the user may have locked the PC meanwhile. Then nobody would see the sign for the picture.
    view::may_look(home.is_locked())?;
    if picture.is_black() {
        let why = "The picture is all black. Windows protects some films and windows from being seen by other apps.";
        return Err(not(NotSupported, why));
    }
    Ok((view, picture))
}

fn no_sign(_: windows::core::Error) -> ActionResult {
    let why = "Windows could not show the glow around the screen that belongs to every picture, so the picture was thrown away.";
    not(Failed, why)
}

struct Looking {
    jpeg: Vec<u8>,
    about: String,
    _glow: Glow,
}

impl Look for Looking {
    fn jpeg(&mut self) -> Vec<u8> {
        mem::take(&mut self.jpeg)
    }

    fn about(&self) -> String {
        self.about.clone()
    }
}

pub fn look<H: Home>(home: &H, window: bool) -> Or<Box<dyn Look>> {
    let pointer = view::pointer();
    let (view, picture) = picture(home, if window { Area::Window } else { Area::Screen })?;
    let glow = Glow::new(view.screens, home.accent(), home.calm()).map_err(no_sign)?;
    let about = about(view.area, window, view.number, pointer);
    let jpeg = jpeg::jpeg(picture.for_the_model(home.picture_sides()))
        .ok_or_else(|| not(Failed, "Windows could not pack the picture of the screen."))?;
    Ok(Box::new(Looking { jpeg, about, _glow: glow }))
}

/// A light over the screen confirms it. For somebody who wants nothing to move, a notification does, or the glow alone if they
/// would not see one now.
pub fn screenshot<H: Home>(home: &H, area: Area, folder: &str, name: &str) -> Or<String> {
    let (view, picture) = picture(home, area)?;
    let calm = home.calm();
    if !calm {
        glow::flash(view.screens.clone(), home.accent(), calm).map_err(no_sign)?;
    }
    let (folder, name) = (folder.to_owned(), name.to_owned());
    let saved = with_com(SAVING, move || save(&picture, &folder, &name)).unwrap_or_else(|| {
        let why =
            "The folder for screenshots did not answer in time, so it is not known whether the picture was saved.";
        Err(not(Timeout, why))
    });
    let is_seen = !calm || (saved.is_ok() && toast::remark(APP_ID, "Screenshot saved").is_ok());
    if !is_seen {
        glow::flash(view.screens, home.accent(), calm).map_err(|error| {
            // Nobody has seen anything of the picture, so it may not stay.
            let _ = saved.as_ref().map(remove_file);
            no_sign(error)
        })?;
    }
    saved
}

/// Saves it as PNG under the first name that is free. Returns the path.
fn save(picture: &Picture, folder: &str, name: &str) -> Or<String> {
    let failed = |_| not(Failed, "The picture could not be packed, so it was not saved.");
    let content = picture.png().map_err(failed)?;
    let name = if name.to_ascii_lowercase().ends_with(".png") { name.to_owned() } else { format!("{name}.png") };
    // Whether a name is free only shows when the file is made: another program can be quicker.
    let mut made = Err(Error::from(ErrorKind::AlreadyExists));
    let free = paths::free_name(&name, false, |name| {
        made = File::create_new(paths::join(folder, name));
        made.as_ref().is_err_and(|error| error.kind() == ErrorKind::AlreadyExists)
    });
    let path = paths::join(folder, &free.unwrap_or(name));
    let mut file = made.map_err(|error| not_saved(&error))?;
    file.write_all(&content).map_err(|error| {
        drop(file);
        // Half a picture is of no use.
        let _ = remove_file(&path);
        not_saved(&error)
    })?;
    Ok(path)
}

fn not_saved(error: &Error) -> ActionResult {
    not(
        Failed,
        match error.kind() {
            ErrorKind::StorageFull => "The disk is full, so the screenshot was not saved.",
            // The folder was there a moment ago. Windows says both when it guards a folder.
            ErrorKind::PermissionDenied | ErrorKind::NotFound => {
                "Windows did not let the screenshot be saved. Its protection of folders against ransomware (Controlled folder \
                 access) does that if it is switched on and does not know this app."
            }
            _ => "Windows could not save the screenshot.",
        },
    )
}
