//! The live player: two decks (one song fading into another), a third for
//! stingers, the audition
//! sequencer, the metronome click and the master bus, rendered on whatever thread the host
//! calls [`Player::render`] from (an audio device callback in the app, an
//! engine's audio thread in a game). Other threads drive it through a
//! [`Controller`]; it reports position and level through [`Shared`] atomics.
//!
//! Nothing here allocates, locks or blocks while rendering: commands arrive
//! on a channel, and old songs, mixes and synths go back on a bounded one to
//! be freed by the controller. Parameters have slots of their own, so a host
//! can set them as often as it likes.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use crossbeam_channel::{Receiver, Sender, TrySendError};
use rustysynth::{SoundFont, Synthesizer, SynthesizerError, SynthesizerSettings};

use crate::deck::{Deck, SongSink, Strips, HUSH_SECONDS};
use crate::master::MasterBus;
use crate::metronome::{Click, MetronomeSettings};
use crate::model::{CompiledSong, JumpWhen, MasterParam, MixerModel, PlaybackModel, ResolvedMix, MAX_BUSES, MAX_PARAMETERS, NUM_CHANNELS};
use crate::sequencer::{Beat, Lead, MidiSink, Sequencer};
use crate::stinger::{Stinger, StingerCue, StingerState};

/// Frames rendered per sequencer step; bounds event timing jitter
/// (~1.3 ms at 48 kHz).
pub const SUB_BLOCK: usize = 64;
/// How long a parameter takes to glide all the way from 0 to 1, so a jump
/// in value never clicks or zippers.
pub const PARAMETER_GLIDE_SECONDS: f64 = 0.25;
/// The longest glide a host can ask for.
pub const MAX_GLIDE_SECONDS: f32 = 60.0;
/// The longest fade a host can ask for.
pub const MAX_FADE_SECONDS: f32 = 60.0;

/// Old songs/mixes/synths waiting to be freed off the audio thread.
const GARBAGE_CAPACITY: usize = 256;

/// The synths and effects for the two decks and the stinger.
pub type Synths = [Strips; 3];

/// Synths for each deck, sharing `soundfont`: a main one and one for each of
/// `buses` (at most `MAX_BUSES`). Songs' tracks on buses past that play on
/// the main one, without the bus's effects. Each costs memory (a synth and a
/// few seconds of echo), and CPU only while a song uses it.
pub fn synths(soundfont: &Arc<SoundFont>, sample_rate: u32, buses: usize) -> Result<Synths, SynthesizerError> {
    let settings = SynthesizerSettings::new(sample_rate as i32);
    let strips = || -> Result<Strips, SynthesizerError> {
        let synths = (0..=buses.min(MAX_BUSES)).map(|_| Synthesizer::new(soundfont, &settings)).collect::<Result<Vec<_>, _>>()?;
        Ok(Strips::new(synths, sample_rate as f32))
    };
    Ok([strips()?, strips()?, strips()?])
}

/// A song waiting to start on the idle deck.
pub struct Cue {
    /// The host's number for it (see [`Controller::set_playback_model`]).
    number: u32,
    song: Arc<CompiledSong>,
    mix: Arc<ResolvedMix>,
    /// Where in it to start.
    tick: f64,
    when: JumpWhen,
    /// Seconds both songs take to cross over (0: a cut).
    fade: f32,
}

/// A cue and the tick of the song playing at which it starts.
struct Waiting {
    cue: Cue,
    at: f64,
    /// The moment has come; it's only waiting for the idle deck to fall silent.
    due: bool,
}

pub enum Command {
    /// A song, by the host's number: new notes for the one playing, or another in its place.
    SetSong(u32, Arc<CompiledSong>, Arc<ResolvedMix>),
    SetMix(u32, Arc<ResolvedMix>),
    /// Start a song at the moment its cue says, fading from the one playing.
    PlaySong(Cue),
    /// Play a short song once over the music.
    PlayStinger(StingerCue),
    Play,
    Stop,
    /// Fade the song playing out over some seconds, then stop.
    FadeOut(f32),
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
    /// Swap in synths built from another SoundFont (built off the audio thread).
    SetSynths(Box<Synths>),
    /// Metronome on/off, click volume and count-in, applied at once.
    SetMetronome(MetronomeSettings),
    /// Go to a place in a song, if music is playing: by a jump when it's the
    /// song playing and there's no fade, otherwise as [`Command::PlaySong`].
    GoTo(Cue),
    /// Report back ([`PlayerEvent::Reached`]) once everything sent before this has been done.
    Report(u32),
}

/// Something the player did, for hosts that asked ([`link_bounded`]). Songs
/// are the host's numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayerEvent {
    SongStarted { song: u32 },
    /// It finished, faded out, was stopped or made way for another.
    SongEnded { song: u32 },
    /// Playback entered a section (by index), also each time it loops.
    SectionStarted { song: u32, section: usize },
    /// Bars and beats count from 1.
    Beat { song: u32, bar: u32, beat: u32 },
    /// The answer to a [`Command::Report`].
    Reached(u32),
}

/// A song ready to play, compiled ahead so that starting it costs nothing.
#[derive(Clone)]
pub struct PreparedSong {
    song: Arc<CompiledSong>,
    mix: Arc<ResolvedMix>,
}

impl PreparedSong {
    pub fn new(model: &PlaybackModel) -> PreparedSong {
        let (song, mix) = CompiledSong::compile(model);
        PreparedSong { song: Arc::new(song), mix: Arc::new(mix) }
    }

    pub fn song(&self) -> &CompiledSong {
        &self.song
    }
}

/// A song ready to play once over the music (see [`Controller::play_stinger`]).
#[derive(Clone)]
pub struct PreparedStinger {
    song: PreparedSong,
    lead: Lead,
}

impl PreparedStinger {
    /// `hit` is the tick that lands on the moment asked for. None if the song is empty.
    pub fn new(mut model: PlaybackModel, hit: f64, own_tempo: bool) -> Option<PreparedStinger> {
        if model.end_tick == 0 {
            return None;
        }
        // Once through, whatever the song does on its own.
        model.loop_region = None;
        model.sections.clear();
        let prepared = PreparedSong::new(&model);
        let song = &prepared.song;
        let hit = if hit.is_finite() { hit.clamp(0.0, song.end_tick as f64) } else { 0.0 };
        let lead = if own_tempo { Lead::Seconds(song.seconds_at(hit)) } else { Lead::Beats(hit / song.ppq) };
        Some(PreparedStinger { song: prepared, lead })
    }
}

/// Old values handed back by the audio thread so they're freed elsewhere.
enum Garbage {
    Song(#[allow(dead_code)] Arc<CompiledSong>),
    Mix(#[allow(dead_code)] Arc<ResolvedMix>),
    Synths(#[allow(dead_code)] Box<Synths>),
}

/// Values the player publishes for the host.
pub struct Shared {
    pub playing: AtomicBool,
    tick_bits: AtomicU64,
    /// The tempo at the tick, with the parameters driving it (f32 bits).
    bpm_bits: AtomicU32,
    pub auditioning: AtomicBool,
    audition_tick_bits: AtomicU64,
    /// Max absolute output sample since last read (f32 bits; positive
    /// floats order like their bit patterns, so `fetch_max` works).
    peak_bits: AtomicU32,
    /// Count-in beats still to play (0 when not counting in).
    count_in: AtomicU32,
    /// The number of the song playing.
    song: AtomicU32,
    /// The number of the song waiting to start (0: none).
    pending_song: AtomicU32,
    /// A `StingerState`.
    stinger: AtomicU8,
    /// A requested jump waiting to happen: at this tick, to that one (NaN: none).
    pending_at_bits: AtomicU64,
    pending_to_bits: AtomicU64,
    parameters: ParameterSlots,
}

/// Values a host has set that the player hasn't picked up yet. Setting one
/// again replaces it, so they never queue up.
struct ParameterSlots {
    /// One bit per parameter set since the player last looked.
    set: AtomicU64,
    /// The value's bits, then those of the glide's seconds (0: the short default).
    slots: [AtomicU64; MAX_PARAMETERS],
}

const _: () = assert!(MAX_PARAMETERS <= 64, "one bit each");

impl ParameterSlots {
    fn new() -> ParameterSlots {
        ParameterSlots { set: AtomicU64::new(0), slots: [const { AtomicU64::new(0) }; MAX_PARAMETERS] }
    }

    fn put(&self, index: usize, value: f32, seconds: f32) {
        self.slots[index].store(u64::from(value.to_bits()) << 32 | u64::from(seconds.to_bits()), Ordering::Relaxed);
        self.set.fetch_or(1 << index, Ordering::Release);
    }

    /// Hand each one set since the last call to `f(index, value, seconds)`.
    fn take(&self, mut f: impl FnMut(usize, f32, f32)) {
        let mut set = self.set.swap(0, Ordering::Acquire);
        while set != 0 {
            let i = set.trailing_zeros() as usize;
            set &= set - 1;
            let bits = self.slots[i].load(Ordering::Relaxed);
            f(i, f32::from_bits((bits >> 32) as u32), f32::from_bits(bits as u32));
        }
    }
}

impl Shared {
    fn new() -> Shared {
        Shared {
            playing: AtomicBool::new(false),
            tick_bits: AtomicU64::new(0f64.to_bits()),
            bpm_bits: AtomicU32::new(120f32.to_bits()),
            auditioning: AtomicBool::new(false),
            audition_tick_bits: AtomicU64::new(0f64.to_bits()),
            peak_bits: AtomicU32::new(0),
            count_in: AtomicU32::new(0),
            song: AtomicU32::new(0),
            pending_song: AtomicU32::new(0),
            stinger: AtomicU8::new(0),
            pending_at_bits: AtomicU64::new(f64::NAN.to_bits()),
            pending_to_bits: AtomicU64::new(f64::NAN.to_bits()),
            parameters: ParameterSlots::new(),
        }
    }

    /// The number of the song playing. Read it before [`Shared::tick`]: the
    /// tick is then never an older song's.
    pub fn song(&self) -> u32 {
        self.song.load(Ordering::Acquire)
    }

    /// The number of the song waiting to start, if any; `pending_jump` has
    /// when, and where in that song.
    pub fn pending_song(&self) -> Option<u32> {
        Some(self.pending_song.load(Ordering::Relaxed)).filter(|&n| n != 0)
    }

    /// Whether a stinger is waiting or playing.
    pub fn stinger(&self) -> StingerState {
        match self.stinger.load(Ordering::Relaxed) {
            1 => StingerState::Waiting,
            2 => StingerState::Playing,
            _ => StingerState::None,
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

    /// The song's tempo now, with the parameters driving it.
    pub fn bpm(&self) -> f32 {
        f32::from_bits(self.bpm_bits.load(Ordering::Relaxed))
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
    events: Option<EventQueue>,
}

/// Events on their way to the host. If it doesn't collect them, old ones make way.
#[derive(Clone)]
struct EventQueue {
    tx: Sender<PlayerEvent>,
    rx: Receiver<PlayerEvent>,
}

impl EventQueue {
    fn push(&self, event: PlayerEvent) {
        if self.tx.try_send(event).is_err() {
            let _ = self.rx.try_recv();
            let _ = self.tx.try_send(event);
        }
    }
}

/// Drives a [`Player`] from any thread. Cheap to call; compiling songs
/// happens here, not on the audio thread.
pub struct Controller {
    tx: Sender<Command>,
    /// With a bounded queue, to drop the oldest command when it's full.
    overflow: Option<Receiver<Command>>,
    events: Option<EventQueue>,
    garbage_rx: Receiver<Garbage>,
    shared: Arc<Shared>,
    /// The songs the player has, by number, to resolve mixer updates against.
    songs: Mutex<Vec<(u32, Arc<CompiledSong>)>>,
}

/// A controller and the endpoint its player will listen on. Split so the
/// host can hand out the controller before the player exists (the app opens
/// its audio device on another thread).
pub fn link() -> (Controller, Endpoint) {
    link_with(crossbeam_channel::unbounded(), None, None)
}

/// A link for games: nothing is allocated or freed on the player's side, up
/// to `commands` wait while it isn't rendering (then the oldest go), and
/// the last `events` are kept for [`Controller::poll_event`].
pub fn link_bounded(commands: usize, events: usize) -> (Controller, Endpoint) {
    let channel = crossbeam_channel::bounded(commands.max(1));
    let overflow = channel.1.clone();
    let (tx, rx) = crossbeam_channel::bounded(events.max(1));
    link_with(channel, Some(overflow), Some(EventQueue { tx, rx }))
}

fn link_with((tx, rx): (Sender<Command>, Receiver<Command>), overflow: Option<Receiver<Command>>, events: Option<EventQueue>) -> (Controller, Endpoint) {
    // Bounded so the audio thread never allocates to send (an unbounded
    // channel grows in blocks). It's drained before every command; if a
    // backlog ever overflows it, the extra is simply freed where it is.
    let (garbage_tx, garbage_rx) = crossbeam_channel::bounded(GARBAGE_CAPACITY);
    let shared = Arc::new(Shared::new());
    let controller = Controller { tx, overflow, events: events.clone(), garbage_rx, shared: shared.clone(), songs: Mutex::new(Vec::new()) };
    (controller, Endpoint { rx, garbage_tx, shared, events })
}

impl Controller {
    /// What the player publishes: position, level, play state.
    pub fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    pub fn send(&self, cmd: Command) {
        // Old songs/mixes come back from the audio thread to be freed here.
        while self.garbage_rx.try_recv().is_ok() {}
        let Some(overflow) = &self.overflow else {
            let _ = self.tx.send(cmd);
            return;
        };
        let mut cmd = cmd;
        while let Err(TrySendError::Full(back)) = self.tx.try_send(cmd) {
            drop(overflow.try_recv());
            cmd = back;
        }
    }

    /// The next thing the player did, if any (only with [`link_bounded`]).
    pub fn poll_event(&self) -> Option<PlayerEvent> {
        self.events.as_ref()?.rx.try_recv().ok()
    }

    /// Compile a song and remember it under `number`, forgetting the ones the player is done with.
    fn compile(&self, number: u32, model: &PlaybackModel) -> (Arc<CompiledSong>, Arc<ResolvedMix>) {
        let (song, mix) = CompiledSong::compile(model);
        let song = Arc::new(song);
        let mut songs = self.songs.lock().unwrap();
        songs.retain(|(n, s)| *n != number && Arc::strong_count(s) > 1);
        songs.push((number, song.clone()));
        (song, Arc::new(mix))
    }

    /// Compile and swap in a song (notes, tempo, loop, mix). `number` is the
    /// host's for this load of it: the same number updates the song playing
    /// (or waiting to), a higher one replaces it. Updates to a song that has
    /// since made way for another are ignored, so numbers only go up.
    pub fn set_playback_model(&self, model: &PlaybackModel, number: u32) {
        let (song, mix) = self.compile(number, model);
        self.send(Command::SetSong(number, song, mix));
    }

    /// Start a song from `tick` at the moment `when` says, crossing over from
    /// the one playing in `fade` seconds (0: a cut). Stopped, it starts at
    /// once. `number` must be new (see [`Controller::set_playback_model`]).
    pub fn play_song(&self, model: &PlaybackModel, number: u32, tick: f64, when: JumpWhen, fade: f32) {
        let (song, mix) = self.compile(number, model);
        self.play_prepared(&PreparedSong { song, mix }, number, tick, when, fade);
    }

    /// [`Controller::play_song`] for one compiled ahead.
    pub fn play_prepared(&self, song: &PreparedSong, number: u32, tick: f64, when: JumpWhen, fade: f32) {
        self.send(Command::PlaySong(new_cue(song, number, tick, when, fade)));
    }

    /// Go to `tick` of a song if music is playing; stopped, nothing happens.
    /// In the song playing (the same prepared one) with no fade it's a jump,
    /// and `number` isn't used.
    pub fn go_to(&self, song: &PreparedSong, number: u32, tick: f64, when: JumpWhen, fade: f32) {
        self.send(Command::GoTo(new_cue(song, number, tick, when, fade)));
    }

    /// Play a song once over the music, so that its tick `hit` lands on the
    /// `when` point. If there's no time for what comes before the hit, it
    /// lands on the next one. It follows the music's tempo unless
    /// `own_tempo`. The music goes to `duck_to` (0–1) of its level meanwhile.
    /// `Now`, or with nothing playing, it starts at once.
    pub fn play_stinger(&self, model: PlaybackModel, hit: f64, when: JumpWhen, duck_to: f32, own_tempo: bool) {
        if let Some(stinger) = PreparedStinger::new(model, hit, own_tempo) {
            self.play_prepared_stinger(&stinger, when, duck_to);
        }
    }

    pub fn play_prepared_stinger(&self, stinger: &PreparedStinger, when: JumpWhen, duck_to: f32) {
        let PreparedSong { song, mix } = stinger.song.clone();
        let duck_to = if duck_to.is_finite() { duck_to.clamp(0.0, 1.0) } else { 1.0 };
        self.send(Command::PlayStinger(StingerCue { song, mix, when, lead: stinger.lead, duck_to }));
    }

    /// Stop after fading out over `seconds` (0: at once, with any stinger).
    pub fn stop(&self, seconds: f32) {
        let fade = clean_fade(seconds);
        self.send(if fade > 0.0 { Command::FadeOut(fade) } else { Command::Stop });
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

    /// Switch to other synths (another SoundFont) without stopping playback.
    pub fn set_synths(&self, synths: Synths) {
        self.send(Command::SetSynths(Box::new(synths)));
    }

    /// Metronome on/off, click volume and count-in (the next Play counts in).
    pub fn set_metronome(&self, metronome: MetronomeSettings) {
        self.send(Command::SetMetronome(metronome.sanitized()));
    }

    /// Glide parameter `index` to `value` (0–1), over `seconds` (none or 0:
    /// the short default glide). Out-of-range indices are ignored.
    pub fn set_parameter(&self, index: usize, value: f32, seconds: Option<f32>) {
        if index < MAX_PARAMETERS && value.is_finite() {
            let seconds = seconds.filter(|s| s.is_finite() && *s > 0.0).map_or(0.0, |s| s.min(MAX_GLIDE_SECONDS));
            self.shared.parameters.put(index, value.clamp(0.0, 1.0), seconds);
        }
    }

    /// Fast path for fader/mute/solo changes: no recompilation.
    pub fn set_mixer(&self, mixer: &MixerModel, number: u32) {
        let mix = self.songs.lock().unwrap().iter().find(|(n, _)| *n == number).map(|(_, song)| song.resolve_mix(mixer));
        if let Some(mix) = mix {
            self.send(Command::SetMix(number, Arc::new(mix)));
        }
    }
}

fn new_cue(song: &PreparedSong, number: u32, tick: f64, when: JumpWhen, fade: f32) -> Cue {
    let PreparedSong { song, mix } = song.clone();
    Cue { number, song, mix, tick: if tick.is_finite() { tick.max(0.0) } else { 0.0 }, when, fade: clean_fade(fade) }
}

/// A fade time in range (anything odd: a cut).
fn clean_fade(seconds: f32) -> f32 {
    if seconds.is_finite() { seconds.clamp(0.0, MAX_FADE_SECONDS) } else { 0.0 }
}

/// What the player plays into: the song's sink, plus the click on the beats
/// the sequencers report (all beats when the metronome is on, the count-in's
/// either way).
struct LiveSink<'a> {
    song: SongSink<'a>,
    click: &'a mut Click,
    metronome: MetronomeSettings,
    /// The song's number, and where to report what it does.
    number: u32,
    events: Option<&'a EventQueue>,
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
    fn master(&mut self, owner: u8, param: MasterParam, value: f32, jump: bool) {
        self.song.master(owner, param, value, jump);
    }
    fn route(&mut self, route: &[u8; NUM_CHANNELS]) {
        self.song.route(route);
    }
    fn beat(&mut self, beat: Beat) {
        if beat.count_in || self.metronome.enabled {
            self.click.trigger(beat.accent);
        }
    }
    fn song_beat(&mut self, bar: u32, beat: u32) {
        if let Some(events) = self.events {
            events.push(PlayerEvent::Beat { song: self.number, bar, beat });
        }
    }
    fn section(&mut self, section: usize) {
        if let Some(events) = self.events {
            events.push(PlayerEvent::SectionStarted { song: self.number, section });
        }
    }
}

pub struct Player {
    decks: [Deck; 2],
    /// The deck with the song the host sees playing; the other is idle or fading out.
    front: usize,
    /// The short song playing over the music, or waiting to.
    stinger: Stinger,
    /// The next song, waiting for its moment.
    waiting: Option<Waiting>,
    /// Loops one clip on the front deck while the song is paused.
    audition: Sequencer,
    rx: Receiver<Command>,
    garbage_tx: Sender<Garbage>,
    shared: Arc<Shared>,
    events: Option<EventQueue>,
    /// The song last reported as playing.
    reported: Option<u32>,
    sample_rate: f64,
    left: Vec<f32>,
    right: Vec<f32>,
    click: Click,
    /// Make-up gain and limiter, after the decks are mixed: the same as exports use.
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
    /// A player rendering with `synths` at `sample_rate`, listening on `endpoint`.
    pub fn new(endpoint: Endpoint, synths: Synths, sample_rate: u32, metronome: MetronomeSettings) -> Player {
        let Endpoint { rx, garbage_tx, shared, events } = endpoint;
        let [a, b, over] = synths;
        Player {
            decks: [Deck::new(a, sample_rate as f32), Deck::new(b, sample_rate as f32)],
            stinger: Stinger::new(over, sample_rate as f32),
            front: 0,
            waiting: None,
            audition: Sequencer::new(),
            rx,
            garbage_tx,
            shared,
            events,
            reported: None,
            sample_rate: sample_rate as f64,
            left: vec![0.0; SUB_BLOCK],
            right: vec![0.0; SUB_BLOCK],
            click: Click::new(sample_rate as f32),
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

    /// Start the parameters at `values`, rather than where the first song puts them.
    pub fn start_parameters(&mut self, values: &[f32]) {
        self.adopt_parameters(values);
        self.apply_parameters();
    }

    /// Hand an old song and mix back to be freed off the audio thread.
    fn discard(&self, (song, mix): (Arc<CompiledSong>, Arc<ResolvedMix>)) {
        let _ = self.garbage_tx.try_send(Garbage::Song(song));
        let _ = self.garbage_tx.try_send(Garbage::Mix(mix));
    }

    /// Forget the song waiting to start, if any.
    fn drop_waiting(&mut self) {
        if let Some(w) = self.waiting.take() {
            self.discard((w.cue.song, w.cue.mix));
        }
    }

    /// A song carries the parameter values the host last set: glide to them,
    /// but start a parameter not seen before at its value.
    fn adopt_parameters(&mut self, values: &[f32]) {
        for (i, &v) in values.iter().enumerate().take(MAX_PARAMETERS) {
            // A long glide a signal started carries on to its target.
            if self.param_target[i] != v {
                self.param_rate[i] = DEFAULT_RATE;
            }
            self.param_target[i] = v;
            if i >= self.params_known {
                self.param_now[i] = v;
            }
        }
        self.params_known = self.params_known.max(values.len().min(MAX_PARAMETERS));
    }

    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.rx.try_recv() {
            self.handle(cmd);
        }
        // After the songs: one may carry an older value of the same parameter.
        let shared = self.shared.clone();
        shared.parameters.take(|i, value, seconds| self.set_parameter(i, value, seconds));
    }

    fn set_parameter(&mut self, i: usize, value: f32, seconds: f32) {
        self.param_target[i] = value;
        self.param_rate[i] = if seconds > 0.0 { ((value - self.param_now[i]).abs() / seconds).max(f32::MIN_POSITIVE) } else { DEFAULT_RATE };
        if i >= self.params_known {
            self.param_now[i] = value;
            self.params_known = i + 1;
            self.apply_parameters();
        }
    }

    fn handle(&mut self, cmd: Command) {
        // Songs first: they may go to the front deck or to the one waiting.
        let cmd = match cmd {
            Command::SetSong(number, song, mix) => {
                self.adopt_parameters(&song.parameter_values);
                return self.set_song(number, song, mix);
            }
            Command::SetMix(number, mix) => return self.set_mix(number, mix),
            Command::PlaySong(cue) => {
                self.adopt_parameters(&cue.song.parameter_values);
                return self.cue(cue);
            }
            Command::GoTo(cue) => return self.go_to(cue),
            Command::Report(id) => {
                if let Some(events) = &self.events {
                    events.push(PlayerEvent::Reached(id));
                }
                return;
            }
            // A song about to start, with nothing playing: start it there instead.
            Command::Seek(tick) | Command::Jump(tick, _) if self.is_starting() => {
                if let Some(w) = &mut self.waiting {
                    w.cue.tick = tick.max(0.0);
                }
                return;
            }
            Command::PlayStinger(cue) => {
                self.adopt_parameters(&cue.song.parameter_values);
                if let Some(old) = self.stinger.cue(cue) {
                    self.discard(old);
                }
                return;
            }
            Command::Stop | Command::FadeOut(_) | Command::Seek(_) | Command::Jump(..) | Command::AuditionStart(..) => {
                self.drop_waiting();
                // With no music to fade, fading out is stopping.
                let alone = !self.decks[self.front].seq.is_playing();
                if (matches!(cmd, Command::Stop | Command::AuditionStart(..)) || alone && matches!(cmd, Command::FadeOut(_)))
                    && let Some(old) = self.stinger.stop()
                {
                    self.discard(old);
                }
                cmd
            }
            cmd => cmd,
        };
        let deck = &mut self.decks[self.front];
        let mut sink = SongSink { strips: &mut deck.strips };
        match cmd {
            Command::SetSong(..) | Command::SetMix(..) | Command::PlaySong(_) | Command::PlayStinger(_) | Command::GoTo(_) | Command::Report(_) => {}
            Command::Play => {
                if self.audition.is_playing() {
                    self.audition.stop(&mut sink);
                    deck.seq.resync(&mut sink);
                }
                deck.seq.play_with_count_in(self.metronome.count_in_bars);
                deck.restore();
            }
            Command::Stop => {
                deck.seq.stop(&mut sink);
                deck.restore();
                let back = &mut self.decks[1 - self.front];
                if back.is_sounding() {
                    back.leave(0.0);
                }
            }
            Command::FadeOut(seconds) => {
                deck.seq.cancel_jump();
                if deck.seq.is_playing() {
                    deck.leave(seconds);
                }
            }
            Command::Seek(tick) => deck.seq.seek(tick, &mut sink),
            Command::Jump(tick, when) => deck.seq.jump(tick, when, &mut sink),
            Command::AuditionStart(song, mix) => {
                deck.seq.stop(&mut sink);
                let old = self.audition.set_song(song, mix, &mut sink);
                self.audition.seek(0.0, &mut sink);
                self.audition.play();
                deck.restore();
                let back = &mut self.decks[1 - self.front];
                if back.is_sounding() {
                    back.hush();
                }
                self.discard(old);
            }
            Command::AuditionUpdate(song, mix) => {
                let old = self.audition.set_song(song, mix, &mut sink);
                self.discard(old);
            }
            Command::AuditionStop => {
                if self.audition.is_playing() {
                    self.audition.stop(&mut sink);
                    // The audition may have changed programs/CCs the song relies on.
                    deck.seq.resync(&mut sink);
                }
            }
            Command::SetSynths(mut synths) => {
                // Swap through the box they came in, so nothing is allocated here.
                let values = self.param_now;
                for (deck, strips) in self.decks.iter_mut().chain([&mut self.stinger.deck]).zip(synths.iter_mut()) {
                    std::mem::swap(&mut deck.strips, strips);
                    // The new synths start blank: restore instruments, mixer settings and effects.
                    deck.seq.resync(&mut SongSink { strips: &mut deck.strips });
                    deck.set_parameters(&values);
                }
                if self.audition.is_playing() {
                    let deck = &mut self.decks[self.front];
                    self.audition.resync(&mut SongSink { strips: &mut deck.strips });
                }
                let _ = self.garbage_tx.try_send(Garbage::Synths(synths));
            }
            Command::NoteOn { channel, key, velocity } => sink.note_on(channel, key, velocity),
            Command::NoteOff { channel, key } => sink.note_off(channel, key),
            Command::SetMetronome(m) => self.metronome = m,
        }
    }

    /// New notes for the song playing or the one waiting, or a new song in the playing one's place.
    fn set_song(&mut self, number: u32, song: Arc<CompiledSong>, mix: Arc<ResolvedMix>) {
        if let Some(w) = self.waiting.as_mut().filter(|w| w.cue.number == number) {
            let old = (std::mem::replace(&mut w.cue.song, song), std::mem::replace(&mut w.cue.mix, mix));
            return self.discard(old);
        }
        let deck = &mut self.decks[self.front];
        if number < deck.song {
            // An edit to a song that has just made way for this one.
            return self.discard((song, mix));
        }
        deck.song = number;
        let old = deck.seq.set_song(song, mix, &mut SongSink { strips: &mut deck.strips });
        deck.set_parameters(&self.param_now);
        self.discard(old);
    }

    fn set_mix(&mut self, number: u32, mix: Arc<ResolvedMix>) {
        let deck = &mut self.decks[self.front];
        let old = if let Some(w) = self.waiting.as_mut().filter(|w| w.cue.number == number) {
            std::mem::replace(&mut w.cue.mix, mix)
        } else if number == deck.song {
            deck.seq.set_mix(mix, &mut SongSink { strips: &mut deck.strips })
        } else {
            mix
        };
        let _ = self.garbage_tx.try_send(Garbage::Mix(old));
    }

    /// A song has been asked for with nothing playing: it starts in the next block.
    fn is_starting(&self) -> bool {
        self.waiting.is_some() && !self.decks[self.front].seq.is_playing()
    }

    fn go_to(&mut self, cue: Cue) {
        let deck = &mut self.decks[self.front];
        let playing = deck.seq.is_playing();
        if playing && cue.fade == 0.0 && Arc::ptr_eq(deck.seq.song(), &cue.song) {
            deck.seq.jump(cue.tick, cue.when, &mut SongSink { strips: &mut deck.strips });
            self.drop_waiting();
            self.discard((cue.song, cue.mix));
        } else if playing || self.waiting.is_some() {
            self.cue(cue);
        } else {
            self.discard((cue.song, cue.mix));
        }
    }

    /// Report a song starting or ending since the last call.
    fn report_song(&mut self) {
        let Some(events) = &self.events else { return };
        let deck = &self.decks[self.front];
        let now = deck.seq.is_playing().then_some(deck.song);
        if now != self.reported {
            if let Some(song) = self.reported {
                events.push(PlayerEvent::SongEnded { song });
            }
            if let Some(song) = now {
                events.push(PlayerEvent::SongStarted { song });
            }
            self.reported = now;
        }
    }

    /// Have a song wait for its moment, in place of any other request.
    fn cue(&mut self, cue: Cue) {
        self.drop_waiting();
        let deck = &mut self.decks[self.front];
        deck.seq.cancel_jump();
        if self.audition.is_playing() {
            self.audition.stop(&mut SongSink { strips: &mut deck.strips });
        }
        let at = deck.seq.moment(cue.when);
        self.waiting = Some(Waiting { due: at.is_none(), at: at.unwrap_or(deck.seq.tick()), cue });
    }

    /// Start the song waiting if its moment falls in the next `frames`. Short
    /// of that, hurry the idle deck to silence if it's still fading.
    fn start_waiting(&mut self, frames: usize) {
        let Some(w) = &mut self.waiting else { return };
        let (front, back) = match &mut self.decks {
            [a, b] if self.front == 0 => (a, b),
            [a, b] => (b, a),
        };
        let seconds = if w.due || !front.seq.is_playing() { 0.0 } else { (w.at - front.seq.tick()) / front.seq.ticks_per_second() };
        w.due |= seconds < frames as f64 / self.sample_rate;
        if back.is_sounding() {
            if seconds <= f64::from(HUSH_SECONDS) {
                back.hush();
            }
            return;
        }
        if !w.due {
            return;
        }
        let Some(Waiting { cue, .. }) = self.waiting.take() else { return };
        front.leave(cue.fade);
        let old = back.start(cue.number, cue.song, cue.mix, cue.tick, cue.fade, &self.param_now);
        self.front = 1 - self.front;
        self.discard(old);
    }

    /// Hand the parameters' values now to the decks.
    fn apply_parameters(&mut self) {
        for deck in self.decks.iter_mut().chain([&mut self.stinger.deck]) {
            deck.set_parameters(&self.param_now);
        }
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
            // The stinger first: it can land where the next song starts.
            if let Some(old) = self.stinger.start_if_due(&self.decks[self.front].seq, n, &self.param_now) {
                self.discard(old);
            }
            self.start_waiting(n);
            self.report_song();
            let (l, r) = (&mut self.left[..n], &mut self.right[..n]);
            l.fill(0.0);
            r.fill(0.0);
            let back = &mut self.decks[1 - self.front];
            if back.is_sounding() {
                back.advance(n);
                back.mix_into(l, r);
            }
            // The front deck is always rendered: previews play on it too. Only it clicks.
            let deck = &mut self.decks[self.front];
            let mut sink = LiveSink { song: SongSink { strips: &mut deck.strips }, click: &mut self.click, metronome: self.metronome, number: deck.song, events: self.events.as_ref() };
            deck.seq.advance(n, self.sample_rate, &mut sink);
            self.audition.advance(n, self.sample_rate, &mut sink);
            deck.mix_into(l, r);
            self.stinger.mix_into(&deck.seq, l, r);
            // The level meter reads what comes out of the limiter.
            peak = peak.max(self.master.process(l, r, 1.0));
            // The click, at its own volume and outside the level meter.
            let (cl, cr) = (&mut self.click_left[..n], &mut self.click_right[..n]);
            cl.fill(0.0);
            cr.fill(0.0);
            self.click.mix_into(cl, cr, self.metronome.volume);
            for i in 0..n {
                write(done + i, l[i] + cl[i], r[i] + cr[i]);
            }
            self.report_song();
            done += n;
        }
        self.shared.peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);
        self.publish();
    }

    /// Tell the host where things are.
    fn publish(&self) {
        let deck = &self.decks[self.front];
        let seq = &deck.seq;
        self.shared.playing.store(seq.is_playing(), Ordering::Relaxed);
        self.shared.count_in.store(seq.count_in_beats(), Ordering::Relaxed);
        self.shared.tick_bits.store(seq.tick().to_bits(), Ordering::Relaxed);
        self.shared.bpm_bits.store((seq.bpm() as f32).to_bits(), Ordering::Relaxed);
        // After its tick: see `Shared::song`.
        self.shared.song.store(deck.song, Ordering::Release);
        self.shared.auditioning.store(self.audition.is_playing(), Ordering::Relaxed);
        self.shared.audition_tick_bits.store(self.audition.tick().to_bits(), Ordering::Relaxed);
        let (at, to) = match &self.waiting {
            Some(w) => (w.at, w.cue.tick),
            None => seq.pending_jump().unwrap_or((f64::NAN, f64::NAN)),
        };
        self.shared.pending_song.store(self.waiting.as_ref().map_or(0, |w| w.cue.number), Ordering::Relaxed);
        self.shared.stinger.store(self.stinger.state() as u8, Ordering::Relaxed);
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
        use std::fs::File;
    use std::io::BufReader;

    fn synth(rate: u32) -> Synths {
        let sf = Arc::new(SoundFont::new(&mut BufReader::new(File::open(crate::bundled_soundfont_path()).unwrap())).unwrap());
        synths(&sf, rate, MAX_BUSES).unwrap()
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
                bus: 0,
            }],
            no_clicks: true,
            master_controls: vec![],
            echo: None,
            buses: vec![],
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
        controller.set_playback_model(&model(), 1);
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
        controller.set_playback_model(&m, 1);
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(player.param_now[0], 1.0, "a new parameter starts at its value");
        controller.set_parameter(0, 0.0, None);
        let half = (rate as f64 * PARAMETER_GLIDE_SECONDS / 2.0) as usize;
        player.render(half, |_, _, _| {});
        assert!((player.param_now[0] - 0.5).abs() < 0.01, "{}", player.param_now[0]);
        assert!((player.decks[player.front].seq.master() - 0.8 * player.param_now[0]).abs() < 1e-6);
        player.render(half + SUB_BLOCK, |_, _, _| {});
        assert_eq!(player.param_now[0], 0.0);
        controller.set_parameter(0, 1.0, None);
        controller.set_parameter(MAX_PARAMETERS, 1.0, None);
        m.parameter_values = vec![1.0];
        controller.set_playback_model(&m, 1);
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
        controller.set_playback_model(&m, 1);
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
        controller.set_playback_model(&m, 1);
        player.render(rate as usize / 2, |_, _, _| {});
        assert!((player.param_now[0] - 0.75).abs() < 0.01, "{}", player.param_now[0]);
    }

    /// A requested jump is published until it happens.
    #[test]
    fn a_waiting_jump_is_published() {
        let rate = 44_100;
        let (controller, endpoint) = link();
        let mut player = Player::new(endpoint, synth(rate), rate, MetronomeSettings::default());
        controller.set_playback_model(&model(), 1);
        controller.send(Command::Play);
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), None);
        controller.send(Command::Jump(0.0, JumpWhen::Bar));
        player.render(SUB_BLOCK, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), Some((3840.0, 0.0)));
        player.render(rate as usize * 2, |_, _, _| {});
        assert_eq!(controller.shared().pending_jump(), None);
    }

    /// The model with its one track's notes swapped for a single long one, so
    /// a steady level can be measured.
    fn drone(pitch: u8) -> PlaybackModel {
        let mut m = model();
        m.end_tick = 3840 * 8;
        m.tracks[0].program = 16; // an organ: it holds its level
        m.tracks[0].mix.reverb = 0.0;
        m.tracks[0].notes = vec![NoteIn { tick: 0, duration: 3840 * 8, pitch, velocity: 100 }];
        m
    }

    const RATE: u32 = 48_000;

    fn player() -> (Controller, Player) {
        let (controller, endpoint) = link();
        (controller, Player::new(endpoint, synth(RATE), RATE, MetronomeSettings::default()))
    }

    /// Render `seconds`; returns the RMS and the biggest step between samples.
    fn hear(player: &mut Player, seconds: f64) -> (f32, f32) {
        let frames = (f64::from(RATE) * seconds) as usize;
        let (mut sum, mut last, mut step) = (0f64, None, 0f32);
        player.render(frames, |_, l, _| {
            sum += f64::from(l * l);
            step = step.max(last.map_or(0.0, |p: f32| (l - p).abs()));
            last = Some(l);
        });
        ((sum / frames as f64).sqrt() as f32, step)
    }

    /// A song starts at the next bar of the one playing, from the tick asked,
    /// and is announced while it waits.
    #[test]
    fn a_cued_song_starts_on_the_bar() {
        let (controller, mut player) = player();
        let mut a = model();
        a.end_tick = 3840 * 4;
        controller.set_playback_model(&a, 1);
        controller.send(Command::Play);
        hear(&mut player, 0.5);
        controller.play_song(&drone(60), 2, 1920.0, JumpWhen::Bar, 1.0);
        hear(&mut player, 0.5);
        let shared = controller.shared().clone();
        assert_eq!((shared.song(), shared.pending_song()), (1, Some(2)));
        assert_eq!(shared.pending_jump(), Some((3840.0, 1920.0)));
        // The bar is 2 s in, so half a second past it: 960 ticks on from 1920.
        hear(&mut player, 1.5);
        assert_eq!((shared.song(), shared.pending_song(), shared.pending_jump()), (2, None, None));
        assert!((shared.tick() - 2880.0).abs() < 4.0, "{}", shared.tick());
        // The outgoing song plays on while it fades, then its deck goes idle.
        let back = 1 - player.front;
        assert!(player.decks[back].seq.is_playing() && player.decks[back].is_sounding());
        hear(&mut player, 0.6);
        assert!(!player.decks[back].seq.is_playing() && !player.decks[back].is_sounding());
    }

    /// The loudness holds through a crossfade, without clicks.
    #[test]
    fn a_crossfade_keeps_its_level() {
        let (controller, mut player) = player();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 1.0);
        let (before, smooth) = hear(&mut player, 0.5);
        controller.play_song(&drone(67), 2, 0.0, JumpWhen::Now, 2.0);
        hear(&mut player, 0.75);
        let (middle, step) = hear(&mut player, 0.5);
        hear(&mut player, 1.0);
        let (after, _) = hear(&mut player, 0.5);
        for (name, level) in [("middle", middle), ("after", after)] {
            assert!((0.6..1.6).contains(&(level / before)), "{name}: {level} against {before}");
        }
        assert!(step < smooth * 3.0, "no click: {step} against {smooth}");
    }

    /// Without a fade the old song stops where the new one starts, and rings out.
    #[test]
    fn a_cut_stops_the_old_song() {
        let (controller, mut player) = player();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 0.4);
        controller.play_song(&drone(67), 2, 0.0, JumpWhen::Beat, 0.0);
        hear(&mut player, 0.2);
        let back = 1 - player.front;
        assert_eq!(player.decks[player.front].song, 2);
        assert!(!player.decks[back].seq.is_playing() && player.decks[back].is_sounding());
        hear(&mut player, 3.1);
        assert!(!player.decks[back].is_sounding());
    }

    /// Asked for again mid-fade, the next song starts as soon as the fading one is hushed.
    #[test]
    fn a_fade_gives_way_to_the_next() {
        let (controller, mut player) = player();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 0.2);
        controller.play_song(&drone(64), 2, 0.0, JumpWhen::Now, 10.0);
        hear(&mut player, 0.2);
        controller.play_song(&drone(67), 3, 0.0, JumpWhen::Now, 1.0);
        hear(&mut player, 0.01);
        assert_eq!(controller.shared().song(), 2, "waiting for the first to fall silent");
        hear(&mut player, 0.05);
        assert_eq!(controller.shared().song(), 3);
        // Two at once: the last one asked for wins.
        controller.play_song(&drone(64), 4, 0.0, JumpWhen::Now, 1.0);
        controller.play_song(&drone(60), 5, 0.0, JumpWhen::Now, 1.0);
        hear(&mut player, 0.1);
        assert_eq!(controller.shared().song(), 5);
    }

    /// A song asked for while stopped starts playing; stop and seek drop one waiting.
    #[test]
    fn cues_start_and_stop() {
        let (controller, mut player) = player();
        controller.set_playback_model(&model(), 1);
        controller.play_song(&drone(60), 2, 0.0, JumpWhen::SectionEnd, 0.0);
        hear(&mut player, 0.1);
        let shared = controller.shared().clone();
        assert!(shared.playing.load(Ordering::Relaxed));
        assert_eq!(shared.song(), 2);
        for (number, drop) in [(3, Command::Seek(0.0)), (4, Command::Jump(0.0, JumpWhen::Bar)), (5, Command::Stop)] {
            controller.play_song(&model(), number, 0.0, JumpWhen::Bar, 1.0);
            hear(&mut player, 0.01);
            assert_eq!(shared.pending_song(), Some(number));
            controller.send(drop);
            hear(&mut player, 0.01);
            assert_eq!(shared.pending_song(), None);
        }
        assert!(!shared.playing.load(Ordering::Relaxed));
    }

    /// Edits reach the song they're for: the one waiting, the one playing, or
    /// nothing if it has made way for another.
    #[test]
    fn edits_go_to_their_own_song() {
        let (controller, mut player) = player();
        let mixer = |volume| MixerModel { master_volume: volume, tracks: vec![model().tracks[0].mix], buses: vec![] };
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        controller.play_song(&drone(64), 2, 0.0, JumpWhen::Bar, 0.5);
        hear(&mut player, 0.1);
        controller.set_mixer(&mixer(0.25), 2);
        hear(&mut player, 0.1);
        assert_eq!(player.decks[player.front].seq.master(), 0.8);
        hear(&mut player, 2.0);
        assert_eq!(player.decks[player.front].seq.master(), 0.25);
        controller.set_playback_model(&drone(60), 1);
        controller.set_mixer(&mixer(0.5), 1);
        hear(&mut player, 0.1);
        assert_eq!(controller.shared().song(), 2);
        assert_eq!(player.decks[player.front].seq.master(), 0.25);
        controller.set_playback_model(&model(), 3);
        hear(&mut player, 0.1);
        assert_eq!(controller.shared().song(), 3, "a higher number replaces the song");
    }

    /// Stopping with a fade plays on while it fades, then stops, and the next play is at full level.
    #[test]
    fn stops_after_a_fade() {
        let (controller, mut player) = player();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 0.5);
        let (before, _) = hear(&mut player, 0.5);
        controller.stop(1.0);
        hear(&mut player, 0.8);
        let (late, _) = hear(&mut player, 0.1);
        assert!(late < before * 0.5 && late > 0.0, "{late} against {before}");
        let playing = || controller.shared().playing.load(Ordering::Relaxed);
        assert!(playing());
        hear(&mut player, 0.2);
        assert!(!playing());
        assert!(hear(&mut player, 0.1).0 < 1e-4, "silent");
        controller.send(Command::Seek(0.0));
        controller.send(Command::Play);
        hear(&mut player, 0.5);
        let (again, _) = hear(&mut player, 0.5);
        assert!((again / before - 1.0).abs() < 0.2, "{again} against {before}");
    }

    /// A short song of one held note: a pickup of `hit` ticks, then as long again.
    fn fanfare(hit: u64) -> PlaybackModel {
        let mut m = drone(72);
        m.end_tick = hit + 960;
        m.tracks[0].notes[0].duration = hit + 960;
        // Its own loop is ignored: it plays once.
        m.loop_region = Some(LoopRegion { start_tick: 0, end_tick: 480 });
        m
    }

    /// Render in small steps until the stinger is in `state`; returns the music's tick then.
    fn until(player: &mut Player, shared: &Shared, state: StingerState) -> f64 {
        for _ in 0..20_000 {
            player.render(SUB_BLOCK, |_, _, _| {});
            if shared.stinger() == state {
                return shared.tick();
            }
        }
        panic!("never {state:?}");
    }

    /// The pickup starts early, so the hit lands on the bar; if it no longer fits, on the next bar.
    #[test]
    fn a_stingers_hit_lands_on_the_bar() {
        let (controller, mut player) = player();
        let shared = controller.shared().clone();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 0.25);
        controller.play_stinger(fanfare(1920), 1920.0, JumpWhen::Bar, 0.5, false);
        assert!((until(&mut player, &shared, StingerState::Playing) - 1920.0).abs() < 6.0);
        // It lasts 2880 ticks, once, and the music plays on.
        assert!((until(&mut player, &shared, StingerState::None) - 4800.0).abs() < 6.0);
        assert!(shared.playing.load(Ordering::Relaxed));
        // At 4800, two beats before bar 3 is 5760, but at 6000 that has passed.
        hear(&mut player, 1200.0 / 1920.0);
        controller.play_stinger(fanfare(1920), 1920.0, JumpWhen::Bar, 0.5, false);
        assert!((until(&mut player, &shared, StingerState::Playing) - 9600.0).abs() < 6.0);
    }

    /// Following the music it takes as many beats; keeping its own tempo, as many seconds.
    #[test]
    fn a_stinger_follows_the_tempo_unless_told_not_to() {
        for (own, start, end) in [(false, 1920.0, 4800.0), (true, 0.0, 5760.0)] {
            let (controller, mut player) = player();
            let shared = controller.shared().clone();
            controller.set_playback_model(&drone(60), 1);
            controller.send(Command::Play);
            let mut slow = fanfare(1920);
            slow.tempo_map[0].bpm = 60.0;
            controller.play_stinger(slow, 1920.0, JumpWhen::Bar, 1.0, own);
            let at = until(&mut player, &shared, StingerState::Playing);
            assert!((at - start).abs() < 6.0, "own {own}: starts at {at}");
            let at = until(&mut player, &shared, StingerState::None);
            assert!((at - end).abs() < 8.0, "own {own}: ends at {at}");
        }
    }

    /// In a loop shorter than its pickup, the hit still lands on the loop's start.
    #[test]
    fn a_stingers_pickup_can_go_round_a_loop() {
        let (controller, mut player) = player();
        let shared = controller.shared().clone();
        let mut m = drone(60);
        m.loop_region = Some(LoopRegion { start_tick: 0, end_tick: 3840 });
        controller.set_playback_model(&m, 1);
        controller.send(Command::Play);
        hear(&mut player, 0.1);
        controller.play_stinger(fanfare(4800), 4800.0, JumpWhen::Bar, 1.0, false);
        // A bar and a beat before a bar line: at the last beat.
        assert!((until(&mut player, &shared, StingerState::Playing) - 2880.0).abs() < 6.0);
    }

    /// The music goes down under a stinger and comes back.
    #[test]
    fn a_stinger_ducks_the_music() {
        let (controller, mut player) = player();
        controller.set_playback_model(&drone(60), 1);
        controller.send(Command::Play);
        hear(&mut player, 1.0);
        let (before, _) = hear(&mut player, 0.2);
        let mut quiet = fanfare(1920);
        quiet.tracks[0].notes.clear();
        controller.play_stinger(quiet, 0.0, JumpWhen::Now, 0.25, false);
        hear(&mut player, 0.5);
        let (under, step) = hear(&mut player, 0.2);
        assert!((under / before - 0.25).abs() < 0.08, "{under} against {before}");
        assert!(step < 0.1);
        hear(&mut player, 2.0);
        let (after, _) = hear(&mut player, 0.2);
        assert!((after / before - 1.0).abs() < 0.2, "{after} against {before}");
    }

    /// Stopped, it plays by itself; a newer one takes over; Stop ends it, but fading the music out doesn't.
    #[test]
    fn stingers_start_and_stop() {
        let (controller, mut player) = player();
        let shared = controller.shared().clone();
        controller.set_playback_model(&drone(60), 1);
        controller.play_stinger(fanfare(1920), 1920.0, JumpWhen::Bar, 0.5, false);
        assert!(hear(&mut player, 0.1).0 > 1e-3);
        assert_eq!(shared.stinger(), StingerState::Playing);
        assert!(!shared.playing.load(Ordering::Relaxed));
        controller.play_stinger(fanfare(3840), 0.0, JumpWhen::Now, 0.5, false);
        hear(&mut player, 0.1);
        assert_eq!(shared.stinger(), StingerState::Playing);
        controller.stop(0.0);
        hear(&mut player, 0.1);
        assert_eq!(shared.stinger(), StingerState::None);
        controller.send(Command::Play);
        hear(&mut player, 0.1);
        controller.play_stinger(fanfare(3840), 0.0, JumpWhen::Now, 0.5, false);
        controller.stop(0.5);
        hear(&mut player, 1.0);
        assert_eq!(shared.stinger(), StingerState::Playing);
        assert!(!shared.playing.load(Ordering::Relaxed));
        // An empty song is no stinger.
        let mut empty = fanfare(0);
        empty.end_tick = 0;
        controller.stop(0.0);
        controller.play_stinger(empty, 0.0, JumpWhen::Now, 0.5, false);
        hear(&mut player, 0.1);
        assert_eq!(shared.stinger(), StingerState::None);
    }

    fn tempo_mapping(from: f32, to: f32) -> MappingIn {
        MappingIn { parameter: 0, target: ParamTarget::Tempo, curve: vec![CurvePoint { x: 0.0, y: from }, CurvePoint { x: 1.0, y: to }] }
    }

    /// A parameter speeds the song up or slows it down, between half and double.
    #[test]
    fn a_parameter_drives_the_tempo() {
        let (controller, mut player) = player();
        let shared = controller.shared().clone();
        let mut m = drone(60);
        m.parameter_values = vec![0.0];
        m.mappings = vec![tempo_mapping(0.5, 1.0)];
        controller.set_playback_model(&m, 1);
        controller.send(Command::Play);
        hear(&mut player, 1.0);
        assert!((shared.tick() - 1920.0).abs() < 1.0, "as set at 0.5: {}", shared.tick());
        controller.set_parameter(0, 1.0, None);
        hear(&mut player, PARAMETER_GLIDE_SECONDS + 0.01);
        assert!((shared.bpm() - 240.0).abs() < 0.01, "{}", shared.bpm());
        let from = shared.tick();
        hear(&mut player, 1.0);
        assert!((shared.tick() - from - 3840.0).abs() < 1.0, "{}", shared.tick() - from);
        // Two of them can't take it past double, or half.
        for (y, bpm) in [(1.0, 240.0), (0.0, 60.0)] {
            m.parameter_values = vec![1.0];
            m.mappings = vec![tempo_mapping(y, y), tempo_mapping(y, y)];
            controller.set_playback_model(&m, 1);
            hear(&mut player, 0.01);
            assert!((shared.bpm() - bpm).abs() < 0.01, "{}", shared.bpm());
        }
        // Without it, the song's own tempo again.
        m.mappings.clear();
        controller.set_playback_model(&m, 1);
        hear(&mut player, 0.01);
        assert_eq!(shared.bpm(), 120.0);
    }

    /// A stinger's hit still lands on the bar at a driven tempo, following it or not.
    #[test]
    fn stingers_land_at_a_driven_tempo() {
        for (own, start) in [(false, 1920.0), (true, 2880.0)] {
            let (controller, mut player) = player();
            let shared = controller.shared().clone();
            // Half speed: the same second of pickup is half as many ticks.
            let mut m = drone(60);
            m.parameter_values = vec![0.0];
            m.mappings = vec![tempo_mapping(0.0, 0.0)];
            controller.set_playback_model(&m, 1);
            controller.send(Command::Play);
            hear(&mut player, 0.1);
            let mut sting = fanfare(1920);
            sting.parameter_values = vec![0.0];
            controller.play_stinger(sting, 1920.0, JumpWhen::Bar, 1.0, own);
            let at = until(&mut player, &shared, StingerState::Playing);
            assert!((at - start).abs() < 6.0, "own {own}: starts at {at}");
        }
    }

    /// Stopped, a song asked for and then a place in it: it starts there.
    /// (A signal that plays a song, then goes to one of its sections.)
    #[test]
    fn a_seek_moves_a_song_about_to_start() {
        for jump in [Command::Seek(3840.0), Command::Jump(3840.0, JumpWhen::Bar)] {
            let (controller, mut player) = player();
            controller.play_song(&drone(60), 1, 0.0, JumpWhen::Now, 0.0);
            controller.send(jump);
            hear(&mut player, 0.01);
            let shared = controller.shared();
            assert!(shared.playing.load(Ordering::Relaxed));
            assert!((3840.0..3900.0).contains(&shared.tick()), "{}", shared.tick());
        }
    }

    fn quiet_player(commands: usize, events: usize) -> (Controller, Player) {
        let (controller, endpoint) = link_bounded(commands, events);
        (controller, Player::new(endpoint, synth(RATE), RATE, MetronomeSettings::default()))
    }

    fn events(controller: &Controller) -> Vec<PlayerEvent> {
        std::iter::from_fn(|| controller.poll_event()).collect()
    }

    #[test]
    fn reports_songs_sections_and_beats() {
        use PlayerEvent::*;
        let (controller, mut player) = quiet_player(16, 256);
        let mut m = drone(60);
        // A bar of 3/4, then 4/4; the second section loops.
        m.meter_map = vec![MeterPoint { tick: 0, num: 3, den: 4 }, MeterPoint { tick: 2880, num: 4, den: 4 }];
        m.sections = vec![SectionSpan { start: 0, end: 2880, next: None }, SectionSpan { start: 2880, end: 4800, next: Some(2880) }];
        let song = PreparedSong::new(&m);
        controller.play_prepared(&song, 7, 0.0, JumpWhen::Bar, 0.0);
        hear(&mut player, 3.1);
        let beat = |bar, beat| Beat { song: 7, bar, beat };
        let section = |section| SectionStarted { song: 7, section };
        let expected = [SongStarted { song: 7 }, section(0), beat(1, 1), beat(1, 2), beat(1, 3), section(1), beat(2, 1), beat(2, 2), section(1), beat(2, 1)];
        assert_eq!(events(&controller)[..expected.len()], expected);
        controller.play_prepared(&PreparedSong::new(&drone(67)), 8, 0.0, JumpWhen::Now, 0.5);
        hear(&mut player, 0.1);
        assert_eq!(events(&controller), [SongEnded { song: 7 }, SongStarted { song: 8 }, Beat { song: 8, bar: 1, beat: 1 }]);
        controller.stop(0.0);
        hear(&mut player, 0.1);
        assert_eq!(events(&controller), [SongEnded { song: 8 }]);
    }

    #[test]
    fn going_somewhere_needs_music() {
        let (controller, mut player) = quiet_player(16, 256);
        let shared = controller.shared().clone();
        let (a, b) = (PreparedSong::new(&drone(60)), PreparedSong::new(&drone(67)));
        controller.go_to(&a, 1, 3840.0, JumpWhen::Now, 0.0);
        hear(&mut player, 0.01);
        assert!(!shared.playing.load(Ordering::Relaxed));
        // Straight after a song is asked for, it starts there.
        controller.play_prepared(&a, 2, 0.0, JumpWhen::Now, 0.0);
        controller.go_to(&a, 3, 3840.0, JumpWhen::Bar, 0.0);
        hear(&mut player, 0.01);
        assert!((3840.0..3900.0).contains(&shared.tick()), "{}", shared.tick());
        // In the song playing it jumps, and the song is still the same one.
        controller.go_to(&a, 4, 960.0, JumpWhen::Now, 0.0);
        hear(&mut player, 0.01);
        assert_eq!(shared.song(), 3);
        assert!((960.0..1020.0).contains(&shared.tick()), "{}", shared.tick());
        controller.go_to(&b, 5, 1920.0, JumpWhen::Now, 0.0);
        hear(&mut player, 0.1); // the idle deck may still be ringing out
        assert_eq!(shared.song(), 5);
    }

    /// A host that isn't rendering (a paused game) can't pile anything up.
    #[test]
    fn nothing_piles_up_while_not_rendering() {
        let (controller, mut player) = quiet_player(4, 8);
        let shared = controller.shared().clone();
        let mut m = drone(60);
        m.mappings = vec![tempo_mapping(0.0, 1.0)];
        let song = PreparedSong::new(&m);
        for n in 1..=100 {
            controller.play_prepared(&song, n, 0.0, JumpWhen::Now, 0.0);
            controller.set_parameter(0, n as f32 / 100.0, None);
        }
        hear(&mut player, 4.0);
        // The newest win: the last song asked for, and the last value.
        assert_eq!(shared.song(), 100);
        assert!((shared.bpm() - 240.0).abs() < 0.01, "{}", shared.bpm());
        assert_eq!(events(&controller).len(), 8);
    }
}
