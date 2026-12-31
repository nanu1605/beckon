//! Types into the window that the user works in (action 29).

mod field;
mod keys;
mod target;
#[cfg(test)]
mod trial;

use std::sync::atomic::AtomicBool;

use beckon_core::act::{
    pc::Window,
    results::{Or, not},
};
use beckon_protocol::protocol::{
    ActionResult,
    ResultCode::{Failed, NotFound},
};

use crate::letters::{line_break, may_type, typed};

/// `window` is the one that the user worked in before they opened the quick bar. A line break in the text never acts as Enter.
/// That is only pressed at the end, and only if `enter` says so.
pub fn type_text(window: Option<Window>, text: &str, enter: bool, stop: &AtomicBool) -> ActionResult {
    try_to_type(window, text, enter, stop).unwrap_or_else(|why| why)
}

fn try_to_type(window: Option<Window>, text: &str, enter: bool, stop: &AtomicBool) -> Or<ActionResult> {
    if text.is_empty() && !enter {
        return Err(not(Failed, "There was nothing to type."));
    }
    let Some(window) = window else {
        return Err(not(
            NotFound,
            "No window is in front that could take the text. The user has to click into one first.",
        ));
    };
    let mut target = target::find(&window)?;
    let seen = field::look(&target);
    let field = may_type(seen, target.has_to_know).or_else(|why| {
        // The keyboard can be with the tabs of Notepad right after its start. There is only one place in it for a text.
        target.page = target.page_inside().filter(|_| seen.is_none_or(|field| !field.password));
        target.page.map(field::of_a_page).filter(|page| page.takes_text == Some(true)).ok_or(why)
    })?;
    let (letters, text) = keys::type_text(&target, text, line_break(target.program, field.new_lines), stop);
    let enter = (enter && text.is_ok()).then(|| keys::press_enter(&target, stop));
    Ok(typed(letters, text, enter))
}
