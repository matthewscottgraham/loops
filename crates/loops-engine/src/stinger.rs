//! Stingers: a short song played once over whatever is playing, on a deck of
//! its own, with the music turned down under it. It starts early enough that
//! its hit point lands on the chosen beat, bar or section end.
//!
//! Runs on the audio thread: nothing here allocates once it exists.

use std::sync::Arc;

use rustysynth::Synthesizer;

use crate::deck::{Deck, HUSH_SECONDS};
use crate::model::{CompiledSong, JumpWhen, ResolvedMix, MAX_PARAMETERS};
use crate::sequencer::{Lead, Sequencer};

/// How long the music takes to go all the way down, and back up.
const DUCK_SECONDS: f32 = 0.2;
const UNDUCK_SECONDS: f32 = 0.8;

/// A stinger as the host asked for it.
pub struct StingerCue {
    pub(crate) song: Arc<CompiledSong>,
    pub(crate) mix: Arc<ResolvedMix>,
    pub(crate) when: JumpWhen,
    /// From its start to its hit point: in beats when it follows the music's
    /// tempo, in seconds when it keeps its own.
    pub(crate) lead: Lead,
    /// The music's level while it plays, 0–1.
    pub(crate) duck_to: f32,
}

/// What a stinger is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum StingerState {
    None = 0,
    Waiting = 1,
    Playing = 2,
}

pub(crate) struct Stinger {
    pub(crate) deck: Deck,
    cue: Option<StingerCue>,
    /// Going at the tempo of the music under it.
    follows: bool,
    duck_to: f32,
    /// The music's level now.
    level: f32,
    sample_rate: f32,
}

type Old = (Arc<CompiledSong>, Arc<ResolvedMix>);

impl Stinger {
    pub(crate) fn new(synth: Synthesizer, sample_rate: f32) -> Stinger {
        Stinger { deck: Deck::new(synth, sample_rate), cue: None, follows: false, duck_to: 1.0, level: 1.0, sample_rate }
    }

    pub(crate) fn state(&self) -> StingerState {
        if self.cue.is_some() {
            StingerState::Waiting
        } else if self.deck.is_sounding() && self.deck.seq.is_playing() {
            StingerState::Playing
        } else {
            StingerState::None
        }
    }

    /// Have one wait for its moment. Returns one already waiting, to be dropped elsewhere.
    pub(crate) fn cue(&mut self, cue: StingerCue) -> Option<Old> {
        self.cue.replace(cue).map(|c| (c.song, c.mix))
    }

    /// Stop it, letting its notes ring out, and forget one waiting.
    pub(crate) fn stop(&mut self) -> Option<Old> {
        if self.deck.seq.is_playing() {
            self.deck.leave(0.0);
        }
        self.cue.take().map(|c| (c.song, c.mix))
    }

    /// Start the one waiting if its moment falls in the next `frames` of
    /// `music`. One still sounding is silenced first, just in time.
    pub(crate) fn start_if_due(&mut self, music: &Sequencer, frames: usize, parameters: &[f32; MAX_PARAMETERS]) -> Option<Old> {
        let cue = self.cue.as_ref()?;
        let lead = match cue.lead {
            // At its own tempo, which its own parameters may change.
            Lead::Seconds(s) => Lead::Seconds(s / cue.song.tempo_scale(parameters)),
            beats => beats,
        };
        let slack = music.slack(cue.when, lead) / music.ticks_per_second();
        if self.deck.is_sounding() {
            if slack <= f64::from(HUSH_SECONDS) {
                self.deck.hush();
            }
            return None;
        }
        if slack > frames as f64 / f64::from(self.sample_rate) + 1e-9 {
            return None;
        }
        let cue = self.cue.take()?;
        self.follows = music.is_playing() && matches!(cue.lead, Lead::Beats(_));
        self.duck_to = cue.duck_to;
        self.deck.seq.set_tempo(None);
        Some(self.deck.start(0, cue.song, cue.mix, 0.0, 0.0, parameters))
    }

    /// Turn the music's `left` and `right` down (or back up), then add the
    /// next block of the stinger.
    pub(crate) fn mix_into(&mut self, music: &Sequencer, left: &mut [f32], right: &mut [f32]) {
        let target = if self.deck.is_sounding() && self.deck.seq.is_playing() { self.duck_to } else { 1.0 };
        if self.level != target || self.level != 1.0 {
            let seconds = if target < self.level { DUCK_SECONDS } else { UNDUCK_SECONDS };
            let step = 1.0 / (seconds * self.sample_rate);
            for (l, r) in left.iter_mut().zip(right.iter_mut()) {
                let to_go = target - self.level;
                self.level = if to_go.abs() <= step { target } else { self.level + step.copysign(to_go) };
                *l *= self.level;
                *r *= self.level;
            }
        }
        if !self.deck.is_sounding() {
            return;
        }
        // When the music stops, it carries on at the tempo it had.
        if self.follows && music.is_playing() {
            self.deck.seq.set_tempo(Some(music.bpm()));
        }
        self.deck.advance(left.len());
        if !self.deck.seq.is_playing() && !self.deck.is_leaving() {
            self.deck.leave(0.0);
        }
        self.deck.mix_into(left, right);
    }
}
