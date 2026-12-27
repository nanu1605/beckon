//! The messages between the apps and the server, the actions of the PC and the names of the product, for Rust.
//!
//! All other files here are written by `npm run generate` in `shared/`. The definitions are in `shared/protocol`,
//! `shared/actions` and `shared/app-identity.json`.

#[rustfmt::skip]
pub mod actions;
#[rustfmt::skip]
pub mod identity;
#[rustfmt::skip]
pub mod protocol;
#[rustfmt::skip]
pub mod sound;
