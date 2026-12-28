//! What the assistant does on the PC (spec 10): it checks every request itself, whoever has sent it, asks for an approval where one
//! is needed, and says what really happened.

pub mod approval;
mod apps;
pub mod documents;
mod files;
pub mod hands;
pub mod history;
pub mod index;
pub mod kinds;
#[cfg(test)]
mod made_up;
pub mod mail;
pub mod names;
mod others;
pub mod paths;
pub mod pc;
mod refs;
pub mod remind;
pub mod results;
pub mod rules;
pub mod scope;
mod search;
#[cfg(test)]
mod tests;
pub mod undo;
pub mod web;
pub mod when;
pub mod windows;

pub use others::MAIL;
