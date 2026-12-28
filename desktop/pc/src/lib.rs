//! What the assistant does on Windows (spec 10.3): direct calls, no other program for it, and nothing that needs administrator
//! rights. What is done and whether it may be done is decided in `beckon_core::act`. This crate only knows how.
//!
//! | Module | What it does |
//! |---|---|
//! | `apps` | The list of apps and windows: open, close, bring to the front, resize |
//! | `system` | Sound, media, brightness, Bluetooth, lock, sleep, power, and how the PC is doing |
//! | `files` | Files: where a path really leads, open, move, the Recycle Bin, and the index of names |
//! | `web` | Web pages, and the program for mail |
//! | `screen` | Pictures of the screen, and the glow while the assistant looks |
//! | `typing`, `clipboard` | Typing into the window that the user works in, and what they have copied |
//! | `toast` | Notifications for reminders |
//! | `shell` | A thread of its own for each call that could wait for ever |
//!
//! What needs no Windows stands in modules of its own below, so that it is tested everywhere.

#[cfg(windows)]
pub mod apps;
#[cfg(windows)]
pub mod clipboard;
#[cfg(windows)]
pub mod files;
#[cfg(windows)]
pub mod screen;
#[cfg(windows)]
pub mod shell;
#[cfg(windows)]
pub mod system;
#[cfg(windows)]
pub mod toast;
#[cfg(windows)]
pub mod typing;
#[cfg(windows)]
pub mod web;
#[cfg(windows)]
mod pc;

#[cfg(windows)]
pub use pc::{Home, Windows};
