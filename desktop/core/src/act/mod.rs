//! What the assistant does on the PC (spec 10): it checks every request itself, whoever has sent it, asks for an approval where one
//! is needed, and says what really happened.

pub mod approval;
pub mod documents;
pub mod index;
pub mod kinds;
pub mod names;
pub mod paths;
pub mod pc;
pub mod results;
pub mod scope;
pub mod when;
