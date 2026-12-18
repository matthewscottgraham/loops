//! The app's audio output: opens the default device with cpal and has its
//! callback pull frames from a `loops_engine` player. Everything musical
//! (sequencer, synth, master bus) lives in the `loops-engine` crate; this
//! module only loads SoundFonts from disk and keeps the stream alive.

use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use rustysynth::SoundFont;
use serde::Serialize;

use loops_engine::metronome::MetronomeSettings;
use loops_engine::model::{JumpWhen, MixerModel, PlaybackModel, MAX_BUSES};
use loops_engine::player::{self, Controller, Endpoint, Player, Shared};
use loops_engine::soundfont::{self, PresetInfo};

pub use loops_engine::player::Command;
pub use loops_engine::render;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum EngineStatus {
    Loading,
    Ready { sample_rate: u32, device: String, soundfont: String },
    Error { message: String },
}

/// Handle held in Tauri state. Cheap to use from any thread.
pub struct Engine {
    controller: Controller,
    pub shared: Arc<Shared>,
    pub status: Arc<Mutex<EngineStatus>>,
    pub presets: Arc<Mutex<Vec<PresetInfo>>>,
    /// The SoundFont being played, for rendering to a file.
    soundfont: Arc<Mutex<Option<Loaded>>>,
}

/// A SoundFont in use and the file it came from.
#[derive(Clone)]
struct Loaded {
    soundfont: Arc<SoundFont>,
    path: PathBuf,
}

impl Engine {
    /// Starts the engine thread: loads the SoundFont, opens the default
    /// output device and keeps the stream alive for the app's lifetime.
    /// Start with the first SoundFont in `soundfonts` that loads, and the
    /// metronome as it was left.
    pub fn start(soundfonts: Vec<PathBuf>, metronome: MetronomeSettings) -> Engine {
        let (controller, endpoint) = player::link();
        let shared = controller.shared().clone();
        let status = Arc::new(Mutex::new(EngineStatus::Loading));
        let presets = Arc::new(Mutex::new(Vec::new()));
        let soundfont = Arc::new(Mutex::new(None));

        let thread_soundfont = soundfont.clone();
        let thread_status = status.clone();
        let thread_presets = presets.clone();
        std::thread::Builder::new()
            .name("audio-engine".into())
            .spawn(move || {
                match open_stream(StreamSetup { soundfonts: &soundfonts, endpoint, presets: thread_presets, current_soundfont: thread_soundfont, metronome }) {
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

        Engine { controller, shared, status, presets, soundfont }
    }

    pub fn send(&self, cmd: Command) {
        self.controller.send(cmd);
    }

    /// Glide a parameter to a value (0–1), over `seconds` if given; bad indices and values are ignored.
    pub fn set_parameter(&self, index: usize, value: f32, seconds: Option<f32>) {
        self.controller.set_parameter(index, value, seconds);
    }

    /// Compile and swap in a song (notes, tempo, loop, mix); `song` is the UI's number for it.
    pub fn set_playback_model(&self, model: &PlaybackModel, song: u32) {
        self.controller.set_playback_model(model, song);
    }

    /// Start another song from `tick` at the moment `when` says, crossing over in `fade` seconds.
    pub fn play_song(&self, model: &PlaybackModel, song: u32, tick: f64, when: JumpWhen, fade: f32) {
        self.controller.play_song(model, song, tick, when, fade);
    }

    /// Play a song once over the music, its tick `hit` landing on the `when` point.
    pub fn play_stinger(&self, model: PlaybackModel, hit: f64, when: JumpWhen, duck_to: f32, own_tempo: bool) {
        self.controller.play_stinger(model, hit, when, duck_to, own_tempo);
    }

    /// Stop after fading out over `seconds` (0: at once).
    pub fn stop(&self, seconds: f32) {
        self.controller.stop(seconds);
    }

    /// Start looping a single clip (sent as a one-track model with a loop region).
    pub fn audition_start(&self, model: &PlaybackModel) {
        self.controller.audition_start(model);
    }

    pub fn audition_update(&self, model: &PlaybackModel) {
        self.controller.audition_update(model);
    }

    /// Load another SoundFont and switch to it without stopping playback.
    /// Blocks while the file loads; call off the main thread.
    pub fn load_soundfont(&self, path: &Path) -> Result<(), String> {
        let sample_rate = match &*self.status.lock().unwrap() {
            EngineStatus::Ready { sample_rate, .. } => *sample_rate,
            _ => return Err("The audio engine isn't running.".into()),
        };
        let (soundfont, list) = read_soundfont(path)?;
        let synths = player::synths(&soundfont, sample_rate, MAX_BUSES)
            .map_err(|e| format!("This SoundFont can't be used: {e:?}"))?;
        *self.presets.lock().unwrap() = list;
        *self.soundfont.lock().unwrap() = Some(Loaded { soundfont, path: path.to_path_buf() });
        if let EngineStatus::Ready { soundfont, .. } = &mut *self.status.lock().unwrap() {
            *soundfont = soundfont_name(path);
        }
        self.controller.set_synths(synths);
        Ok(())
    }

    /// The SoundFont being played (None until the engine has started).
    pub fn soundfont(&self) -> Option<Arc<SoundFont>> {
        self.soundfont.lock().unwrap().as_ref().map(|l| l.soundfont.clone())
    }

    /// The file it came from.
    pub fn soundfont_path(&self) -> Option<PathBuf> {
        self.soundfont.lock().unwrap().as_ref().map(|l| l.path.clone())
    }

    /// Metronome on/off, click volume and count-in (the next Play counts in).
    pub fn set_metronome(&self, metronome: MetronomeSettings) {
        self.controller.set_metronome(metronome);
    }

    /// Fast path for fader/mute/solo changes: no recompilation.
    pub fn set_mixer(&self, mixer: &MixerModel, song: u32) {
        self.controller.set_mixer(mixer, song);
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
    let list = soundfont::presets(&soundfont);
    Ok((soundfont, list))
}

/// What the audio thread starts with.
struct StreamSetup<'a> {
    soundfonts: &'a [PathBuf],
    endpoint: Endpoint,
    presets: Arc<Mutex<Vec<PresetInfo>>>,
    current_soundfont: Arc<Mutex<Option<Loaded>>>,
    metronome: MetronomeSettings,
}

fn open_stream(setup: StreamSetup) -> Result<(cpal::Stream, u32, String, String), String> {
    let StreamSetup { soundfonts, endpoint, presets, current_soundfont, metronome } = setup;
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
        loaded = read_soundfont(path).map(|(soundfont, list)| (Loaded { soundfont, path: path.clone() }, list));
        match &loaded {
            Ok(_) => break,
            Err(e) => eprintln!("{e}"),
        }
    }
    let (loaded, list) = loaded?;
    let soundfont_label = soundfont_name(&loaded.path);
    *presets.lock().unwrap() = list;
    let synths = player::synths(&loaded.soundfont, sample_rate, MAX_BUSES).map_err(|e| format!("synth init failed: {e:?}"))?;
    *current_soundfont.lock().unwrap() = Some(loaded);

    let player = Player::new(endpoint, synths, sample_rate, metronome);
    let stream = match sample_format {
        SampleFormat::F32 => build::<f32>(&device, &config, player),
        SampleFormat::I16 => build::<i16>(&device, &config, player),
        SampleFormat::I32 => build::<i32>(&device, &config, player),
        SampleFormat::U16 => build::<u16>(&device, &config, player),
        other => return Err(format!("unsupported sample format {other}")),
    }?;
    stream.play().map_err(|e| format!("can't start stream: {e}"))?;
    Ok((stream, sample_rate, device_name, soundfont_label))
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &StreamConfig,
    mut player: Player,
) -> Result<cpal::Stream, String> {
    let channels = config.channels as usize;
    if channels == 1 {
        return Err("mono output devices aren't supported yet".into());
    }
    device
        .build_output_stream(
            *config,
            move |data: &mut [T], _| {
                let frames = data.len() / channels;
                player.render(frames, |i, l, r| {
                    let frame = &mut data[i * channels..(i + 1) * channels];
                    frame[0] = T::from_sample(l);
                    frame[1] = T::from_sample(r);
                    for s in &mut frame[2..] {
                        *s = T::from_sample(0.0f32);
                    }
                });
            },
            |err| eprintln!("audio stream error: {err}"),
            None,
        )
        .map_err(|e| format!("can't open output stream: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use loops_engine::model::*;
    use std::sync::atomic::Ordering;

    fn sf2() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/GeneralUser-GS.sf2")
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
                bus: 0,
            }],
            no_clicks: false,
            master_controls: vec![],
            echo: None,
            buses: vec![],
            sections: vec![],
            parameter_values: vec![],
            mappings: vec![],
        };
        engine.set_playback_model(&model, 1);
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
