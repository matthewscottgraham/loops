mod engine;
mod files;
mod settings;

use std::time::Duration;

use engine::model::{MixerModel, PlaybackModel};
use engine::{Command, Engine, EngineStatus, PresetInfo};
use serde::Serialize;
use tauri::path::BaseDirectory;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};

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

fn bundled_soundfont(app: &tauri::AppHandle) -> tauri::Result<std::path::PathBuf> {
    app.path().resolve("resources/GeneralUser-GS.sf2", BaseDirectory::Resource)
}

/// Pick a .sf2 file and switch to it (remembered for next time).
/// Returns false if the dialog was cancelled.
#[tauri::command]
async fn choose_soundfont(app: tauri::AppHandle, engine: State<'_, Engine>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = app.dialog().file().add_filter("SoundFont", &["sf2"]).blocking_pick_file() else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    engine.load_soundfont(&path)?;
    settings::update(&app, |s| s.soundfont = Some(path))?;
    Ok(true)
}

/// Go back to the bundled GeneralUser GS.
#[tauri::command]
async fn use_bundled_soundfont(app: tauri::AppHandle, engine: State<'_, Engine>) -> Result<(), String> {
    let path = bundled_soundfont(&app).map_err(|e| e.to_string())?;
    engine.load_soundfont(&path)?;
    settings::update(&app, |s| s.soundfont = None)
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

/// Rebuild the menu bar (after the recent-projects list changes).
pub(crate) fn refresh_menu(app: &tauri::AppHandle) {
    match build_menu(app) {
        Ok(menu) => {
            let _ = app.set_menu(menu);
        }
        Err(e) => eprintln!("couldn't rebuild the menu: {e}"),
    }
}

/// File → Open Recent: the projects from the settings, then Clear Menu.
fn recent_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let recent = settings::load(app).recent;
    let menu = Submenu::new(app, "Open Recent", true)?;
    for (i, path) in recent.iter().enumerate() {
        let label = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        menu.append(&MenuItem::with_id(app, format!("recent:{i}"), label, true, None::<&str>)?)?;
    }
    if !recent.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "clear-recent", "Clear Menu", !recent.is_empty(), None::<&str>)?)?;
    Ok(menu)
}

/// App menu. Undo/Redo are custom items that act on the project history
/// (emitted to the UI as `menu` events), not the webview's text undo.
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_menu = Submenu::with_items(
        app,
        "Loops",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some("About Loops"),
                Some(AboutMetadata {
                    name: Some("Loops".into()),
                    version: Some(app.package_info().version.to_string()),
                    comments: Some("A sketchpad for loops and song ideas.".into()),
                    credits: Some("Sounds: GeneralUser GS by S. Christian Collins.".into()),
                    ..Default::default()
                }),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "choose-soundfont", "Choose SoundFont…", true, None::<&str>)?,
            &MenuItem::with_id(app, "bundled-soundfont", "Use Built-in SoundFont", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            // Custom so unsaved changes can be dealt with first.
            &MenuItem::with_id(app, "quit", "Quit Loops", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &MenuItem::with_id(app, "new", "New", true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(app, "open", "Open…", true, Some("CmdOrCtrl+O"))?,
            &recent_menu(app)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "save", "Save", true, Some("CmdOrCtrl+S"))?,
            &MenuItem::with_id(app, "save-as", "Save As…", true, Some("CmdOrCtrl+Shift+S"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "import-midi", "Import MIDI…", true, Some("CmdOrCtrl+I"))?,
            &MenuItem::with_id(app, "import-tuxguitar", "Import TuxGuitar…", true, Some("CmdOrCtrl+Shift+I"))?,
            &MenuItem::with_id(app, "export-midi", "Export MIDI…", true, Some("CmdOrCtrl+Shift+E"))?,
            &MenuItem::with_id(app, "export-loop", "Export Selected Loop as MIDI…", true, None::<&str>)?,
            &MenuItem::with_id(app, "export-region", "Export Loop Region as MIDI…", true, None::<&str>)?,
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
            &MenuItem::with_id(app, "extract-loop", "Extract Loop from Loop Region", true, Some("CmdOrCtrl+E"))?,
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
    let help_menu = Submenu::with_items(
        app,
        "Help",
        true,
        &[&MenuItem::with_id(app, "shortcuts", "Keyboard Shortcuts", true, Some("CmdOrCtrl+/"))?],
    )?;
    Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &clip_menu, &window_menu, &help_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(files::Files::default())
        .on_window_event(|window, event| {
            // Closing the window with unsaved changes: let the UI ask first.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if files::is_dirty(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.emit("menu", "close-requested");
                }
            }
        })
        .setup(|app| {
            app.state::<files::Files>().set_app(app.handle().clone());
            app.set_menu(build_menu(app.handle())?)?;
            app.on_menu_event(|app, event| {
                let id = event.id().as_ref();
                // Everything custom goes to the UI; predefined items (copy, hide…) handle themselves.
                if !id.is_empty() {
                    let _ = app.emit("menu", id);
                }
            });

            let bundled = bundled_soundfont(app.handle())?;
            // The user's chosen SoundFont if there is one, falling back to the bundled one.
            let mut soundfonts: Vec<_> = settings::load(app.handle()).soundfont.into_iter().collect();
            soundfonts.push(bundled);
            let engine = Engine::start(soundfonts);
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
            preview_note,
            choose_soundfont,
            files::take_opened_file,
            use_bundled_soundfont,
            files::open_file,
            files::save_file,
            files::ask_unsaved,
            files::show_message,
            files::set_document,
            files::exit_app,
            files::open_recent,
            files::clear_recent,
            files::write_recovery,
            files::clear_recovery,
            files::take_recovery,
            files::ask
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // Quitting from the Dock or at logout: same unsaved-changes check.
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() && files::is_dirty(app) {
                    api.prevent_exit();
                    let _ = app.emit("menu", "close-requested");
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                for path in urls.iter().filter_map(|u| u.to_file_path().ok()) {
                    files::file_opened(app, path);
                }
            }
            _ => {}
        });
}
