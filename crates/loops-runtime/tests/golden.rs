//! A bank in a game sounds like the project in the editor.

mod common;

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use common::{BANK, RATE, SOUNDFONT, content};
use loops_engine::metronome::MetronomeSettings;
use loops_engine::model::{JumpWhen, PlaybackModel};
use loops_engine::player::{self, Command, Controller, Player};
use loops_engine::render::{Pass, RenderJob, render};
use loops_engine::{master::MasterBus, sf2};
use loops_runtime::{Event, Runtime};

fn runtime() -> Runtime {
    let runtime = Runtime::new(RATE).unwrap();
    runtime.load_bank(&BANK).unwrap();
    runtime
}

fn hear(runtime: &Runtime, frames: usize) -> Vec<f32> {
    let mut out = vec![0.0; frames * 2];
    runtime.render(frames, |i, l, r| out[i * 2..][..2].copy_from_slice(&[l, r]));
    out
}

fn events(runtime: &Runtime) -> Vec<Event> {
    std::iter::from_fn(|| runtime.poll_event()).collect()
}

fn loudest(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |m, s| m.max(s.abs()))
}

/// Each song against the WAV the editor exports, sample by sample.
#[test]
fn a_song_matches_the_editors_export() {
    let soundfont = Arc::new(sf2::load(&SOUNDFONT).unwrap());
    let delay = MasterBus::new(RATE as f32).latency() * 2;
    for (i, mut song) in content().songs.into_iter().enumerate() {
        song.model.parameter_values = vec![0.25];
        // An export plays sections straight through; so does a bank without them.
        song.model.sections.clear();
        song.section_names.clear();
        let wav = render(RenderJob { soundfont: &soundfont, model: &song.model, pass: Pass::Song, cancel: &AtomicBool::new(false), progress: &mut |_| {} }).unwrap();
        let export: Vec<i32> = wav[44..].as_chunks().0.iter().map(|b| i32::from(i16::from_le_bytes(*b))).collect();

        let mut only = content();
        only.signals.clear();
        only.songs[i] = song;
        let runtime = Runtime::new(RATE).unwrap();
        runtime.load_bank(&loops_engine::bank::write(only, Some(&SOUNDFONT)).unwrap()).unwrap();
        runtime.play_song(i, JumpWhen::Now, 0.0);
        let heard = hear(&runtime, (export.len() + delay) / 2);
        assert!(export.len() > RATE as usize && loudest(&heard) > 0.05);
        let worst = heard[delay..].iter().zip(&export).map(|(h, e)| ((h * 32767.0).round() as i32 - e).abs()).max().unwrap();
        assert!(worst <= 2, "song {i} is off by {worst}");
    }
}

/// The player as the editor drives it: whole models with the sliders' values
/// in them, and the SoundFont uncut.
struct Editor {
    controller: Controller,
    player: Player,
    models: Vec<PlaybackModel>,
}

impl Editor {
    fn new() -> Editor {
        let soundfont = Arc::new(sf2::load(&SOUNDFONT).unwrap());
        let (controller, endpoint) = player::link();
        let player = Player::new(endpoint, player::synths(&soundfont, RATE, loops_engine::model::MAX_BUSES).unwrap(), RATE, MetronomeSettings::default());
        Editor { controller, player, models: content().songs.into_iter().map(|s| s.model).collect() }
    }

    fn model(&self, song: usize, danger: f32) -> PlaybackModel {
        PlaybackModel { parameter_values: vec![danger], ..self.models[song].clone() }
    }

    fn hear(&mut self, frames: usize) -> Vec<f32> {
        let mut out = Vec::with_capacity(frames * 2);
        self.player.render(frames, |_, l, r| out.extend([l, r]));
        out
    }
}

/// Signals fired in a game do, sample for sample, what they do in the editor.
#[test]
fn signals_match_the_editor() {
    let runtime = runtime();
    let mut editor = Editor::new();
    // The editor has had the project open, parameters at their defaults.
    editor.controller.set_playback_model(&editor.model(0, 0.25), 1);
    // Both have rendered as much, so the chorus is at the same point in its sweep.
    editor.hear(64);
    hear(&runtime, 64);
    let compare = |editor: &mut Editor, at: &str| {
        let (a, b) = (hear(&runtime, RATE as usize * 3), editor.hear(RATE as usize * 3));
        assert!(loudest(&a) > 0.01, "silent after {at}");
        assert!(a == b, "different after {at}");
    };
    let fire = |name: &str| runtime.signal(runtime.signal_id(name).unwrap());

    fire("explore");
    editor.controller.play_song(&editor.model(0, 0.25), 2, 0.0, JumpWhen::Now, 0.0);
    editor.controller.set_parameter(0, 0.6, Some(2.0));
    compare(&mut editor, "explore");

    fire("found");
    editor.controller.play_stinger(editor.model(2, 0.6), 960.0, JumpWhen::Bar, 0.4, false);
    compare(&mut editor, "found");

    fire("leave");
    editor.controller.send(Command::Jump(11520.0, JumpWhen::Bar));
    compare(&mut editor, "leave");

    fire("explore");
    editor.controller.play_song(&editor.model(0, 0.6), 3, 0.0, JumpWhen::Now, 0.0);
    editor.controller.set_parameter(0, 0.6, Some(2.0));
    compare(&mut editor, "explore again");

    fire("combat");
    editor.controller.play_song(&editor.model(1, 0.6), 4, 0.0, JumpWhen::Bar, 0.5);
    editor.controller.set_parameter(0, 1.0, Some(1.0));
    compare(&mut editor, "combat");

    fire("quiet");
    editor.controller.stop(0.3);
    compare(&mut editor, "quiet");
}

#[test]
fn says_what_happens() {
    let runtime = runtime();
    let (town, battle) = (runtime.song_id("Town").unwrap(), runtime.song_id("Battle").unwrap());
    let looped = runtime.section_id(town, "Loop").unwrap();
    runtime.signal(runtime.signal_id("explore").unwrap());
    hear(&runtime, RATE as usize * 7);
    let heard = events(&runtime);
    assert_eq!(heard[..4], [
        Event::SignalHandled { signal: 0 },
        Event::SongStarted { song: town },
        Event::SectionStarted { song: town, section: 0 },
        Event::Beat { song: town, bar: 1, beat: 1 },
    ]);
    // At 2 s, and again when it loops at 6 s.
    assert_eq!(heard.iter().filter(|e| **e == Event::SectionStarted { song: town, section: looped }).count(), 2);
    runtime.signal(runtime.signal_id("combat").unwrap());
    hear(&runtime, RATE as usize * 2);
    let heard = events(&runtime);
    let ended = heard.iter().position(|e| *e == Event::SongEnded { song: town }).unwrap();
    assert_eq!(heard[ended + 1], Event::SongStarted { song: battle });
    assert_eq!(runtime.song_id("Nowhere"), None);
}

#[test]
fn pausing_holds_the_music() {
    let (a, b) = (runtime(), runtime());
    for r in [&a, &b] {
        r.signal(0);
        hear(r, 10_000);
    }
    a.set_paused(true);
    let fading = hear(&a, 4096);
    assert!(loudest(&fading[2000..]) == 0.0, "still sounding");
    assert!(loudest(&hear(&a, 50_000)) == 0.0);
    a.set_paused(false);
    // The 10 ms it took to fall silent have been played.
    hear(&b, 441);
    let (x, y) = (hear(&a, 4096), hear(&b, 4096));
    assert!(x[2000..] == y[2000..], "it didn't carry on from there");
}

#[test]
fn another_bank_takes_over() {
    let runtime = Runtime::new(RATE).unwrap();
    assert!(hear(&runtime, 100).iter().all(|s| *s == 0.0));
    assert_eq!(runtime.song_id("Town"), None);
    // Without sounds: silent until it gets some.
    let bare = loops_engine::bank::write(content(), None).unwrap();
    runtime.load_bank(&bare).unwrap();
    runtime.signal(0);
    assert!(loudest(&hear(&runtime, 10_000)) == 0.0);
    runtime.load_soundfont(&SOUNDFONT).unwrap();
    runtime.signal(0);
    assert!(loudest(&hear(&runtime, 10_000)) > 0.01);
    // A bad one changes nothing.
    assert!(runtime.load_bank(b"LOOPSBNK").is_err() && runtime.load_soundfont(b"RIFF").is_err());
    assert!(loudest(&hear(&runtime, 10_000)) > 0.01);
    // Loaded twice before the audio thread looks: the last one counts, and it's silent until asked.
    runtime.load_bank(&BANK).unwrap();
    runtime.load_bank(&BANK).unwrap();
    hear(&runtime, 1000);
    assert!(loudest(&hear(&runtime, 10_000)) == 0.0);
    runtime.signal(0);
    assert!(loudest(&hear(&runtime, 10_000)) > 0.01);
    // Back to one without sounds: it uses the game's.
    runtime.load_bank(&bare).unwrap();
    runtime.signal(0);
    hear(&runtime, 1000);
    assert!(loudest(&hear(&runtime, 10_000)) > 0.01);
}
