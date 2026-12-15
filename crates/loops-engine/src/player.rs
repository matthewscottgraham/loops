//! The live player: the synth, the song and audition sequencers, the
//! metronome click and the master bus, rendered on whatever thread the host
//! calls [`Player::render`] from (an audio device callback in the app, an
//! engine's audio thread in a game). Other threads drive it through a
//! [`Controller`]; it reports position and level through [`Shared`] atomics.
//!
//! Nothing here allocates, locks or blocks while rendering: commands arrive
//! on a channel, and old songs, mixes and synths go back on a bounded one to
//! be freed by the controller.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crossbeam_channel::{Receiver, Sender};
use rustysynth::Synthesizer;

use crate::filter::{FilterTargets, MasterFilters};
use crate::master::MasterBus;
use crate::metronome::{Click, MetronomeSettings};
use crate::model::{CompiledSong, JumpWhen, MasterParam, MixerModel, PlaybackModel, ResolvedMix, MAX_PARAMETERS};
use crate::sequencer::{Beat, MidiSink, Sequencer};

/// Frames rendered per sequencer step; bounds event timing jitter
/// (~1.3 ms at 48 kHz).
pub const SUB_BLOCK: usize = 64;
/// How long a parameter takes to glide all the way from 0 to 1, so a jump
/// in value never clicks or zippers.
pub const PARAMETER_GLIDE_SECONDS: f64 = 0.25;
/// The longest glide a host can ask for.
pub const MAX_GLIDE_SECONDS: f32 = 60.0;

/// Old songs/mixes/synths waiting to be freed off the audio thread.
const GARBAGE_CAPACITY: usize = 256;

pub enum Command {
    SetSong(Arc<CompiledSong>, Arc<ResolvedMix>),
    SetMix(Arc<ResolvedMix>),
    Play,
    Stop,
    Seek(f64),
    /// Go to a tick at the moment `JumpWhen` says (section changes).
    Jump(f64, JumpWhen),
    /// Loop a single clip from its start, pausing the song (the song keeps its position).
    AuditionStart(Arc<CompiledSong>, Arc<ResolvedMix>),
    /// Replace what's being auditioned without restarting it.
    AuditionUpdate(Arc<CompiledSong>, Arc<ResolvedMix>),
    AuditionStop,
    /// Play a note directly (piano-roll previews).
    NoteOn { channel: u8, key: u8, velocity: u8 },
    NoteOff { channel: u8, key: u8 },
    /// Swap in a synth built from another SoundFont (built off the audio thread).
    SetSynth(Box<Synthesizer>),
    /// Metronome on/off, click volume and count-in, applied at once.
    SetMetronome(MetronomeSettings),
    /// Glide a parameter (by index) to a value, 0–1, over some seconds
    /// (none: the short default glide).
    SetParameter(usize, f32, Option<f32>),
}

/// Old values handed back by the audio thread so they're freed elsewhere.
enum Garbage {
    Song(#[allow(dead_code)] Arc<CompiledSong>),
    Mix(#[allow(dead_code)] Arc<ResolvedMix>),
    Synth(#[allow(dead_code)] Box<Synthesizer>),
}

/// Values the player publishes for the host.
pub struct Shared {
    pub playing: AtomicBool,
    tick_bits: AtomicU64,
    pub auditioning: AtomicBool,
    audition_tick_bits: AtomicU64,
    /// Max absolute output sample since last read (f32 bits; positive
    /// floats order like their bit patterns, so `fetch_max` works).
    peak_bits: AtomicU32,
    /// Count-in beats still to play (0 when not counting in).
    count_in: AtomicU32,
    /// A requested jump waiting to happen: at this tick, to that one (NaN: none).
    pending_at_bits: AtomicU64,
    pending_to_bits: AtomicU64,
}

impl Shared {
    fn new() -> Shared {
        Shared {
            playing: AtomicBool::new(false),
            tick_bits: AtomicU64::new(0f64.to_bits()),
            auditioning: AtomicBool::new(false),
            audition_tick_bits: AtomicU64::new(0f64.to_bits()),
            peak_bits: AtomicU32::new(0),
            count_in: AtomicU32::new(0),
            pending_at_bits: AtomicU64::new(f64::NAN.to_bits()),
            pending_to_bits: AtomicU64::new(f64::NAN.to_bits()),
        }
    }

    /// The requested jump waiting to happen, if any: (at tick, to tick).
    pub fn pending_jump(&self) -> Option<(f64, f64)> {
        let at = f64::from_bits(self.pending_at_bits.load(Ordering::Relaxed));
        let to = f64::from_bits(self.pending_to_bits.load(Ordering::Relaxed));
        (!at.is_nan() && !to.is_nan()).then_some((at, to))
    }

    pub fn tick(&self) -> f64 {
        f64::from_bits(self.tick_bits.load(Ordering::Relaxed))
    }

    pub fn audition_tick(&self) -> f64 {
        f64::from_bits(self.audition_tick_bits.load(Ordering::Relaxed))
    }

    /// Count-in beats still to play, counting the one sounding now (0 when not counting in).
    pub fn count_in(&self) -> u32 {
        self.count_in.load(Ordering::Relaxed)
    }

    /// Peak output level since the last call, then reset.
    pub fn take_peak(&self) -> f32 {
        f32::from_bits(self.peak_bits.swap(0, Ordering::Relaxed))
    }
}

/// The player's end of a [`link`], handed to [`Player::new`] once the host
/// knows its sample rate and has a synth.
pub struct Endpoint {
    rx: Receiver<Command>,
    garbage_tx: Sender<Garbage>,
    shared: Arc<Shared>,
}

/// Drives a [`Player`] from any thread. Cheap to call; compiling songs
/// happens here, not on the audio thread.
pub struct Controller {
    tx: Sender<Command>,
    garbage_rx: Receiver<Garbage>,
    shared: Arc<Shared>,
    /// The song being played, to resolve mixer updates against.
    current: Mutex<Arc<CompiledSong>>,
}

/// A controller and the endpoint its player will listen on. Split so the
/// host can hand out the controller before the player exists (the app opens
/// its audio device on another thread).
pub fn link() -> (Controller, Endpoint) {
    let (tx, rx) = crossbeam_channel::unbounded::<Command>();
    // Bounded so the audio thread never allocates to send (an unbounded
    // channel grows in blocks). It's drained before every command; if a
    // backlog ever overflows it, the extra is simply freed where it is.
    let (garbage_tx, garbage_rx) = crossbeam_channel::bounded(GARBAGE_CAPACITY);
    let shared = Arc::new(Shared::new());
    let controller = Controller { tx, garbage_rx, shared: shared.clone(), current: Mutex::new(Arc::new(CompiledSong::empty())) };
    (controller, Endpoint { rx, garbage_tx, shared })
}

impl Controller {
    /// What the player publishes: position, level, play state.
    pub fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    pub fn send(&self, cmd: Command) {
        // Old songs/mixes come back from the audio thread to be freed here.
        while self.garbage_rx.try_recv().is_ok() {}
        let _ = self.tx.send(cmd);
    }

    /// Compile and swap in a whole new song (notes, tempo, loop, mix).
    pub fn set_playback_model(&self, model: &PlaybackModel) {
        let (song, mix) = CompiledSong::compile(model);
        let song = Arc::new(song);
        *self.current.lock().unwrap() = song.clone();
        self.send(Command::SetSong(song, Arc::new(mix)));
    }

    /// Start looping a single clip (sent as a one-track model with a loop region).
    pub fn audition_start(&self, model: &PlaybackModel) {
        let (song, mix) = CompiledSong::compile(model);
        self.send(Command::AuditionStart(Arc::new(song), Arc::new(mix)));
    }

    pub fn audition_update(&self, model: &PlaybackModel) {
        let (song, mix) = CompiledSong::compile(model);
        self.send(Command::AuditionUpdate(Arc::new(song), Arc::new(mix)));
    }

    /// Switch to another synth (another SoundFont) without stopping playback.
    pub fn set_synth(&self, synth: Synthesizer) {
        self.send(Command::SetSynth(Box::new(synth)));
    }

    /// Metronome on/off, click volume and count-in (the next Play counts in).
    pub fn set_metronome(&self, metronome: MetronomeSettings) {
        self.send(Command::SetMetronome(metronome.sanitized()));
    }

    /// Glide parameter `index` to `value` (0–1), over `seconds` (none or 0:
    /// the short default glide). Out-of-range indices are ignored.
    pub fn set_parameter(&self, index: usize, value: f32, seconds: Option<f32>) {
        if index < MAX_PARAMETERS && value.is_finite() {
            let seconds = seconds.filter(|s| s.is_finite() && *s > 0.0).map(|s| s.min(MAX_GLIDE_SECONDS));
            self.send(Command::SetParameter(index, value.clamp(0.0, 1.0), seconds));
        }
    }

    /// Fast path for fader/mute/solo changes: no recompilation.
    pub fn set_mixer(&self, mixer: &MixerModel) {
        let mix = self.current.lock().unwrap().resolve_mix(mixer);
        self.send(Command::SetMix(Arc::new(mix)));
    }
}

/// Where the song's parameters put the master filters.
pub(crate) fn apply_filter_parameters(seq: &Sequencer, values: &[f32; MAX_PARAMETERS], targets: &mut FilterTargets) {
    let song = seq.song();
    targets.set_from_parameters(song.filter_position(MasterParam::Lowpass, values), song.filter_position(MasterParam::Highpass, values));
}

/// What the player plays into: the song's sink, plus the click on the beats
/// the sequencers report (all beats when the metronome is on, the count-in's
/// either way).
struct LiveSink<'a> {
    song: SongSink<'a>,
    click: &'a mut Click,
    metronome: MetronomeSettings,
}

impl MidiSink for LiveSink<'_> {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8) {
        self.song.note_on(channel, key, velocity);
    }
    fn note_off(&mut self, channel: u8, key: u8) {
        self.song.note_off(channel, key);
    }
    fn control_change(&mut self, channel: u8, controller: u8, value: u8) {
        self.song.control_change(channel, controller, value);
    }
    fn program_change(&mut self, channel: u8, program: u8) {
        self.song.program_change(channel, program);
    }
    fn master(&mut self, param: MasterParam, value: f32, jump: bool) {
        self.song.master(param, value, jump);
    }
    fn beat(&mut self, beat: Beat) {
        if beat.count_in || self.metronome.enabled {
            self.click.trigger(beat.accent);
        }
    }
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

pub struct Player {
    synth: Synthesizer,
    /// The song.
    seq: Sequencer,
    /// Loops one clip while the song is paused.
    audition: Sequencer,
    rx: Receiver<Command>,
    garbage_tx: Sender<Garbage>,
    shared: Arc<Shared>,
    sample_rate: f64,
    left: Vec<f32>,
    right: Vec<f32>,
    click: Click,
    /// Where the song's master filter lanes put the filters now.
    targets: FilterTargets,
    /// The master filters, then master volume, make-up gain and limiter: the same as exports use.
    filters: MasterFilters,
    master: MasterBus,
    metronome: MetronomeSettings,
    click_left: Vec<f32>,
    click_right: Vec<f32>,
    /// Each parameter's value now, and where it's gliding to.
    param_now: [f32; MAX_PARAMETERS],
    param_target: [f32; MAX_PARAMETERS],
    /// How far each glides per second.
    param_rate: [f32; MAX_PARAMETERS],
    /// How many parameters have had a value: a new one starts at its value
    /// rather than gliding from 0.
    params_known: usize,
}

impl Player {
    /// A player rendering `synth` at `sample_rate`, listening on `endpoint`.
    pub fn new(endpoint: Endpoint, synth: Synthesizer, sample_rate: u32, metronome: MetronomeSettings) -> Player {
        let Endpoint { rx, garbage_tx, shared } = endpoint;
        Player {
            synth,
            seq: Sequencer::new(),
            audition: Sequencer::new(),
            rx,
            garbage_tx,
            shared,
            sample_rate: sample_rate as f64,
            left: vec![0.0; SUB_BLOCK],
            right: vec![0.0; SUB_BLOCK],
            click: Click::new(sample_rate as f32),
            targets: FilterTargets::default(),
            filters: MasterFilters::new(sample_rate as f32),
            master: MasterBus::new(sample_rate as f32),
            metronome: metronome.sanitized(),
            click_left: vec![0.0; SUB_BLOCK],
            click_right: vec![0.0; SUB_BLOCK],
            param_now: [0.0; MAX_PARAMETERS],
            param_target: [0.0; MAX_PARAMETERS],
            param_rate: [DEFAULT_RATE; MAX_PARAMETERS],
            params_known: 0,
        }
    }

    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.rx.try_recv() {
            let mut sink = SongSink { synth: &mut self.synth, filters: &mut self.targets };
            match cmd {
                Command::SetSong(song, mix) => {
                    // The song carries the values the host last set: glide to
                    // them, but start a parameter not seen before at its value.
                    for (i, &v) in song.parameter_values.iter().enumerate() {
                        // A long glide a signal started carries on to its target.
                        if self.param_target[i] != v {
                            self.param_rate[i] = DEFAULT_RATE;
                        }
                        self.param_target[i] = v;
                        if i >= self.params_known {
                            self.param_now[i] = v;
                        }
                    }
                    self.params_known = self.params_known.max(song.parameter_values.len());
                    let (old_song, old_mix) = self.seq.set_song(song, mix, &mut sink);
                    self.seq.set_parameters(&self.param_now, &mut sink);
                    apply_filter_parameters(&self.seq, &self.param_now, &mut self.targets);
                    let _ = self.garbage_tx.try_send(Garbage::Song(old_song));
                    let _ = self.garbage_tx.try_send(Garbage::Mix(old_mix));
                }
                Command::SetMix(mix) => {
                    let old = self.seq.set_mix(mix, &mut sink);
                    let _ = self.garbage_tx.try_send(Garbage::Mix(old));
                }
                Command::Play => {
                    if self.audition.is_playing() {
                        self.audition.stop(&mut sink);
                        self.seq.resync(&mut sink);
                    }
                    self.seq.play_with_count_in(self.metronome.count_in_bars);
                }
                Command::Stop => self.seq.stop(&mut sink),
                Command::Seek(tick) => self.seq.seek(tick, &mut sink),
                Command::Jump(tick, when) => self.seq.jump(tick, when, &mut sink),
                Command::AuditionStart(song, mix) => {
                    self.seq.stop(&mut sink);
                    let (old_song, old_mix) = self.audition.set_song(song, mix, &mut sink);
                    let _ = self.garbage_tx.try_send(Garbage::Song(old_song));
                    let _ = self.garbage_tx.try_send(Garbage::Mix(old_mix));
                    self.audition.seek(0.0, &mut sink);
                    self.audition.play();
                }
                Command::AuditionUpdate(song, mix) => {
                    let (old_song, old_mix) = self.audition.set_song(song, mix, &mut sink);
                    let _ = self.garbage_tx.try_send(Garbage::Song(old_song));
                    let _ = self.garbage_tx.try_send(Garbage::Mix(old_mix));
                }
                Command::AuditionStop => {
                    if self.audition.is_playing() {
                        self.audition.stop(&mut sink);
                        // The audition may have changed programs/CCs the song relies on.
                        self.seq.resync(&mut sink);
                    }
                }
                Command::SetSynth(mut synth) => {
                    // Swap through the box it came in, so nothing is allocated here.
                    std::mem::swap(&mut self.synth, &mut *synth);
                    let _ = self.garbage_tx.try_send(Garbage::Synth(synth));
                    // The new synth starts blank: restore instruments and mixer settings.
                    let mut sink = SongSink { synth: &mut self.synth, filters: &mut self.targets };
                    self.seq.resync(&mut sink);
                    if self.audition.is_playing() {
                        self.audition.resync(&mut sink);
                    }
                    continue;
                }
                Command::NoteOn { channel, key, velocity } => sink.note_on(channel, key, velocity),
                Command::NoteOff { channel, key } => sink.note_off(channel, key),
                Command::SetMetronome(m) => self.metronome = m,
                Command::SetParameter(i, v, seconds) => {
                    self.param_target[i] = v;
                    self.param_rate[i] = seconds.map_or(DEFAULT_RATE, |s| ((v - self.param_now[i]).abs() / s).max(f32::MIN_POSITIVE));
                    if i >= self.params_known {
                        self.param_now[i] = v;
                        self.params_known = i + 1;
                        self.seq.set_parameters(&self.param_now, &mut sink);
                        apply_filter_parameters(&self.seq, &self.param_now, &mut self.targets);
                    }
                }
            }
        }
    }

    /// Hand the parameters' values now to the sequencer and the filters.
    fn apply_parameters(&mut self) {
        let mut sink = SongSink { synth: &mut self.synth, filters: &mut self.targets };
        self.seq.set_parameters(&self.param_now, &mut sink);
        apply_filter_parameters(&self.seq, &self.param_now, &mut self.targets);
    }

    /// Move each parameter toward its target by `frames` worth of glide.
    /// Returns whether any moved.
    fn glide_parameters(&mut self, frames: usize) -> bool {
        let seconds = (frames as f64 / self.sample_rate) as f32;
        let mut moved = false;
        for ((now, &target), &rate) in self.param_now.iter_mut().zip(&self.param_target).zip(&self.param_rate).take(self.params_known) {
            if *now != target {
                let step = rate * seconds;
                *now = if (target - *now).abs() <= step { target } else { *now + step.copysign(target - *now) };
                moved = true;
            }
        }
        moved
    }

    /// Render `frames` stereo frames, handing each to `write(frame, left, right)`
    /// in order. Applies pending commands first, then publishes position and level.
    pub fn render(&mut self, frames: usize, mut write: impl FnMut(usize, f32, f32)) {
        self.handle_commands();
        let mut peak = 0f32;
        let mut done = 0;
        while done < frames {
            let n = (frames - done).min(SUB_BLOCK);
            if self.glide_parameters(n) {
                self.apply_parameters();
            }
            let gain = self.seq.master();
            let mut sink = LiveSink { song: SongSink { synth: &mut self.synth, filters: &mut self.targets }, click: &mut self.click, metronome: self.metronome };
            self.seq.advance(n, self.sample_rate, &mut sink);
            self.audition.advance(n, self.sample_rate, &mut sink);
            let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
            self.synth.render(l, r);
            self.filters.process(l, r, &mut self.targets);
            // The level meter reads what comes out of the limiter.
            peak = peak.max(self.master.process(l, r, gain));
            // The click, at its own volume and outside the level meter.
            let (cl, cr) = (&mut self.click_left[..n], &mut self.click_right[..n]);
            cl.fill(0.0);
            cr.fill(0.0);
            self.click.mix_into(cl, cr, self.metronome.volume);
            for i in 0..n {
                write(done + i, l[i] + cl[i], r[i] + cr[i]);
            }
            done += n;
        }
        self.shared.peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);
        self.shared.playing.store(self.seq.is_playing(), Ordering::Relaxed);
        self.shared.count_in.store(self.seq.count_in_beats(), Ordering::Relaxed);
        self.shared.tick_bits.store(self.seq.tick().to_bits(), Ordering::Relaxed);
        self.shared.auditioning.store(self.audition.is_playing(), Ordering::Relaxed);
        self.shared.audition_tick_bits.store(self.audition.tick().to_bits(), Ordering::Relaxed);
        let (at, to) = self.seq.pending_jump().unwrap_or((f64::NAN, f64::NAN));
        self.shared.pending_at_bits.store(at.to_bits(), Ordering::Relaxed);
        self.shared.pending_to_bits.store(to.to_bits(), Ordering::Relaxed);
    }
}

/// The default glide's speed: 0 to 1 in `PARAMETER_GLIDE_SECONDS`.
const DEFAULT_RATE: f32 = (1.0 / PARAMETER_GLIDE_SECONDS) as f32;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::*;
    use rustysynth::{SoundFont, SynthesizerSettings};
    use std::fs::File;
    use std::io::BufReader;

    fn synth(rate: u32) -> Synthesizer {
        let sf = Arc::new(SoundFont::new(&mut BufReader::new(File::open(crate::bundled_soundfont_path()).unwrap())).unwrap());
        Synthesizer::new(&sf, &SynthesizerSettings::new(rate as i32)).unwrap()
    }

    fn model() -> PlaybackModel {
        PlaybackModel {
            ppq: 960,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            meter_map: vec![],
            loop_region: None,
            end_tick: 3840,
            master_volume: 0.8,
            tracks: vec![TrackIn {
                channel: 0,
                program: 0,
                mix: TrackMix { volume: 0.8, pan: 0.0, mute: false, solo: false, reverb: 0.3, chorus: 0.0 },
                notes: (0..4).map(|i| NoteIn { tick: i * 960, duration: 480, pitch: 60, velocity: 100 }).collect(),
                controls: vec![],
            }],
            no_clicks: true,
            master_controls: vec![],
            sections: vec![],
            parameter_values: vec![],
            mappings: vec![],
        }
    }

    /// Without any audio device: a host pulling frames hears the song and
    /// sees the playhead move at the song's tempo.
    #[test]
    fn host_pulled_render_plays_the_song() {
        let rate = 48_000;
        let (controller, endpoint) = link();
        let mut player = Player::new(endpoint, synth(rate), rate, MetronomeSettings::default());
        controller.set_playback_model(&model());
        controller.send(Command::Play);
        let mut peak = 0f32;
        // Half a second, in uneven host blocks.
        for block in [480usize, 1000, 37, 22_483] {
            let mut next = 0;
            player.render(block, |i, l, r| {
                assert_eq!(i, next, "frames in order");
                next += 1;
                peak = peak.max(l.abs()).max(r.abs());
            });
            assert_eq!(next, block, "every frame written");
        }
        assert!(peak > 0.01, "audible: {peak}");
        let shared = controller.shared();
        assert!(shared.playing.load(Ordering::Relaxed));
        // 120 bpm at 960 ppq is 1920 ticks a second.
        let tick = shared.tick();
        assert!((tick - 960.0).abs() < 2.0, "tick {tick}");
        assert!(shared.take_peak() > 0.01);
    }

    /// A parameter glides to a new value over `PARAMETER_GLIDE_SECONDS`, and a
    /// new song keeps the value it's gliding to.
    #[test]
    fn parameters_glide() {
        let rate = 44_100;
        let (controller, endpoint) = link();
        let mut player = Player::new(endpoint, synth(rate), rate, MetronomeSettings::default());
        let mut m = model();
        m.parameter_values = vec![1.0];
        m.mappings = vec![MappingIn { parameter: 0, target: ParamTarget::MasterVolume, curve: vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 1.0, y: 1.0 }] }];
        controller.set_playback_model(&m);
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(player.param_now[0], 1.0, "a new parameter starts at its value");
        controller.set_parameter(0, 0.0, None);
        let half = (rate as f64 * PARAMETER_GLIDE_SECONDS / 2.0) as usize;
        player.render(half, |_, _, _| {});
        assert!((player.param_now[0] - 0.5).abs() < 0.01, "{}", player.param_now[0]);
        assert!((player.seq.master() - 0.8 * player.param_now[0]).abs() < 1e-6);
        player.render(half + SUB_BLOCK, |_, _, _| {});
        assert_eq!(player.param_now[0], 0.0);
        controller.set_parameter(0, 1.0, None);
        controller.set_parameter(MAX_PARAMETERS, 1.0, None);
        m.parameter_values = vec![1.0];
        controller.set_playback_model(&m);
        player.render(SUB_BLOCK, |_, _, _| {});
        assert!(player.param_now[0] > 0.0 && player.param_now[0] < 0.1, "glides on after a new song: {}", player.param_now[0]);
    }

    /// A glide with its own time takes that long, whatever the distance.
    #[test]
    fn a_parameter_glides_over_the_time_asked() {
        let rate = 44_100;
        let (controller, endpoint) = link();
        let mut player = Player::new(endpoint, synth(rate), rate, MetronomeSettings::default());
        let mut m = model();
        m.parameter_values = vec![0.0];
        controller.set_playback_model(&m);
        player.render(SUB_BLOCK, |_, _, _| {});
        controller.set_parameter(0, 0.5, Some(2.0));
        player.render(rate as usize, |_, _, _| {});
        assert!((player.param_now[0] - 0.25).abs() < 0.01, "halfway after a second: {}", player.param_now[0]);
        player.render(rate as usize + SUB_BLOCK, |_, _, _| {});
        assert_eq!(player.param_now[0], 0.5);
        // A new song sent with the same value doesn't cut a glide short.
        controller.set_parameter(0, 1.0, Some(2.0));
        player.render(rate as usize / 2, |_, _, _| {});
        m.parameter_values = vec![1.0];
        controller.set_playback_model(&m);
        player.render(rate as usize / 2, |_, _, _| {});
        assert!((player.param_now[0] - 0.75).abs() < 0.01, "{}", player.param_now[0]);
    }

    /// A requested jump is published until it happens.
    #[test]
    fn a_waiting_jump_is_published() {
        let rate = 44_100;
        let (controller, endpoint) = link();
        let mut player = Player::new(endpoint, synth(rate), rate, MetronomeSettings::default());
        controller.set_playback_model(&model());
        controller.send(Command::Play);
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), None);
        controller.send(Command::Jump(0.0, JumpWhen::Bar));
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), Some((3840.0, 0.0)));
        player.render(rate as usize * 2, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), None);
    }
}

