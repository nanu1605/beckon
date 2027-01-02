//! Everything in the Windows app that does not need Windows: the shortcuts, the sign-in, the connection to the server and
//! the state behind the windows. The other crate, `src-tauri`, holds what touches Windows and Tauri.

pub mod act;
pub mod api;
pub mod browser;
mod canceller;
pub mod chimes;
pub mod devices;
pub mod ears;
pub mod echo;
pub mod gain;
pub mod glass;
pub mod level;
pub mod link;
pub mod log;
pub mod mouth;
pub mod nudges;
mod over;
pub mod place;
pub mod preferences;
pub mod quiet;
pub mod rate;
pub mod reference;
pub mod samples;
pub mod secret;
pub mod session;
pub mod settings;
pub mod shortcut;
pub mod sign_in;
pub mod silero;
pub mod speech;
pub mod talk;
pub mod tasks;
pub mod tray;
pub mod version;
