//! Audio engine: owns the output stream, the SoundFont synth and the
//! sequencer. Control threads talk to it through a command channel; the
//! audio callback reports position through atomics.

pub mod model;
pub mod sequencer;

use std::fs::File;
use std::io::BufReader;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use crossbeam_channel::{Receiver, Sender};
use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::Serialize;

use model::CompiledSong;
use sequencer::{MidiSink, Sequencer};

/// Frames rendered per sequencer step; bounds event timing jitter
/// (~1.3 ms at 48 kHz).
const SUB_BLOCK: usize = 64;

pub enum Command {
    SetSong(Arc<CompiledSong>),
    Play,
    Stop,
    Seek(f64),
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum EngineStatus {
    Loading,
    Ready { sample_rate: u32, device: String },
    Error { message: String },
}

/// Values the audio thread publishes for the UI.
pub struct Shared {
    pub playing: AtomicBool,
    tick_bits: AtomicU64,
}

impl Shared {
    pub fn tick(&self) -> f64 {
        f64::from_bits(self.tick_bits.load(Ordering::Relaxed))
    }
}

/// Handle held in Tauri state. Cheap to use from any thread.
pub struct Engine {
    tx: Sender<Command>,
    garbage_rx: Receiver<Arc<CompiledSong>>,
    pub shared: Arc<Shared>,
    pub status: Arc<Mutex<EngineStatus>>,
}

impl Engine {
    /// Starts the engine thread: loads the SoundFont, opens the default
    /// output device and keeps the stream alive for the app's lifetime.
    pub fn start(soundfont_path: PathBuf) -> Engine {
        let (tx, rx) = crossbeam_channel::unbounded::<Command>();
        let (garbage_tx, garbage_rx) = crossbeam_channel::unbounded();
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(false),
            tick_bits: AtomicU64::new(0f64.to_bits()),
        });
        let status = Arc::new(Mutex::new(EngineStatus::Loading));

        let thread_shared = shared.clone();
        let thread_status = status.clone();
        std::thread::Builder::new()
            .name("audio-engine".into())
            .spawn(move || {
                match open_stream(&soundfont_path, rx, garbage_tx, thread_shared) {
                    Ok((stream, sample_rate, device)) => {
                        *thread_status.lock().unwrap() = EngineStatus::Ready { sample_rate, device };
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

        Engine { tx, garbage_rx, shared, status }
    }

    pub fn send(&self, cmd: Command) {
        // Old songs come back from the audio thread to be freed here.
        while self.garbage_rx.try_recv().is_ok() {}
        let _ = self.tx.send(cmd);
    }
}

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

fn open_stream(
    soundfont_path: &PathBuf,
    rx: Receiver<Command>,
    garbage_tx: Sender<Arc<CompiledSong>>,
    shared: Arc<Shared>,
) -> Result<(cpal::Stream, u32, String), String> {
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

    let mut reader = BufReader::new(
        File::open(soundfont_path)
            .map_err(|e| format!("can't open SoundFont {}: {e}", soundfont_path.display()))?,
    );
    let soundfont = Arc::new(SoundFont::new(&mut reader).map_err(|e| format!("bad SoundFont: {e:?}"))?);
    let settings = SynthesizerSettings::new(sample_rate as i32);
    let synth = Synthesizer::new(&soundfont, &settings).map_err(|e| format!("synth init failed: {e:?}"))?;

    let render = Renderer {
        synth,
        seq: Sequencer::new(),
        rx,
        garbage_tx,
        shared,
        sample_rate: sample_rate as f64,
        left: vec![0.0; SUB_BLOCK],
        right: vec![0.0; SUB_BLOCK],
    };

    let stream = match sample_format {
        SampleFormat::F32 => build::<f32>(&device, &config, render),
        SampleFormat::I16 => build::<i16>(&device, &config, render),
        SampleFormat::I32 => build::<i32>(&device, &config, render),
        SampleFormat::U16 => build::<u16>(&device, &config, render),
        other => return Err(format!("unsupported sample format {other}")),
    }?;
    stream.play().map_err(|e| format!("can't start stream: {e}"))?;
    Ok((stream, sample_rate, device_name))
}

struct Renderer {
    synth: Synthesizer,
    seq: Sequencer,
    rx: Receiver<Command>,
    garbage_tx: Sender<Arc<CompiledSong>>,
    shared: Arc<Shared>,
    sample_rate: f64,
    left: Vec<f32>,
    right: Vec<f32>,
}

impl Renderer {
    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.rx.try_recv() {
            let mut sink = SynthSink(&mut self.synth);
            match cmd {
                Command::SetSong(song) => {
                    let old = self.seq.set_song(song, &mut sink);
                    let _ = self.garbage_tx.try_send(old);
                }
                Command::Play => self.seq.play(),
                Command::Stop => self.seq.stop(&mut sink),
                Command::Seek(tick) => self.seq.seek(tick, &mut sink),
            }
        }
    }

    fn fill<T: SizedSample + FromSample<f32>>(&mut self, out: &mut [T], channels: usize) {
        self.handle_commands();
        let gain = self.seq.song().master_volume;
        for chunk in out.chunks_mut(SUB_BLOCK * channels) {
            let frames = chunk.len() / channels;
            self.seq
                .advance(frames, self.sample_rate, &mut SynthSink(&mut self.synth));
            let (l, r) = (&mut self.left[..frames], &mut self.right[..frames]);
            self.synth.render(l, r);
            for (i, frame) in chunk.chunks_mut(channels).enumerate() {
                let (ls, rs) = (l[i] * gain, r[i] * gain);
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
        self.shared.playing.store(self.seq.is_playing(), Ordering::Relaxed);
        self.shared
            .tick_bits
            .store(self.seq.tick().to_bits(), Ordering::Relaxed);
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
            config.clone(),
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

    /// Needs an audio output device: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn engine_plays_through_device() {
        let engine = Engine::start(sf2());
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
            loop_region: Some(LoopRegion { start_tick: 0, end_tick: 3840 }),
            end_tick: 3840,
            master_volume: 0.3,
            tracks: vec![TrackIn {
                channel: 0, program: 0, volume: 0.8, pan: 0.0, mute: false, solo: false,
                notes: (0..4).map(|i| NoteIn { tick: i * 960, duration: 480, pitch: 60 + i as u8 * 4, velocity: 90 }).collect(),
            }],
        };
        engine.send(Command::SetSong(Arc::new(CompiledSong::compile(&model))));
        engine.send(Command::Play);
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let tick = engine.shared.tick();
        println!("status {status:?}, tick after 1s: {tick}");
        assert!(engine.shared.playing.load(Ordering::Relaxed));
        // 120 bpm => 1920 ticks/s; allow for device start-up latency.
        assert!((1500.0..2100.0).contains(&tick), "tick {tick}");
        engine.send(Command::Stop);
    }
}
