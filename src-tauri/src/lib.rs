mod engine;

use std::time::Duration;

use engine::model::{MixerModel, PlaybackModel};
use engine::{Command, Engine, EngineStatus, PresetInfo};
use serde::Serialize;
use tauri::path::BaseDirectory;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, State};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransportEvent {
    playing: bool,
    tick: f64,
    /// Looping a single clip (piano roll audition).
    auditioning: bool,
    audition_tick: f64,
    /// Peak output level (linear, 0-1+) since the previous event.
    peak: f32,
}

#[tauri::command]
fn engine_status(engine: State<Engine>) -> EngineStatus {
    engine.status.lock().unwrap().clone()
}

#[tauri::command]
fn set_playback_model(engine: State<Engine>, model: PlaybackModel) {
    engine.set_playback_model(&model);
}

#[tauri::command]
fn set_mixer(engine: State<Engine>, mixer: MixerModel) {
    engine.set_mixer(&mixer);
}

#[tauri::command]
fn soundfont_presets(engine: State<Engine>) -> Vec<PresetInfo> {
    engine.presets.lock().unwrap().clone()
}

#[tauri::command]
fn audition_start(engine: State<Engine>, model: PlaybackModel) {
    engine.audition_start(&model);
}

#[tauri::command]
fn audition_update(engine: State<Engine>, model: PlaybackModel) {
    engine.audition_update(&model);
}

#[tauri::command]
fn audition_stop(engine: State<Engine>) {
    engine.send(Command::AuditionStop);
}

#[tauri::command]
fn preview_note(engine: State<Engine>, channel: u8, key: u8, velocity: u8, on: bool) {
    let (channel, key) = (channel.min(15), key.min(127));
    engine.send(if on {
        Command::NoteOn { channel, key, velocity: velocity.clamp(1, 127) }
    } else {
        Command::NoteOff { channel, key }
    });
}

#[tauri::command]
fn play(engine: State<Engine>) {
    engine.send(Command::Play);
}

#[tauri::command]
fn stop(engine: State<Engine>) {
    engine.send(Command::Stop);
}

#[tauri::command]
fn seek(engine: State<Engine>, tick: f64) {
    engine.send(Command::Seek(tick));
}

/// App menu. Undo/Redo are custom items that act on the project history
/// (emitted to the UI as `menu` events), not the webview's text undo.
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_menu = Submenu::with_items(
        app,
        "17t Looper",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &MenuItem::with_id(app, "undo", "Undo", true, Some("CmdOrCtrl+Z"))?,
            &MenuItem::with_id(app, "redo", "Redo", true, Some("CmdOrCtrl+Shift+Z"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            // Custom so it can select clips when no text field is focused.
            &MenuItem::with_id(app, "select-all", "Select All", true, Some("CmdOrCtrl+A"))?,
        ],
    )?;
    let clip_menu = Submenu::with_items(
        app,
        "Clip",
        true,
        &[
            &MenuItem::with_id(app, "duplicate", "Duplicate", true, Some("CmdOrCtrl+D"))?,
            &MenuItem::with_id(app, "split", "Split at Playhead", true, Some("CmdOrCtrl+T"))?,
            &MenuItem::with_id(app, "make-unique", "Make Unique", true, Some("CmdOrCtrl+U"))?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu, &clip_menu, &window_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            app.set_menu(build_menu(app.handle())?)?;
            app.on_menu_event(|app, event| {
                let id = event.id().as_ref();
                if matches!(id, "undo" | "redo" | "select-all" | "duplicate" | "split" | "make-unique") {
                    let _ = app.emit("menu", id);
                }
            });

            let sf2 = app
                .path()
                .resolve("resources/GeneralUser-GS.sf2", BaseDirectory::Resource)?;
            let engine = Engine::start(sf2);
            let shared = engine.shared.clone();
            app.manage(engine);

            // Publish the playhead and output level ~30x/second while playing
            // (plus one final update when playback stops).
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut was_active = false;
                loop {
                    std::thread::sleep(Duration::from_millis(33));
                    let playing = shared.playing.load(std::sync::atomic::Ordering::Relaxed);
                    let auditioning = shared.auditioning.load(std::sync::atomic::Ordering::Relaxed);
                    let active = playing || auditioning;
                    if active || was_active {
                        let _ = handle.emit(
                            "transport",
                            TransportEvent {
                                playing,
                                tick: shared.tick(),
                                auditioning,
                                audition_tick: shared.audition_tick(),
                                peak: shared.take_peak(),
                            },
                        );
                    }
                    was_active = active;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            set_playback_model,
            set_mixer,
            soundfont_presets,
            play,
            stop,
            seek,
            audition_start,
            audition_update,
            audition_stop,
            preview_note
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
