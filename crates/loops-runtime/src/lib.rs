//! Plays Loops banks (`.loopsbank`) in games. The game fires signals and
//! sets parameters by name; what the music does about them is in the bank.
//!
//! [`Runtime`] is the Rust interface; [`ffi`] is the C one, described by
//! `include/loops.h`. Neither owns a thread or an audio device: the game's
//! audio callback asks for samples with [`Runtime::render`].

pub mod ffi;
mod runtime;

pub use loops_engine::bank::BankError;
pub use loops_engine::model::JumpWhen;
pub use runtime::{Event, LoadError, Runtime};
