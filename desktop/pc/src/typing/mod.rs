//! Types into the window that the user works in (action 29).

use std::sync::atomic::AtomicBool;

use beckon_core::act::pc::Window;
use beckon_protocol::protocol::ActionResult;

pub fn type_text(_window: Option<Window>, _text: &str, _enter: bool, _stop: &AtomicBool) -> ActionResult {
    todo!()
}
