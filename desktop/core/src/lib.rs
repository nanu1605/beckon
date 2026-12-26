//! Everything in the Windows app that does not need Windows: the shortcuts, the sign-in, the connection to the server and
//! the state behind the windows. The other crate, `src-tauri`, holds what touches Windows and Tauri.

pub mod api;
pub mod browser;
pub mod identity;
pub mod link;
pub mod press;
pub mod secret;
pub mod session;
pub mod shortcut;
