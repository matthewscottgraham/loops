//! Audio engine: owns the output stream, the SoundFont synth and the
//! sequencer. Control threads talk to it through a command channel; the
//! audio callback reports position through atomics.

pub mod master;
pub mod metronome;
pub mod model;
pub mod render;
pub mod sequencer;

use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use crossbeam_channel::{Receiver, Sender};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::Serialize;

use model::{CompiledSong, MixerModel, PlaybackModel, ResolvedMix};
use master::MasterBus;
use metronome::{Click, MetronomeSettings};
use sequencer::{Beat, MidiSink, Sequencer};

/// Frames rendered per sequencer step; bounds event timing jitter
/// (~1.3 ms at 48 kHz).
const SUB_BLOCK: usize = 64;

/// Old songs/mixes/synths waiting to be freed off the audio thread.
const GARBAGE_CAPACITY: usize = 256;

pub enum Command {
    SetSong(Arc<CompiledSong>, Arc<ResolvedMix>),
    SetMix(Arc<ResolvedMix>),
    Play,
    Stop,
    Seek(f64),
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
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum EngineStatus {
    Loading,
    Ready { sample_rate: u32, device: String, soundfont: String },
    Error { message: String },
}

/// Old values handed back by the audio thread so they're freed elsewhere.
enum Garbage {
    Song(#[allow(dead_code)] Arc<CompiledSong>),
    Mix(#[allow(dead_code)] Arc<ResolvedMix>),
    Synth(#[allow(dead_code)] Box<Synthesizer>),
}

/// A preset in the loaded SoundFont (bank 128 = drum kits).
#[derive(Debug, Clone, Serialize)]
pub struct PresetInfo {
    pub bank: i32,
    pub program: i32,
    pub name: String,
}

/// Values the audio thread publishes for the UI.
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
}

impl Shared {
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

/// Handle held in Tauri state. Cheap to use from any thread.
pub struct Engine {
    tx: Sender<Command>,
    garbage_rx: Receiver<Garbage>,
    pub shared: Arc<Shared>,
    pub status: Arc<Mutex<EngineStatus>>,
    pub presets: Arc<Mutex<Vec<PresetInfo>>>,
    /// The SoundFont being played, for rendering to a file.
    soundfont: Arc<Mutex<Option<Arc<SoundFont>>>>,
    /// The song the engine is playing, to resolve mixer updates against.
    current: Mutex<Arc<CompiledSong>>,
}

impl Engine {
    /// Starts the engine thread: loads the SoundFont, opens the default
    /// output device and keeps the stream alive for the app's lifetime.
    /// Start with the first SoundFont in `soundfonts` that loads, and the
    /// metronome as it was left.
    pub fn start(soundfonts: Vec<PathBuf>, metronome: MetronomeSettings) -> Engine {
        let (tx, rx) = crossbeam_channel::unbounded::<Command>();
        // Bounded so the audio thread never allocates to send (an unbounded
        // channel grows in blocks). It's drained before every command; if a
        // backlog ever overflows it, the extra is simply freed where it is.
        let (garbage_tx, garbage_rx) = crossbeam_channel::bounded(GARBAGE_CAPACITY);
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(false),
            tick_bits: AtomicU64::new(0f64.to_bits()),
            auditioning: AtomicBool::new(false),
            audition_tick_bits: AtomicU64::new(0f64.to_bits()),
            peak_bits: AtomicU32::new(0),
            count_in: AtomicU32::new(0),
        });
        let status = Arc::new(Mutex::new(EngineStatus::Loading));
        let presets = Arc::new(Mutex::new(Vec::new()));
        let soundfont = Arc::new(Mutex::new(None));

        let thread_soundfont = soundfont.clone();
        let thread_shared = shared.clone();
        let thread_status = status.clone();
        let thread_presets = presets.clone();
        std::thread::Builder::new()
            .name("audio-engine".into())
            .spawn(move || {
                match open_stream(StreamSetup { soundfonts: &soundfonts, rx, garbage_tx, shared: thread_shared, presets: thread_presets, current_soundfont: thread_soundfont, metronome: metronome.sanitized() }) {
                    Ok((stream, sample_rate, device, soundfont)) => {
                        *thread_status.lock().unwrap() = EngineStatus::Ready { sample_rate, device, soundfont };
                        // cpal streams are not Send: park this thread to keep it alive.
                        let _stream = stream;
                        loop {
                            std::thread::park();
                        }
                    }
                    Err(message) => {
                        eprintln!("audio engine failed: {message}");
                        *thread_status.lock().unwrap() = EngineStatus::Error { message };
                    }
                }
            })
            .expect("spawn audio thread");

        Engine { tx, garbage_rx, shared, status, presets, soundfont, current: Mutex::new(Arc::new(CompiledSong::empty())) }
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

    /// Load another SoundFont and switch to it without stopping playback.
    /// Blocks while the file loads; call off the main thread.
    pub fn load_soundfont(&self, path: &Path) -> Result<(), String> {
        let sample_rate = match &*self.status.lock().unwrap() {
            EngineStatus::Ready { sample_rate, .. } => *sample_rate,
            _ => return Err("The audio engine isn't running.".into()),
        };
        let (soundfont, list) = read_soundfont(path)?;
        let synth = Synthesizer::new(&soundfont, &SynthesizerSettings::new(sample_rate as i32))
            .map_err(|e| format!("This SoundFont can't be used: {e:?}"))?;
        *self.presets.lock().unwrap() = list;
        *self.soundfont.lock().unwrap() = Some(soundfont);
        if let EngineStatus::Ready { soundfont, .. } = &mut *self.status.lock().unwrap() {
            *soundfont = soundfont_name(path);
        }
        self.send(Command::SetSynth(Box::new(synth)));
        Ok(())
    }

    /// The SoundFont being played (None until the engine has started).
    pub fn soundfont(&self) -> Option<Arc<SoundFont>> {
        self.soundfont.lock().unwrap().clone()
    }

    /// Metronome on/off, click volume and count-in (the next Play counts in).
    pub fn set_metronome(&self, metronome: MetronomeSettings) {
        self.send(Command::SetMetronome(metronome.sanitized()));
    }

    /// Fast path for fader/mute/solo changes: no recompilation.
    pub fn set_mixer(&self, mixer: &MixerModel) {
        let mix = self.current.lock().unwrap().resolve_mix(mixer);
        self.send(Command::SetMix(Arc::new(mix)));
    }
}

/// What the audio thread plays into: the synth, plus the click on the
/// beats the sequencers report (all beats when the metronome is on, the
/// count-in's either way).
struct LiveSink<'a> {
    synth: &'a mut Synthesizer,
    click: &'a mut Click,
    metronome: MetronomeSettings,
}

impl MidiSink for LiveSink<'_> {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8) {
        SynthSink(self.synth).note_on(channel, key, velocity);
    }
    fn note_off(&mut self, channel: u8, key: u8) {
        SynthSink(self.synth).note_off(channel, key);
    }
    fn control_change(&mut self, channel: u8, controller: u8, value: u8) {
        SynthSink(self.synth).control_change(channel, controller, value);
    }
    fn program_change(&mut self, channel: u8, program: u8) {
        SynthSink(self.synth).program_change(channel, program);
    }
    fn beat(&mut self, beat: Beat) {
        if beat.count_in || self.metronome.enabled {
            self.click.trigger(beat.accent);
        }
    }
}

/// The synth alone: no metronome (also used by offline rendering, so exports never click).
struct SynthSink<'a>(&'a mut Synthesizer);

impl MidiSink for SynthSink<'_> {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8) {
        self.0.note_on(channel as i32, key as i32, velocity as i32);
    }
    fn note_off(&mut self, channel: u8, key: u8) {
        self.0.note_off(channel as i32, key as i32);
    }
    fn control_change(&mut self, channel: u8, controller: u8, value: u8) {
        self.0.process_midi_message(channel as i32, 0xB0, controller as i32, value as i32);
    }
    fn program_change(&mut self, channel: u8, program: u8) {
        self.0.process_midi_message(channel as i32, 0xC0, program as i32, 0);
    }
}

/// Display name for a SoundFont file.
fn soundfont_name(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Parse a SoundFont and list its presets, sorted by bank and program.
fn read_soundfont(path: &Path) -> Result<(Arc<SoundFont>, Vec<PresetInfo>), String> {
    let mut reader = BufReader::new(File::open(path).map_err(|e| format!("Can't open {}: {e}", path.display()))?);
    let soundfont = Arc::new(SoundFont::new(&mut reader).map_err(|e| format!("{} isn't a usable SoundFont ({e:?}).", path.display()))?);
    let mut list: Vec<PresetInfo> = soundfont
        .get_presets()
        .iter()
        .map(|p| PresetInfo { bank: p.get_bank_number(), program: p.get_patch_number(), name: p.get_name().trim().to_string() })
        .collect();
    list.sort_by_key(|p| (p.bank, p.program));
    Ok((soundfont, list))
}

/// What the audio thread starts with.
struct StreamSetup<'a> {
    soundfonts: &'a [PathBuf],
    rx: Receiver<Command>,
    garbage_tx: Sender<Garbage>,
    shared: Arc<Shared>,
    presets: Arc<Mutex<Vec<PresetInfo>>>,
    current_soundfont: Arc<Mutex<Option<Arc<SoundFont>>>>,
    metronome: MetronomeSettings,
}

fn open_stream(setup: StreamSetup) -> Result<(cpal::Stream, u32, String, String), String> {
    let StreamSetup { soundfonts, rx, garbage_tx, shared, presets, current_soundfont, metronome } = setup;
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("no audio output device found")?;
    let device_name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "default output".into());
    let supported = device
        .default_output_config()
        .map_err(|e| format!("no default output config: {e}"))?;
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();
    let sample_rate = config.sample_rate;

    let mut loaded = Err("no SoundFont given".to_string());
    for path in soundfonts {
        loaded = read_soundfont(path).map(|(sf, list)| (sf, list, soundfont_name(path)));
        match &loaded {
            Ok(_) => break,
            Err(e) => eprintln!("{e}"),
        }
    }
    let (soundfont, list, soundfont_label) = loaded?;
    *presets.lock().unwrap() = list;
    let settings = SynthesizerSettings::new(sample_rate as i32);
    let synth = Synthesizer::new(&soundfont, &settings).map_err(|e| format!("synth init failed: {e:?}"))?;
    *current_soundfont.lock().unwrap() = Some(soundfont);

    let render = Renderer {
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
        master: MasterBus::new(sample_rate as f32),
        metronome,
        click_left: vec![0.0; SUB_BLOCK],
        click_right: vec![0.0; SUB_BLOCK],
    };

    let stream = match sample_format {
        SampleFormat::F32 => build::<f32>(&device, &config, render),
        SampleFormat::I16 => build::<i16>(&device, &config, render),
        SampleFormat::I32 => build::<i32>(&device, &config, render),
        SampleFormat::U16 => build::<u16>(&device, &config, render),
        other => return Err(format!("unsupported sample format {other}")),
    }?;
    stream.play().map_err(|e| format!("can't start stream: {e}"))?;
    Ok((stream, sample_rate, device_name, soundfont_label))
}

struct Renderer {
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
    /// Master volume, make-up gain and limiter: the same as exports use.
    master: MasterBus,
    metronome: MetronomeSettings,
    click_left: Vec<f32>,
    click_right: Vec<f32>,
}

impl Renderer {
    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.rx.try_recv() {
            let mut sink = SynthSink(&mut self.synth);
            match cmd {
                Command::SetSong(song, mix) => {
                    let (old_song, old_mix) = self.seq.set_song(song, mix, &mut sink);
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
                    let mut sink = SynthSink(&mut self.synth);
                    self.seq.resync(&mut sink);
                    if self.audition.is_playing() {
                        self.audition.resync(&mut sink);
                    }
                    continue;
                }
                Command::NoteOn { channel, key, velocity } => sink.note_on(channel, key, velocity),
                Command::NoteOff { channel, key } => sink.note_off(channel, key),
                Command::SetMetronome(m) => self.metronome = m,
            }
        }
    }

    fn fill<T: SizedSample + FromSample<f32>>(&mut self, out: &mut [T], channels: usize) {
        self.handle_commands();
        let gain = self.seq.master();
        let mut peak = 0f32;
        for chunk in out.chunks_mut(SUB_BLOCK * channels) {
            let frames = chunk.len() / channels;
            let mut sink = LiveSink { synth: &mut self.synth, click: &mut self.click, metronome: self.metronome };
            self.seq.advance(frames, self.sample_rate, &mut sink);
            self.audition.advance(frames, self.sample_rate, &mut sink);
            let (l, r) = (&mut self.left[..frames], &mut self.right[..frames]);
            self.synth.render(l, r);
            // The level meter reads what comes out of the limiter.
            peak = peak.max(self.master.process(l, r, gain));
            // The click, at its own volume and outside the level meter.
            let (cl, cr) = (&mut self.click_left[..frames], &mut self.click_right[..frames]);
            cl.fill(0.0);
            cr.fill(0.0);
            self.click.mix_into(cl, cr, self.metronome.volume);
            for (i, frame) in chunk.chunks_mut(channels).enumerate() {
                let (ls, rs) = (l[i] + cl[i], r[i] + cr[i]);
                for (c, s) in frame.iter_mut().enumerate() {
                    let v = match c {
                        0 => ls,
                        1 => rs,
                        _ => 0.0,
                    };
                    *s = T::from_sample(v);
                }
            }
        }
        self.shared.peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);
        self.shared.playing.store(self.seq.is_playing(), Ordering::Relaxed);
        self.shared.count_in.store(self.seq.count_in_beats(), Ordering::Relaxed);
        self.shared
            .tick_bits
            .store(self.seq.tick().to_bits(), Ordering::Relaxed);
        self.shared.auditioning.store(self.audition.is_playing(), Ordering::Relaxed);
        self.shared
            .audition_tick_bits
            .store(self.audition.tick().to_bits(), Ordering::Relaxed);
    }
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &StreamConfig,
    mut render: Renderer,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    if channels == 1 {
        return Err("mono output devices aren't supported yet".into());
    }
    device
        .build_output_stream(
            *config,
            move |data: &mut [T], _| render.fill(data, channels),
            |err| eprintln!("audio stream error: {err}"),
            None,
        )
        .map_err(|e| format!("can't open output stream: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use model::*;

    fn sf2() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/GeneralUser-GS.sf2")
    }

    /// Offline: the bundled SoundFont loads and a note produces audible output.
    #[test]
    fn soundfont_renders_audio() {
        let sf = Arc::new(SoundFont::new(&mut BufReader::new(File::open(sf2()).unwrap())).unwrap());
        let mut synth = Synthesizer::new(&sf, &SynthesizerSettings::new(48_000)).unwrap();
        synth.note_on(0, 60, 100);
        let (mut l, mut r) = (vec![0.0; 4800], vec![0.0; 4800]);
        synth.render(&mut l, &mut r);
        let peak = l.iter().chain(&r).fold(0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.01, "peak {peak}");
    }

    /// A file that isn't a SoundFont gives a readable error.
    #[test]
    fn rejects_non_soundfonts() {
        let bad = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let Err(err) = read_soundfont(&bad) else { panic!("a non-SoundFont was accepted") };
        assert!(err.contains("isn't a usable SoundFont"), "{err}");
        let (_, presets) = read_soundfont(&sf2()).unwrap();
        assert!(presets.len() > 100);
    }

    /// Needs an audio output device: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn engine_plays_through_device() {
        let engine = Engine::start(vec![sf2()], MetronomeSettings::default());
        for _ in 0..100 {
            if !matches!(*engine.status.lock().unwrap(), EngineStatus::Loading) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let status = engine.status.lock().unwrap().clone();
        assert!(matches!(status, EngineStatus::Ready { .. }), "{status:?}");
        let model = PlaybackModel {
            ppq: 960,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            meter_map: vec![],
            loop_region: Some(LoopRegion { start_tick: 0, end_tick: 3840 }),
            end_tick: 3840,
            master_volume: 0.3,
            tracks: vec![TrackIn {
                channel: 0, program: 0, mix: TrackMix { volume: 0.8, pan: 0.0, mute: false, solo: false, reverb: 0.3, chorus: 0.0 },
                notes: (0..4).map(|i| NoteIn { tick: i * 960, duration: 480, pitch: 60 + i as u8 * 4, velocity: 90 }).collect(),
                controls: vec![],
            }],
            no_clicks: false,
        };
        engine.set_playback_model(&model);
        engine.send(Command::Play);
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let tick = engine.shared.tick();
        println!("status {status:?}, tick after 1s: {tick}");
        assert!(engine.shared.playing.load(Ordering::Relaxed));
        // 120 bpm => 1920 ticks/s; allow for device start-up latency.
        assert!((1500.0..2100.0).contains(&tick), "tick {tick}");
        assert!(engine.shared.take_peak() > 0.001, "audible output");
        let presets = engine.presets.lock().unwrap();
        assert!(presets.iter().any(|p| p.bank == 0 && p.program == 0), "has a piano");
        assert!(presets.iter().any(|p| p.bank == 128), "has drum kits");
        drop(presets);

        // Audition: stops the song and loops on its own from tick 0.
        let song_tick = engine.shared.tick();
        let mut short = model.clone();
        short.loop_region = Some(LoopRegion { start_tick: 0, end_tick: 960 });
        short.end_tick = 960;
        engine.audition_start(&short);
        std::thread::sleep(std::time::Duration::from_millis(700));
        assert!(engine.shared.auditioning.load(Ordering::Relaxed));
        assert!(!engine.shared.playing.load(Ordering::Relaxed), "song paused");
        let at = engine.shared.audition_tick();
        assert!((0.0..960.0).contains(&at), "audition wrapped within the loop: {at}");
        assert!((engine.shared.tick() - song_tick).abs() < 200.0, "song kept its place");
        assert!(engine.shared.take_peak() > 0.001, "audition is audible");
        // Playing the song ends the audition.
        engine.send(Command::Play);
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!engine.shared.auditioning.load(Ordering::Relaxed));
        assert!(engine.shared.playing.load(Ordering::Relaxed));
        engine.send(Command::Stop);
        // Note preview.
        engine.send(Command::NoteOn { channel: 0, key: 64, velocity: 100 });
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(engine.shared.take_peak() > 0.001, "preview note is audible");
        engine.send(Command::NoteOff { channel: 0, key: 64 });
        println!("audition tick after 0.7s: {at}");

        // Switching SoundFont mid-song keeps playing, with instruments restored.
        engine.send(Command::Play);
        std::thread::sleep(std::time::Duration::from_millis(200));
        engine.load_soundfont(&sf2()).expect("reload");
        let _ = engine.shared.take_peak();
        std::thread::sleep(std::time::Duration::from_millis(1200));
        assert!(engine.shared.playing.load(Ordering::Relaxed));
        assert!(engine.shared.take_peak() > 0.001, "audible after the switch");
        // A file that isn't a SoundFont is refused and changes nothing.
        let bad = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        assert!(engine.load_soundfont(&bad).is_err());
        assert!(!engine.presets.lock().unwrap().is_empty());
        engine.send(Command::Stop);
    }
}

#[cfg(test)]
mod preset_dump {
    /// `cargo test dump_presets -- --ignored --nocapture` lists the bundled presets.
    #[test]
    #[ignore]
    fn dump_presets() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/GeneralUser-GS.sf2");
        let sf = rustysynth::SoundFont::new(&mut std::io::BufReader::new(std::fs::File::open(path).unwrap())).unwrap();
        for p in sf.get_presets() {
            if p.get_bank_number() == 0 || p.get_bank_number() == 128 {
                println!("{} {} {}", p.get_bank_number(), p.get_patch_number(), p.get_name());
            }
        }
    }
}

/// iOS: use the Playback audio category, so the synth is heard with the
/// ring/silent switch on (the default category is muted by it). Must run
/// before the output stream is opened.
#[cfg(target_os = "ios")]
pub fn ios_audio_session() {
    use objc2_avf_audio::{AVAudioSession, AVAudioSessionCategoryPlayback};
    // SAFETY: the shared session is a process-wide singleton; the category
    // constant is a static NSString provided by AVFAudio.
    unsafe {
        let session = AVAudioSession::sharedInstance();
        if let Some(category) = AVAudioSessionCategoryPlayback {
            if let Err(e) = session.setCategory_error(category) {
                eprintln!("couldn't set the audio session category: {e}");
            }
        }
        if let Err(e) = session.setActive_error(true) {
            eprintln!("couldn't activate the audio session: {e}");
        }
    }
}
