//! A bank, playing: names to ids, signals to what they do, and what happened
//! back to the game.
//!
//! Two sides. The game's calls go through `state`, which the audio thread
//! never touches. The audio thread has `audio` to itself; new players reach
//! it, and old ones leave, on one-place queues. [`Runtime::render`] never
//! waits, allocates or frees.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crossbeam_channel::{Receiver, Sender, TrySendError};
use loops_engine::bank::{self, BankAction, BankContent, BankError, BankParameter, BankSignal, BankSong, MAX_SONGS};
use loops_engine::metronome::MetronomeSettings;
use loops_engine::model::JumpWhen;
use loops_engine::player::{self, Command, Controller, Player, PlayerEvent, PreparedSong, PreparedStinger};
use loops_engine::sf2::{self, Sf2Error};
use rustysynth::SoundFont;

/// Commands kept while the game isn't rendering: many signals' worth.
const COMMANDS: usize = 256;
/// Events kept for the game to collect: over a minute of beats.
const EVENTS: usize = 1024;
/// How long the sound takes to go when paused or when another bank takes over.
const RAMP_SECONDS: f32 = 0.01;
/// What the synth can render at.
const SAMPLE_RATES: std::ops::RangeInclusive<u32> = 16_000..=192_000;

/// Something that happened in the music. Songs, sections and signals are ids.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    SongStarted { song: usize },
    /// It finished, faded out, was stopped, or made way for another.
    SongEnded { song: usize },
    /// Also each time a section loops.
    SectionStarted { song: usize, section: usize },
    /// Bars and beats count from 1.
    Beat { song: usize, bar: u32, beat: u32 },
    /// The music has taken in a signal. What it does may come later, on a bar line say.
    SignalHandled { signal: usize },
}

#[derive(Debug)]
pub enum LoadError {
    Bank(BankError),
    SoundFont(Sf2Error),
    /// The sounds loaded, but can't be played at this sample rate.
    Synth(String),
}

impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LoadError::Bank(e) => e.fmt(f),
            LoadError::SoundFont(e) => e.fmt(f),
            LoadError::Synth(e) => write!(f, "This SoundFont can't be used: {e}"),
        }
    }
}

impl std::error::Error for LoadError {}

struct Song {
    name: String,
    /// Name and first tick of each, in the bank's order.
    sections: Vec<(String, u64)>,
    song: PreparedSong,
    /// Only for songs a signal plays as a stinger, and not if it's empty.
    stinger: Option<PreparedStinger>,
}

/// A bank with its songs compiled, so playing one costs nothing.
struct Loaded {
    songs: Vec<Song>,
    parameters: Vec<BankParameter>,
    signals: Vec<BankSignal>,
    /// The bank's own sounds.
    soundfont: Option<Arc<SoundFont>>,
    /// The most buses any of its songs has: the player makes that many synths per deck.
    buses: usize,
}

impl Loaded {
    fn new(bank: bank::Bank) -> Loaded {
        let BankContent { songs, parameters, signals } = bank.content;
        let is_stinger = |i: usize| signals.iter().flat_map(|s| &s.actions).any(|a| matches!(*a, BankAction::Stinger { song, .. } if song == i));
        let songs: Vec<Song> = songs
            .into_iter()
            .enumerate()
            .map(|(i, BankSong { name, model, section_names, hit_tick, keeps_tempo })| Song {
                name,
                sections: section_names.into_iter().zip(model.sections.iter().map(|s| s.start)).collect(),
                song: PreparedSong::new(&model),
                stinger: if is_stinger(i) { PreparedStinger::new(model, hit_tick as f64, keeps_tempo) } else { None },
            })
            .collect();
        let buses = songs.iter().map(|s| s.song.song().bus_count()).max().unwrap_or(0);
        Loaded { songs, parameters, signals, soundfont: bank.soundfont.map(Arc::new), buses }
    }

    /// The bank's id for a section the player reports. The engine keeps
    /// sections in order of time and drops odd ones, so they're matched by
    /// where they start.
    fn section_id(&self, song: usize, compiled: usize) -> Option<usize> {
        let song = self.songs.get(song)?;
        let start = song.song.song().sections.get(compiled)?.start;
        song.sections.iter().position(|s| s.1 == start)
    }
}

/// The game's side.
#[derive(Default)]
struct State {
    bank: Option<Arc<Loaded>>,
    /// Sounds from the game, for banks that have none.
    soundfont: Option<Arc<SoundFont>>,
    /// Drives the player, once there's a bank and sounds for it.
    controller: Option<Controller>,
    /// Songs started so far, to number each one for the player.
    plays: u32,
}

impl State {
    /// The bank, and the controller if it has sounds to play with.
    fn playing(&self) -> Option<(&Arc<Loaded>, &Controller)> {
        self.bank.as_ref().zip(self.controller.as_ref())
    }

    /// A new number for the player, with the song's id in it (see [`song_of`]).
    fn number(&mut self, song: usize) -> u32 {
        self.plays = if self.plays >= u32::MAX / SONGS - 1 { 1 } else { self.plays + 1 };
        self.plays * SONGS + song as u32
    }
}

const SONGS: u32 = MAX_SONGS as u32;

/// The song a player's number stands for.
fn song_of(number: u32) -> usize {
    (number % SONGS) as usize
}

/// The audio thread's side.
struct Audio {
    player: Option<Box<Player>>,
    /// 1, or on its way down to 0 (paused, or another player is waiting).
    gain: f32,
    /// Change in gain per frame.
    step: f32,
}

pub struct Runtime {
    sample_rate: u32,
    state: Mutex<State>,
    paused: AtomicBool,
    /// Only [`Runtime::render`] locks it, and it never waits to.
    audio: Mutex<Audio>,
    incoming: (Sender<Box<Player>>, Receiver<Box<Player>>),
    /// The player replaced, to be freed by the game's next call.
    outgoing: (Sender<Box<Player>>, Receiver<Box<Player>>),
}

impl Runtime {
    /// None if the synth can't render at this rate (16 to 192 kHz).
    pub fn new(sample_rate: u32) -> Option<Runtime> {
        if !SAMPLE_RATES.contains(&sample_rate) {
            return None;
        }
        let audio = Mutex::new(Audio { player: None, gain: 1.0, step: 1.0 / (RAMP_SECONDS * sample_rate as f32) });
        // Some systems allocate a lock the first time it's taken: not on the audio thread.
        drop(audio.lock());
        Some(Runtime {
            sample_rate,
            state: Mutex::default(),
            paused: AtomicBool::new(false),
            audio,
            incoming: crossbeam_channel::bounded(1),
            outgoing: crossbeam_channel::bounded(1),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        drop(self.outgoing.1.try_recv());
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Load a bank in place of any other, with its parameters at their
    /// defaults and nothing playing. It can take a tenth of a second or so,
    /// and any thread may do it; other calls carry on meanwhile. If it
    /// fails, the bank before stays.
    pub fn load_bank(&self, bytes: &[u8]) -> Result<(), LoadError> {
        let loaded = Arc::new(Loaded::new(bank::read(bytes).map_err(LoadError::Bank)?));
        let mut state = self.state();
        // One without sounds waits for load_soundfont.
        let made = match loaded.soundfont.as_ref().or(state.soundfont.as_ref()) {
            Some(soundfont) => Some(self.make_player(&loaded, soundfont)?),
            None => None,
        };
        let (controller, player) = made.unzip();
        match player {
            Some(player) => self.hand_over(player),
            None => {
                // The old bank's music mustn't play on, nor one that never got to start.
                drop(self.incoming.1.try_recv());
                if let Some(old) = &state.controller {
                    old.stop(0.0);
                }
            }
        }
        state.controller = controller;
        state.bank = Some(loaded);
        Ok(())
    }

    /// Give the runtime sounds (an SF2 file) for banks that carry none.
    /// Music playing from such a bank carries on with them.
    pub fn load_soundfont(&self, bytes: &[u8]) -> Result<(), LoadError> {
        let soundfont = Arc::new(sf2::load(bytes).map_err(LoadError::SoundFont)?);
        let mut state = self.state();
        if let Some(loaded) = state.bank.clone().filter(|b| b.soundfont.is_none()) {
            if let Some(controller) = &state.controller {
                controller.set_synths(self.make_synths(&soundfont, loaded.buses)?);
            } else {
                let (controller, player) = self.make_player(&loaded, &soundfont)?;
                self.hand_over(player);
                state.controller = Some(controller);
            }
        }
        state.soundfont = Some(soundfont);
        Ok(())
    }

    fn make_synths(&self, soundfont: &Arc<SoundFont>, buses: usize) -> Result<player::Synths, LoadError> {
        player::synths(soundfont, self.sample_rate, buses).map_err(|e| LoadError::Synth(e.to_string()))
    }

    fn make_player(&self, loaded: &Loaded, soundfont: &Arc<SoundFont>) -> Result<(Controller, Box<Player>), LoadError> {
        let synths = self.make_synths(soundfont, loaded.buses)?;
        let (controller, endpoint) = player::link_bounded(COMMANDS, EVENTS);
        let mut player = Box::new(Player::new(endpoint, synths, self.sample_rate, MetronomeSettings::default()));
        let defaults: Vec<f32> = loaded.parameters.iter().map(|p| p.default).collect();
        player.start_parameters(&defaults);
        Ok((controller, player))
    }

    /// Have the audio thread take up `player`, in place of one it hasn't got to yet.
    fn hand_over(&self, mut player: Box<Player>) {
        while let Err(TrySendError::Full(back)) = self.incoming.0.try_send(player) {
            drop(self.incoming.1.try_recv());
            player = back;
        }
    }

    pub fn song_id(&self, name: &str) -> Option<usize> {
        self.state().bank.as_ref()?.songs.iter().position(|s| s.name == name)
    }

    pub fn section_id(&self, song: usize, name: &str) -> Option<usize> {
        self.state().bank.as_ref()?.songs.get(song)?.sections.iter().position(|s| s.0 == name)
    }

    pub fn parameter_id(&self, name: &str) -> Option<usize> {
        self.state().bank.as_ref()?.parameters.iter().position(|p| p.name == name)
    }

    pub fn signal_id(&self, name: &str) -> Option<usize> {
        self.state().bank.as_ref()?.signals.iter().position(|s| s.name == name)
    }

    /// Fire a signal: everything it does, in order. An unknown one does nothing.
    pub fn signal(&self, signal: usize) {
        let mut state = self.state();
        let Some(bank) = state.bank.clone() else { return };
        let Some(fired) = bank.signals.get(signal) else { return };
        for action in &fired.actions {
            act(&mut state, &bank, action);
        }
        if let Some(controller) = &state.controller {
            controller.send(Command::Report(signal as u32));
        }
    }

    /// Glide a parameter to `value` (0–1) over a moment.
    pub fn set_parameter(&self, parameter: usize, value: f32) {
        let state = self.state();
        if let Some((bank, controller)) = state.playing()
            && parameter < bank.parameters.len()
        {
            controller.set_parameter(parameter, value, None);
        }
    }

    /// Play a song from its start at the moment `when` says, crossing over
    /// from the music playing in `fade` seconds (0: a cut). With nothing
    /// playing it starts at once.
    pub fn play_song(&self, song: usize, when: JumpWhen, fade: f32) {
        let mut state = self.state();
        let Some(bank) = state.bank.clone() else { return };
        act(&mut state, &bank, &BankAction::PlaySong { song, when, fade });
    }

    /// Fade the music out over `fade` seconds (0: stop now).
    pub fn stop(&self, fade: f32) {
        if let Some(controller) = &self.state().controller {
            controller.stop(fade);
        }
    }

    /// Hold the music where it is, silent, or let it carry on.
    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Relaxed);
    }

    /// The next thing that happened, if any. If nobody asks for a long while, the oldest are lost.
    pub fn poll_event(&self) -> Option<Event> {
        let state = self.state();
        let (bank, controller) = state.playing()?;
        loop {
            return Some(match controller.poll_event()? {
                PlayerEvent::SongStarted { song } => Event::SongStarted { song: song_of(song) },
                PlayerEvent::SongEnded { song } => Event::SongEnded { song: song_of(song) },
                PlayerEvent::SectionStarted { song, section } => {
                    let song = song_of(song);
                    let Some(section) = bank.section_id(song, section) else { continue };
                    Event::SectionStarted { song, section }
                }
                PlayerEvent::Beat { song, bar, beat } => Event::Beat { song: song_of(song), bar, beat },
                PlayerEvent::Reached(signal) => Event::SignalHandled { signal: signal as usize },
            });
        }
    }

    /// Render the next `frames` stereo frames, handing each to `write(frame,
    /// left, right)` in order. Silent frames may be left out. For the audio
    /// thread: it never waits, and neither allocates nor frees.
    pub fn render(&self, frames: usize, mut write: impl FnMut(usize, f32, f32)) {
        // Taken only if two threads render at once, which makes no sense: one gets silence.
        let Ok(mut audio) = self.audio.try_lock() else { return };
        let audio = &mut *audio;
        let mut done = 0;
        while done < frames {
            let replace = !self.incoming.1.is_empty() && !self.outgoing.0.is_full();
            if replace && (audio.gain == 0.0 || audio.player.is_none()) {
                if let Ok(new) = self.incoming.1.try_recv()
                    && let Some(old) = audio.player.replace(new)
                {
                    // There's room: only this thread fills it.
                    let _ = self.outgoing.0.try_send(old);
                }
                audio.gain = 1.0;
                continue;
            }
            let Some(player) = &mut audio.player else { return };
            let down = replace || self.paused.load(Ordering::Relaxed);
            if down && audio.gain == 0.0 {
                return;
            }
            let (target, n) = if down {
                (0.0, ((audio.gain / audio.step).ceil() as usize).clamp(1, frames - done))
            } else {
                (1.0, frames - done)
            };
            let (gain, step) = (&mut audio.gain, audio.step);
            player.render(n, |i, l, r| {
                if *gain != target {
                    *gain = if target > *gain { (*gain + step).min(target) } else { (*gain - step).max(target) };
                }
                write(done + i, l * *gain, r * *gain);
            });
            done += n;
        }
    }
}

/// Do one thing a signal asks for. Going to a section needs music playing:
/// a game has no playhead to move.
fn act(state: &mut State, bank: &Loaded, action: &BankAction) {
    let number = match *action {
        BankAction::PlaySong { song, .. } | BankAction::GoToSection { song, .. } => state.number(song),
        _ => 0,
    };
    let Some(controller) = &state.controller else { return };
    match *action {
        BankAction::PlaySong { song, when, fade } => {
            if let Some(s) = bank.songs.get(song) {
                controller.play_prepared(&s.song, number, 0.0, when, fade);
            }
        }
        BankAction::GoToSection { song, section, when, fade } => {
            if let Some((s, at)) = bank.songs.get(song).and_then(|s| Some((s, s.sections.get(section)?.1))) {
                controller.go_to(&s.song, number, at as f64, when, fade);
            }
        }
        BankAction::Stinger { song, when, duck_to } => {
            if let Some(stinger) = bank.songs.get(song).and_then(|s| s.stinger.as_ref()) {
                controller.play_prepared_stinger(stinger, when, duck_to);
            }
        }
        BankAction::SetParameter { parameter, value, seconds } => controller.set_parameter(parameter, value, seconds),
        BankAction::Stop { fade } => controller.stop(fade),
    }
}
