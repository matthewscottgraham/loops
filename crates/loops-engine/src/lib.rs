//! The Loops audio engine: plays compiled songs through a SoundFont synth
//! and the master bus, live ([`player`]) or offline to a file ([`render`]).
//!
//! It owns no thread and no audio device: the host calls
//! [`player::Player::render`] from its own audio callback. The Loops editor
//! opens a device with cpal; a game engine would call it from its audio thread.

pub mod bank;
mod deck;
pub mod echo;
pub mod filter;
pub mod master;
pub mod metronome;
pub mod model;
pub mod player;
pub mod render;
pub mod sequencer;
pub mod sf2;
pub mod soundfont;
pub mod stinger;

/// The SoundFont the Loops app bundles, for tests.
#[cfg(test)]
pub(crate) fn bundled_soundfont_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/resources/GeneralUser-GS.sf2")
}
