//! Pictures of the screen, and the glow while the assistant looks (actions 12 and 27).

use beckon_core::act::{pc::Look, results::Or};
use beckon_protocol::actions::SystemScreenshotParametersArea as Area;

use crate::Home;

pub fn screenshot<H: Home>(_home: &H, _area: Area, _folder: &str, _name: &str) -> Or<String> {
    todo!()
}

pub fn look<H: Home>(_home: &H, _window: bool) -> Or<Box<dyn Look>> {
    todo!()
}
