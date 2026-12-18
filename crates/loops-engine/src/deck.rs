//! A deck: one synth playing one song, through the song's own master filters
//! and echo, at a fading gain. The player has two, so one song (or section) can fade
//! into another: the incoming one starts on the idle deck while the other
//! fades out.
//!
//! Runs on the audio thread: nothing here allocates once a deck exists.

use std::sync::Arc;

use rustysynth::Synthesizer;

use crate::echo::Echo;
use crate::filter::{FilterTargets, MasterFilters};
use crate::model::{CompiledSong, MasterParam, ResolvedMix, MAX_PARAMETERS};
use crate::player::SUB_BLOCK;
use crate::sequencer::{MidiSink, Sequencer};

/// After a cut the old song's notes are let go, and ring out over at most this long.
const TAIL_SECONDS: f32 = 3.0;
/// How quickly a deck is silenced when it's needed again.
pub(crate) const HUSH_SECONDS: f32 = 0.03;
/// How quickly a half-faded deck comes back to full when it's played again.
const RESTORE_SECONDS: f32 = 0.25;

/// A gain moving between silent and full. Equal power: while one deck fades
/// in as another fades out over the same time, the loudness stays level.
#[derive(Debug, Clone, Copy)]
struct Fade {
    /// How far in: 0 silent, 1 full.
    position: f32,
    target: f32,
    /// Change in position per second.
    rate: f32,
}

impl Fade {
    const FULL: Fade = Fade { position: 1.0, target: 1.0, rate: 0.0 };

    fn gain(&self) -> f32 {
        if self.position >= 1.0 { 1.0 } else { (self.position * std::f32::consts::FRAC_PI_2).sin() }
    }

    /// Reach `target` in `seconds` from here.
    fn to(&mut self, target: f32, seconds: f32) {
        self.target = target;
        self.rate = (target - self.position).abs() / seconds.max(1e-3);
    }

    fn advance(&mut self, seconds: f32) {
        let left = self.target - self.position;
        let step = self.rate * seconds;
        self.position = if left.abs() <= step { self.target } else { self.position + step.copysign(left) };
    }

    fn is_out(&self) -> bool {
        self.target == 0.0 && self.position == 0.0
    }
}

/// Where the song's parameters put the master filters and the echo's send.
pub(crate) fn apply_filter_parameters(seq: &Sequencer, values: &[f32; MAX_PARAMETERS], targets: &mut FilterTargets) {
    let song = seq.song();
    targets.set_from_parameters(
        song.filter_position(MasterParam::Lowpass, values),
        song.filter_position(MasterParam::Highpass, values),
        song.filter_position(MasterParam::Echo, values),
    );
}

/// The song's echo on a block, at the tempo it's playing at now.
pub(crate) fn apply_echo(echo: &mut Echo, seq: &Sequencer, left: &mut [f32], right: &mut [f32], targets: &mut FilterTargets) {
    let settings = seq.song().echo;
    let seconds = Echo::seconds(settings, seq.bpm());
    echo.process(left, right, targets.echo.max(targets.param_echo), seconds, settings.feedback, targets.jump_echo);
    targets.jump_echo = false;
}

/// The synth and the master filters' targets: everything in the song, and no
/// metronome (also used by offline rendering, so exports never click).
pub(crate) struct SongSink<'a> {
    pub(crate) synth: &'a mut Synthesizer,
    pub(crate) filters: &'a mut FilterTargets,
}

impl MidiSink for SongSink<'_> {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8) {
        self.synth.note_on(channel as i32, key as i32, velocity as i32);
    }
    fn note_off(&mut self, channel: u8, key: u8) {
        self.synth.note_off(channel as i32, key as i32);
    }
    fn control_change(&mut self, channel: u8, controller: u8, value: u8) {
        self.synth.process_midi_message(channel as i32, 0xB0, controller as i32, value as i32);
    }
    fn program_change(&mut self, channel: u8, program: u8) {
        self.synth.process_midi_message(channel as i32, 0xC0, program as i32, 0);
    }
    fn master(&mut self, param: MasterParam, value: f32, jump: bool) {
        self.filters.set(param, value, jump);
    }
}

pub(crate) struct Deck {
    /// The host's number for the song loaded.
    pub(crate) song: u32,
    pub(crate) synth: Synthesizer,
    pub(crate) seq: Sequencer,
    /// Where the song's lanes and parameters put the filters now.
    pub(crate) targets: FilterTargets,
    filters: MasterFilters,
    echo: Echo,
    sample_rate: f32,
    fade: Fade,
    /// Making sound, or about to: an idle deck isn't rendered.
    sounding: bool,
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Deck {
    pub(crate) fn new(synth: Synthesizer, sample_rate: f32) -> Deck {
        Deck {
            song: 0,
            synth,
            seq: Sequencer::new(),
            targets: FilterTargets::default(),
            filters: MasterFilters::new(sample_rate),
            echo: Echo::new(sample_rate),
            sample_rate,
            fade: Fade::FULL,
            sounding: false,
            left: vec![0.0; SUB_BLOCK],
            right: vec![0.0; SUB_BLOCK],
        }
    }

    pub(crate) fn is_sounding(&self) -> bool {
        self.sounding
    }

    /// Fading or ringing out.
    pub(crate) fn is_leaving(&self) -> bool {
        self.fade.target == 0.0
    }

    /// Put a song on this (silent) deck and start it at `tick`, fading in
    /// over `fade` seconds (0: at full). Returns the old song and mix, to be
    /// dropped off the audio thread.
    pub(crate) fn start(&mut self, number: u32, song: Arc<CompiledSong>, mix: Arc<ResolvedMix>, tick: f64, fade: f32, parameters: &[f32; MAX_PARAMETERS]) -> (Arc<CompiledSong>, Arc<ResolvedMix>) {
        self.song = number;
        self.filters = MasterFilters::new(self.sample_rate);
        self.echo.reset();
        self.targets = FilterTargets { jump_lowpass: true, jump_highpass: true, jump_echo: true, ..FilterTargets::default() };
        let mut sink = SongSink { synth: &mut self.synth, filters: &mut self.targets };
        self.seq.seek(tick, &mut sink);
        let old = self.seq.set_song(song, mix, &mut sink);
        // The synth was reset: send everything, not only what differs.
        self.seq.resync(&mut sink);
        self.set_parameters(parameters);
        self.seq.play();
        self.fade = Fade::FULL;
        if fade > 0.0 {
            self.fade.position = 0.0;
            self.fade.to(1.0, fade);
        }
        self.sounding = true;
        old
    }

    /// Fade out over `fade` seconds, playing on; or (0) let the notes go now and ring out.
    pub(crate) fn leave(&mut self, fade: f32) {
        self.sounding = true;
        if fade > 0.0 {
            self.fade.to(0.0, fade);
        } else {
            self.seq.stop(&mut SongSink { synth: &mut self.synth, filters: &mut self.targets });
            self.fade.to(0.0, TAIL_SECONDS);
        }
    }

    /// Be silent within `HUSH_SECONDS`: the deck is needed.
    pub(crate) fn hush(&mut self) {
        self.fade.target = 0.0;
        self.fade.rate = self.fade.rate.max(1.0 / HUSH_SECONDS);
    }

    /// Back to full, if it was fading.
    pub(crate) fn restore(&mut self) {
        if self.fade.target != 1.0 || self.fade.position != 1.0 {
            self.fade.to(1.0, RESTORE_SECONDS);
        }
    }

    /// New parameter values, for the song's levels and its filters.
    pub(crate) fn set_parameters(&mut self, values: &[f32; MAX_PARAMETERS]) {
        self.seq.set_parameters(values, &mut SongSink { synth: &mut self.synth, filters: &mut self.targets });
        apply_filter_parameters(&self.seq, values, &mut self.targets);
    }

    /// Advance the song by `frames`, without the metronome.
    pub(crate) fn advance(&mut self, frames: usize) {
        self.seq.advance(frames, f64::from(self.sample_rate), &mut SongSink { synth: &mut self.synth, filters: &mut self.targets });
    }

    /// Render a block (at most `SUB_BLOCK` frames) and add it to the mix, at
    /// the song's master volume. Returns whether a fade-out ended: the deck
    /// is then silent, stopped and back at full gain.
    pub(crate) fn mix_into(&mut self, left: &mut [f32], right: &mut [f32]) -> bool {
        let n = left.len();
        let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
        self.synth.render(l, r);
        self.filters.process(l, r, &mut self.targets);
        apply_echo(&mut self.echo, &self.seq, l, r, &mut self.targets);
        let volume = self.seq.master();
        let from = self.fade.gain();
        self.fade.advance(n as f32 / self.sample_rate);
        // The gain ramps across the block, so a fade never steps.
        let step = (self.fade.gain() - from) / n as f32;
        for i in 0..n {
            let k = volume * (from + step * (i + 1) as f32);
            left[i] += l[i] * k;
            right[i] += r[i] * k;
        }
        if !self.fade.is_out() {
            return false;
        }
        let mut sink = SongSink { synth: &mut self.synth, filters: &mut self.targets };
        self.seq.stop(&mut sink);
        sink.synth.reset();
        self.seq.resync(&mut sink);
        self.echo.reset();
        self.fade = Fade::FULL;
        self.sounding = false;
        true
    }
}
