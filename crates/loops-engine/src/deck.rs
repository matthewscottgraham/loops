//! A deck: one song playing through its synths (one per bus) and its buses'
//! and master's own filters and echo, at a fading gain. The player has two, so one song (or section) can fade
//! into another: the incoming one starts on the idle deck while the other
//! fades out.
//!
//! Runs on the audio thread: nothing here allocates once a deck exists.

use std::sync::Arc;

use rustysynth::Synthesizer;

use crate::echo::Echo;
use crate::filter::{FilterTargets, MasterFilters};
use crate::model::{CompiledSong, EchoSettings, MasterParam, ResolvedMix, MAX_BUSES, MAX_PARAMETERS, NUM_CHANNELS};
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

/// One synth per bus (index 0: the main one, for tracks on no bus), and
/// effects for the master (index 0) and each bus: filters, an echo, and
/// where their lanes and parameters put them. A deck plays its song through
/// these; built off the audio thread, so nothing is allocated while playing.
pub struct Strips {
    synths: Vec<Synthesizer>,
    filters: Vec<MasterFilters>,
    echoes: Vec<Echo>,
    pub(crate) targets: [FilterTargets; MAX_BUSES + 1],
    /// The bus each channel plays on (0: none, the main synth).
    route: [u8; NUM_CHANNELS],
    sample_rate: f32,
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Strips {
    /// `synths`: the main one, then one per bus the deck can play (at most `MAX_BUSES`; extra ones are dropped).
    pub fn new(mut synths: Vec<Synthesizer>, sample_rate: f32) -> Strips {
        synths.truncate(MAX_BUSES + 1);
        let n = synths.len().max(1);
        Strips {
            filters: (0..n).map(|_| MasterFilters::new(sample_rate)).collect(),
            echoes: (0..n).map(|_| Echo::new(sample_rate)).collect(),
            synths,
            targets: [FilterTargets::default(); MAX_BUSES + 1],
            route: [0; NUM_CHANNELS],
            sample_rate,
            left: vec![0.0; SUB_BLOCK],
            right: vec![0.0; SUB_BLOCK],
        }
    }

    /// How many buses it can play (besides the main synth).
    pub fn buses(&self) -> usize {
        self.synths.len().saturating_sub(1)
    }

    /// The synth playing `channel`: its bus's, or the main one if this deck hasn't that bus.
    fn synth(&mut self, channel: u8) -> &mut Synthesizer {
        let bus = self.route.get(channel as usize).copied().unwrap_or(0) as usize;
        let i = if bus < self.synths.len() { bus } else { 0 };
        &mut self.synths[i]
    }

    /// Effects back to rest, jumping there, and echoes emptied (a new song).
    fn reset_effects(&mut self) {
        for f in &mut self.filters {
            *f = MasterFilters::new(self.sample_rate);
        }
        for e in &mut self.echoes {
            e.reset();
        }
        self.targets = [FilterTargets { jump_lowpass: true, jump_highpass: true, jump_echo: true, ..FilterTargets::default() }; MAX_BUSES + 1];
    }

    /// Every synth silent, at its defaults.
    fn reset_synths(&mut self) {
        for s in &mut self.synths {
            s.reset();
        }
    }

    /// Repeats still sounding on some echo.
    pub(crate) fn is_echoing(&self) -> bool {
        self.echoes.iter().any(Echo::is_active)
    }

    /// Where the song's parameters put every effect.
    fn apply_parameters(&mut self, song: &CompiledSong, values: &[f32; MAX_PARAMETERS]) {
        for (owner, targets) in self.targets.iter_mut().enumerate() {
            let owner = owner as u8;
            targets.set_from_parameters(
                song.effect_position(owner, MasterParam::Lowpass, values),
                song.effect_position(owner, MasterParam::Highpass, values),
                song.effect_position(owner, MasterParam::Echo, values),
            );
        }
    }

    /// Render a block (at most `SUB_BLOCK` frames) into `left`/`right`: the
    /// main synth, each bus in use through its effects at its volume, then
    /// the master's effects on the lot.
    fn render(&mut self, seq: &Sequencer, left: &mut [f32], right: &mut [f32]) {
        let n = left.len();
        self.synths[0].render(left, right);
        let bpm = seq.bpm();
        for bus in 1..self.synths.len() {
            let used = self.route.contains(&(bus as u8));
            if !used && !self.echoes[bus].is_active() {
                continue;
            }
            let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
            self.synths[bus].render(l, r);
            let targets = &mut self.targets[bus];
            self.filters[bus].process(l, r, targets);
            echo_block(&mut self.echoes[bus], seq.song().echo_for(bus as u8), bpm, l, r, targets);
            let gain = seq.bus_volume(bus as u8);
            for i in 0..n {
                left[i] += l[i] * gain;
                right[i] += r[i] * gain;
            }
        }
        let targets = &mut self.targets[0];
        self.filters[0].process(left, right, targets);
        echo_block(&mut self.echoes[0], seq.song().echo, bpm, left, right, targets);
    }
}

/// An echo on a block, timed for `bpm`, with the send its lane and parameters give.
fn echo_block(echo: &mut Echo, settings: EchoSettings, bpm: f64, left: &mut [f32], right: &mut [f32], targets: &mut FilterTargets) {
    echo.process(left, right, targets.echo.max(targets.param_echo), Echo::seconds(settings, bpm), settings.feedback, targets.jump_echo);
    targets.jump_echo = false;
}

/// Plays a song into a deck's synths and effects: everything in the song, and
/// no metronome (also used by offline rendering, so exports never click).
pub(crate) struct SongSink<'a> {
    pub(crate) strips: &'a mut Strips,
}

impl MidiSink for SongSink<'_> {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8) {
        self.strips.synth(channel).note_on(channel as i32, key as i32, velocity as i32);
    }
    fn note_off(&mut self, channel: u8, key: u8) {
        self.strips.synth(channel).note_off(channel as i32, key as i32);
    }
    fn control_change(&mut self, channel: u8, controller: u8, value: u8) {
        self.strips.synth(channel).process_midi_message(channel as i32, 0xB0, controller as i32, value as i32);
    }
    fn program_change(&mut self, channel: u8, program: u8) {
        self.strips.synth(channel).process_midi_message(channel as i32, 0xC0, program as i32, 0);
    }
    fn master(&mut self, owner: u8, param: MasterParam, value: f32, jump: bool) {
        if let Some(t) = self.strips.targets.get_mut(owner as usize) {
            t.set(param, value, jump);
        }
    }
    fn route(&mut self, route: &[u8; NUM_CHANNELS]) {
        if *route != self.strips.route {
            // Notes left on a synth that no longer plays their channel would hang.
            for s in &mut self.strips.synths {
                s.note_off_all(false);
            }
            self.strips.route = *route;
        }
    }
}

pub(crate) struct Deck {
    /// The host's number for the song loaded.
    pub(crate) song: u32,
    pub(crate) strips: Strips,
    pub(crate) seq: Sequencer,
    sample_rate: f32,
    fade: Fade,
    /// Making sound, or about to: an idle deck isn't rendered.
    sounding: bool,
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Deck {
    pub(crate) fn new(strips: Strips, sample_rate: f32) -> Deck {
        Deck {
            song: 0,
            strips,
            seq: Sequencer::new(),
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
        self.strips.reset_effects();
        let mut sink = SongSink { strips: &mut self.strips };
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
            self.seq.stop(&mut SongSink { strips: &mut self.strips });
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

    /// New parameter values, for the song's levels and its effects.
    pub(crate) fn set_parameters(&mut self, values: &[f32; MAX_PARAMETERS]) {
        self.seq.set_parameters(values, &mut SongSink { strips: &mut self.strips });
        let song = self.seq.song().clone();
        self.strips.apply_parameters(&song, values);
    }

    /// Advance the song by `frames`, without the metronome.
    pub(crate) fn advance(&mut self, frames: usize) {
        self.seq.advance(frames, f64::from(self.sample_rate), &mut SongSink { strips: &mut self.strips });
    }

    /// Let the song's notes go now, without a fade (an export's tail).
    pub(crate) fn release(&mut self) {
        self.seq.stop(&mut SongSink { strips: &mut self.strips });
    }

    /// Repeats still sounding on one of its echoes.
    pub(crate) fn is_echoing(&self) -> bool {
        self.strips.is_echoing()
    }

    /// Render a block (at most `SUB_BLOCK` frames) and add it to the mix, at
    /// the song's master volume. Returns whether a fade-out ended: the deck
    /// is then silent, stopped and back at full gain.
    pub(crate) fn mix_into(&mut self, left: &mut [f32], right: &mut [f32]) -> bool {
        let n = left.len();
        let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
        self.strips.render(&self.seq, l, r);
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
        self.seq.stop(&mut SongSink { strips: &mut self.strips });
        self.strips.reset_synths();
        self.strips.reset_effects();
        self.seq.resync(&mut SongSink { strips: &mut self.strips });
        self.fade = Fade::FULL;
        self.sounding = false;
        true
    }
}
