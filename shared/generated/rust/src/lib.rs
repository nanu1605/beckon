//! The messages between the apps and the server, and the actions of the PC, as Rust types.
//!
//! `protocol.rs` and `actions.rs` are written by `npm run generate` in `shared/`. The definitions are in
//! `shared/protocol` and `shared/actions`.

#[rustfmt::skip]
pub mod actions;
#[rustfmt::skip]
pub mod protocol;
