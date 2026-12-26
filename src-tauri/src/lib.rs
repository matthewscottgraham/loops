mod atomic;
mod engine;
mod files;
mod frame;
mod i18n;
mod package;
mod settings;
mod updates;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use loops_engine::bank::{self, BankContent};
use loops_engine::model::{JumpWhen, MixerModel, PlaybackModel};
use loops_engine::metronome::MetronomeSettings;
use loops_engine::soundfont::PresetInfo;
use loops_engine::stinger::StingerState;
use engine::{render, Command, Engine, EngineStatus};
use serde::Serialize;
use tauri::path::BaseDirectory;
#[cfg(desktop)]
use tauri::menu::{AboutMetadata, CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(desktop)]
use i18n::tr;
use tauri::ipc::{Channel, Response};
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
    /// Count-in beats still to play (0 when not counting in).
    count_in: u32,
    /// A requested jump waiting to happen: [at tick, to tick].
    pending_jump: Option<[f64; 2]>,
    /// The UI's number for the song playing, and for one waiting to start
    /// (`pending_jump` then says when, and where in that song).
    song: u32,
    pending_song: Option<u32>,
    /// A stinger waiting or playing: "waiting", "playing" or none.
    stinger: Option<&'static str>,
    /// The song's tempo now, with the parameters driving it.
    bpm: f32,
}

#[tauri::command]
fn engine_status(engine: State<Engine>) -> EngineStatus {
    engine.status.lock().unwrap().clone()
}

#[tauri::command]
fn set_playback_model(engine: State<Engine>, model: PlaybackModel, song: u32) {
    engine.set_playback_model(&model, song);
}

/// Start another song (or section) at the next beat, bar or section end (or
/// now), crossing over from the one playing in `fade` seconds (0: a cut).
#[tauri::command]
fn play_song(engine: State<Engine>, model: PlaybackModel, song: u32, tick: f64, when: JumpWhen, fade: f32) {
    engine.play_song(&model, song, tick, when, fade);
}

/// Play a song once over the music, its tick `hit` landing on the next beat,
/// bar or section end it can reach; the music goes to `duck_to` of its level.
#[tauri::command]
fn play_stinger(engine: State<Engine>, model: PlaybackModel, hit: f64, when: JumpWhen, duck_to: f32, own_tempo: bool) {
    engine.play_stinger(model, hit, when, duck_to, own_tempo);
}

#[tauri::command]
fn set_mixer(engine: State<Engine>, mixer: MixerModel, song: u32) {
    engine.set_mixer(&mixer, song);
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

/// Most the licences file may be: it's ours, but a cap keeps a bad bundle from
/// pushing an enormous string over IPC.
const MAX_LICENSES_BYTES: u64 = 8 * 1024 * 1024;

/// The licences of everything bundled with the app, for Acknowledgements.
/// scripts/third-party-licenses.mjs writes the file; tauri.conf.json bundles it.
#[tauri::command]
async fn third_party_licenses(app: tauri::AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .resolve("resources/THIRD-PARTY-LICENSES.txt", BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    let size = std::fs::metadata(&path).map_err(|e| format!("Couldn't find the licences: {e}"))?.len();
    if size > MAX_LICENSES_BYTES {
        return Err("The licences file is too large to show.".into());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("Couldn't read the licences: {e}"))
}

/// Pick a .sf2 file and switch to it (remembered for next time).
/// Returns false if the dialog was cancelled.
#[tauri::command]
async fn choose_soundfont(app: tauri::AppHandle, engine: State<'_, Engine>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = files::answer(|done| app.dialog().file().add_filter("SoundFont", &["sf2"]).pick_file(done)).await.flatten() else {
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

/// One audio export at a time; `cancel_render` stops it.
#[derive(Default)]
struct Renders {
    busy: AtomicBool,
    cancel: Arc<AtomicBool>,
}

/// Clears `busy` when the render ends, however it ends.
struct Busy<'a>(&'a AtomicBool);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Render the model to a WAV file and return its bytes (empty if cancelled).
/// `loop_pass` renders one pass of a loop that joins up when repeated;
/// otherwise the song with its reverb tail. Reports 0–1 on `progress`.
#[tauri::command]
async fn render_audio(
    engine: State<'_, Engine>,
    renders: State<'_, Renders>,
    model: PlaybackModel,
    loop_pass: bool,
    progress: Channel<f32>,
) -> Result<Response, String> {
    let soundfont = engine.soundfont().ok_or("The audio engine isn't running, so there's nothing to render with.")?;
    if renders.busy.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
        return Err("An audio export is already running.".into());
    }
    let _busy = Busy(&renders.busy);
    renders.cancel.store(false, Ordering::Relaxed);
    let cancel = renders.cancel.clone();
    let pass = if loop_pass { render::Pass::Loop } else { render::Pass::Song };
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut report = |p: f32| {
            let _ = progress.send(p);
        };
        render::render(render::RenderJob { soundfont: &soundfont, model: &model, pass, cancel: &cancel, progress: &mut report })
    })
    .await
    .map_err(|e| format!("The export stopped unexpectedly: {e}"))?;
    match result {
        Ok(wav) => Ok(Response::new(wav)),
        Err(render::RenderError::Cancelled) => Ok(Response::new(Vec::new())),
        Err(render::RenderError::Refused(message)) => Err(message),
    }
}

#[tauri::command]
fn cancel_render(renders: State<Renders>) {
    renders.cancel.store(true, Ordering::Relaxed);
}

/// Make a `.loopsbank` for games: the project's songs, parameters and
/// signals, with the sounds they use from the SoundFont in use.
#[tauri::command]
async fn export_bank(engine: State<'_, Engine>, content: BankContent) -> Result<Response, String> {
    let path = engine.soundfont_path().ok_or("The audio engine isn't running, so there are no sounds to put in the bank.")?;
    let made = tauri::async_runtime::spawn_blocking(move || {
        let soundfont = std::fs::read(&path).map_err(|e| format!("Can't read the SoundFont {}: {e}", path.display()))?;
        bank::write(content, Some(&soundfont)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("The export stopped unexpectedly: {e}"))?;
    made.map(Response::new)
}

/// The metronome as it was left.
#[tauri::command]
fn metronome(app: tauri::AppHandle) -> MetronomeSettings {
    settings::load(&app).metronome.sanitized()
}

const APPEARANCES: [&str; 3] = ["system", "light", "dark"];

/// The appearance last ticked (an index into APPEARANCES), so a rebuilt menu
/// (a new language, a changed Open Recent list) ticks it again.
static TICKED_APPEARANCE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A check item anywhere in the menu tree (`Menu::get` only looks at the top level).
#[cfg(desktop)]
fn find_check_item(items: &[tauri::menu::MenuItemKind<tauri::Wry>], id: &str) -> Option<CheckMenuItem<tauri::Wry>> {
    items.iter().find_map(|item| {
        if item.id() == id {
            return item.as_check_menuitem().cloned();
        }
        let children = item.as_submenu()?.items().ok()?;
        find_check_item(&children, id)
    })
}

/// Rebuild the native menus in `language` ("en" or "es"). The UI owns the setting.
#[tauri::command]
fn set_language(app: tauri::AppHandle, language: String) -> Result<(), String> {
    i18n::set(&language)?;
    refresh_menu(&app);
    Ok(())
}

/// Tick `appearance` ("system", "light" or "dark") in Crusty Loops → Appearance.
/// The UI owns the setting; this only keeps the native menu in step.
#[tauri::command]
fn set_appearance_menu(app: tauri::AppHandle, appearance: String) -> Result<(), String> {
    let Some(index) = APPEARANCES.iter().position(|a| *a == appearance) else {
        return Err(format!("Unknown appearance: {appearance}"));
    };
    TICKED_APPEARANCE.store(index, Ordering::Relaxed);
    #[cfg(desktop)]
    if let Some(menu) = app.menu() {
        let items = menu.items().map_err(|e| e.to_string())?;
        for name in APPEARANCES {
            if let Some(item) = find_check_item(&items, &format!("appearance-{name}")) {
                item.set_checked(name == appearance).map_err(|e| e.to_string())?;
            }
        }
    }
    #[cfg(not(desktop))]
    let _ = app;
    Ok(())
}

/// Change the metronome now and remember it. Returns the settings as applied (in range).
#[tauri::command]
fn set_metronome(app: tauri::AppHandle, engine: State<Engine>, settings: MetronomeSettings) -> Result<MetronomeSettings, String> {
    let settings = settings.sanitized();
    engine.set_metronome(settings);
    settings::update(&app, |s| s.metronome = settings)?;
    Ok(settings)
}

#[tauri::command]
fn play(engine: State<Engine>) {
    engine.send(Command::Play);
}

#[tauri::command]
fn stop(engine: State<Engine>, fade: Option<f32>) {
    engine.stop(fade.unwrap_or(0.0));
}

#[tauri::command]
fn seek(engine: State<Engine>, tick: f64) {
    if tick.is_finite() {
        engine.send(Command::Seek(tick));
    }
}

/// Go to `tick` at the next beat, bar or section end (or now): section changes.
#[tauri::command]
fn jump(engine: State<Engine>, tick: f64, when: JumpWhen) {
    if tick.is_finite() {
        engine.send(Command::Jump(tick, when));
    }
}

/// Glide parameter `index` to `value` (0–1).
#[tauri::command]
fn set_parameter(engine: State<Engine>, index: usize, value: f32, seconds: Option<f32>) {
    engine.set_parameter(index, value, seconds);
}

/// Rebuild the menu bar (after the recent-projects list changes).
/// iOS has no menu bar: there the UI offers these commands itself.
#[cfg(mobile)]
pub(crate) fn refresh_menu(_app: &tauri::AppHandle) {}

/// Rebuild the menu bar (after the recent-projects list changes).
#[cfg(desktop)]
pub(crate) fn refresh_menu(app: &tauri::AppHandle) {
    match build_menu(app) {
        Ok(menu) => {
            let _ = app.set_menu(menu);
        }
        Err(e) => eprintln!("couldn't rebuild the menu: {e}"),
    }
}

/// File → Open Recent: the projects from the settings, then Clear Menu.
#[cfg(desktop)]
fn recent_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let recent = settings::load(app).recent;
    let menu = Submenu::new(app, tr("Open Recent"), true)?;
    for (i, path) in recent.iter().enumerate() {
        let label = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        menu.append(&MenuItem::with_id(app, format!("recent:{i}"), label, true, None::<&str>)?)?;
    }
    if !recent.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "clear-recent", tr("Clear Menu"), !recent.is_empty(), None::<&str>)?)?;
    Ok(menu)
}

/// App menu. Undo/Redo are custom items that act on the project history
/// (emitted to the UI as `menu` events), not the webview's text undo.
#[cfg(desktop)]
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    // The UI owns the setting and sends it with set_appearance_menu.
    let ticked = |name: &str| APPEARANCES[TICKED_APPEARANCE.load(Ordering::Relaxed)] == name;
    let appearance_menu = Submenu::with_items(
        app,
        tr("Appearance"),
        true,
        &[
            &CheckMenuItem::with_id(app, "appearance-system", tr("Match System"), true, ticked("system"), None::<&str>)?,
            &CheckMenuItem::with_id(app, "appearance-light", tr("Light"), true, ticked("light"), None::<&str>)?,
            &CheckMenuItem::with_id(app, "appearance-dark", tr("Dark"), true, ticked("dark"), None::<&str>)?,
        ],
    )?;
    let app_menu = Submenu::with_items(
        app,
        "Crusty Loops",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some(tr("About Crusty Loops")),
                Some(AboutMetadata {
                    name: Some("Crusty Loops".into()),
                    version: Some(app.package_info().version.to_string()),
                    comments: Some(tr("A sketchpad for loops and song ideas.").into()),
                    credits: Some(tr("Sounds: GeneralUser GS by S. Christian Collins.").into()),
                    ..Default::default()
                }),
            )?,
            &MenuItem::with_id(app, "acknowledgements", tr("Acknowledgements"), true, None::<&str>)?,
            &MenuItem::with_id(app, "check-updates", tr("Check for Updates\u{2026}"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "settings", tr("Settings\u{2026}"), true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "choose-soundfont", tr("Choose SoundFont…"), true, None::<&str>)?,
            &MenuItem::with_id(app, "bundled-soundfont", tr("Use Built-in SoundFont"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &appearance_menu,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, i18n::system("Hide Crusty Loops"))?,
            &PredefinedMenuItem::hide_others(app, i18n::system("Hide Others"))?,
            &PredefinedMenuItem::separator(app)?,
            // Custom so unsaved changes can be dealt with first.
            &MenuItem::with_id(app, "quit", tr("Quit Crusty Loops"), true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        app,
        tr("File"),
        true,
        &[
            &MenuItem::with_id(app, "new", tr("New\u{2026}"), true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(app, "open", tr("Open…"), true, Some("CmdOrCtrl+O"))?,
            &recent_menu(app)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "save", tr("Save"), true, Some("CmdOrCtrl+S"))?,
            &MenuItem::with_id(app, "save-as", tr("Save As…"), true, Some("CmdOrCtrl+Shift+S"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "import-midi", tr("Import MIDI…"), true, Some("CmdOrCtrl+I"))?,
            &MenuItem::with_id(app, "import-from-project", tr("Import from Project…"), true, None::<&str>)?,
            &MenuItem::with_id(app, "export-midi", tr("Export MIDI…"), true, Some("CmdOrCtrl+Shift+E"))?,
            &MenuItem::with_id(app, "export-loop", tr("Export Selected Loop as MIDI…"), true, None::<&str>)?,
            &MenuItem::with_id(app, "export-region", tr("Export Loop Region as MIDI…"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "export-audio", tr("Export Audio…"), true, Some("CmdOrCtrl+Alt+E"))?,
            &MenuItem::with_id(app, "export-loop-audio", tr("Export Selected Loop as Audio…"), true, None::<&str>)?,
            &MenuItem::with_id(app, "export-region-audio", tr("Export Loop Region as Audio…"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "export-bank", tr("Export Bank for Games…"), true, None::<&str>)?,
            &MenuItem::with_id(app, "export-project", tr("Export as Single File…"), true, None::<&str>)?,
        ],
    )?;
    let song_menu = Submenu::with_items(
        app,
        tr("Song"),
        true,
        &[
            &MenuItem::with_id(app, "song-new", tr("New Song"), true, Some("CmdOrCtrl+Alt+N"))?,
            &MenuItem::with_id(app, "song-duplicate", tr("Duplicate Song"), true, None::<&str>)?,
            &MenuItem::with_id(app, "song-rename", tr("Rename Song\u{2026}"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "song-next", tr("Next Song"), true, Some("CmdOrCtrl+Shift+]"))?,
            &MenuItem::with_id(app, "song-previous", tr("Previous Song"), true, Some("CmdOrCtrl+Shift+["))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "song-import", tr("Import from Another Song\u{2026}"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "song-delete", tr("Delete Song\u{2026}"), true, None::<&str>)?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        tr("Edit"),
        true,
        &[
            &MenuItem::with_id(app, "undo", tr("Undo"), true, Some("CmdOrCtrl+Z"))?,
            &MenuItem::with_id(app, "redo", tr("Redo"), true, Some("CmdOrCtrl+Shift+Z"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, i18n::system("Cut"))?,
            &PredefinedMenuItem::copy(app, i18n::system("Copy"))?,
            &PredefinedMenuItem::paste(app, i18n::system("Paste"))?,
            // Custom so it can select clips when no text field is focused.
            &MenuItem::with_id(app, "select-all", tr("Select All"), true, Some("CmdOrCtrl+A"))?,
        ],
    )?;
    let clip_menu = Submenu::with_items(
        app,
        tr("Clip"),
        true,
        &[
            &MenuItem::with_id(app, "duplicate", tr("Duplicate"), true, Some("CmdOrCtrl+D"))?,
            &MenuItem::with_id(app, "split", tr("Split at Playhead"), true, Some("CmdOrCtrl+T"))?,
            &MenuItem::with_id(app, "make-unique", tr("Make Unique"), true, Some("CmdOrCtrl+U"))?,
            &MenuItem::with_id(app, "extract-loop", tr("Extract Loop from Loop Region"), true, Some("CmdOrCtrl+E"))?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        tr("Window"),
        true,
        &[
            &MenuItem::with_id(app, "toggle-track-headers", tr("Collapse or Expand Track Headers"), true, Some("CmdOrCtrl+\\"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::minimize(app, i18n::system("Minimize"))?,
            &PredefinedMenuItem::fullscreen(app, i18n::system("Enter Full Screen"))?,
            &PredefinedMenuItem::close_window(app, i18n::system("Close Window"))?,
        ],
    )?;
    let help_menu = Submenu::with_items(
        app,
        tr("Help"),
        true,
        &[
            &MenuItem::with_id(app, "help", tr("Getting Started"), true, None::<&str>)?,
            &MenuItem::with_id(app, "shortcuts", tr("Keyboard Shortcuts"), true, Some("CmdOrCtrl+/"))?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file_menu, &song_menu, &edit_menu, &clip_menu, &window_menu, &help_menu])
}

/// iPhone: landscape only, no status bar. Tauri's window layer allows portrait
/// too, whatever Info.plist says; its view controller has setters for both.
#[cfg(target_os = "ios")]
fn ios_landscape(app: &tauri::AppHandle) {
    use objc2::msg_send;
    use objc2::runtime::{AnyObject, Bool};
    // UIInterfaceOrientationMaskLandscape (left | right).
    const LANDSCAPE: usize = (1 << 3) | (1 << 4);
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.with_webview(|webview| {
        let vc = webview.view_controller() as *mut AnyObject;
        if vc.is_null() {
            return;
        }
        // SAFETY: `vc` is tao's live root view controller (TaoUIViewController),
        // which declares both setters; with_webview runs on the main thread.
        unsafe {
            let vc = &*vc;
            let () = msg_send![vc, setSupportedInterfaceOrientations: LANDSCAPE];
            let () = msg_send![vc, setPrefersStatusBarHidden: Bool::YES];
            let () = msg_send![vc, setNeedsUpdateOfSupportedInterfaceOrientations];
        }
    });
}

/// The safe-area insets (top, right, bottom, left, in CSS px) for the page.
///
/// iOS: Tauri's window keeps its portrait insets after turning to landscape
/// (62 top / 34 bottom on an iPhone with a Dynamic Island, where landscape
/// should be 62 at each side / 21 bottom), so WebKit's env(safe-area-inset-*)
/// is wrong too. Read the window's insets and orientation and turn portrait
/// ones round. The page uses these in place of env().
#[tauri::command]
fn safe_area_insets(window: tauri::WebviewWindow) -> [f64; 4] {
    #[cfg(target_os = "ios")]
    {
        use objc2::encode::{Encode, Encoding};
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        #[repr(C)]
        #[derive(Clone, Copy, Default)]
        struct UIEdgeInsets {
            top: f64,
            left: f64,
            bottom: f64,
            right: f64,
        }
        // SAFETY: matches UIKit's UIEdgeInsets (four CGFloats).
        unsafe impl Encode for UIEdgeInsets {
            const ENCODING: Encoding = Encoding::Struct("UIEdgeInsets", &[f64::ENCODING, f64::ENCODING, f64::ENCODING, f64::ENCODING]);
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = window.with_webview(move |webview| {
            let view = webview.inner() as *mut AnyObject;
            let vc = webview.view_controller() as *mut AnyObject;
            if view.is_null() || vc.is_null() {
                let _ = tx.send([0.0; 4]);
                return;
            }
            // SAFETY: live WKWebView and its view controller, on the main thread.
            let (i, orientation) = unsafe {
                let window: *mut AnyObject = msg_send![&*view, window];
                let i: UIEdgeInsets = if window.is_null() { UIEdgeInsets::default() } else { msg_send![&*window, safeAreaInsets] };
                let o: isize = msg_send![&*vc, interfaceOrientation];
                (i, o)
            };
            // UIInterfaceOrientationLandscapeRight = 3, LandscapeLeft = 4.
            let landscape = orientation == 3 || orientation == 4;
            let stale = landscape && i.left == 0.0 && i.right == 0.0 && i.top > 0.0;
            let _ = tx.send(if stale {
                // The sensor housing is on one side and the home bar at the bottom;
                // pad both sides, as iOS does, so turning the phone over looks the same.
                [0.0, i.top, i.bottom.min(21.0), i.top]
            } else {
                [i.top, i.right, i.bottom, i.left]
            });
        });
        return rx.recv_timeout(Duration::from_secs(1)).unwrap_or([0.0; 4]);
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = window;
        [0.0; 4]
    }
}

/// Quitting with unsaved changes: the UI asks first (it calls `exit_app`
/// when that's settled). With no window there's no UI to ask, so quit; the
/// crash-recovery copy keeps any unsaved changes for the next launch.
/// Returns true if the UI was asked.
fn ask_ui_to_quit(app: &tauri::AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    window.emit("menu", "close-requested").is_ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(files::Files::default())
        .manage(updates::Pending::default())
        .manage(Renders::default())
        .on_window_event(|window, event| match event {
            // Closing the window with unsaved changes: let the UI ask first.
            WindowEvent::CloseRequested { api, .. } if files::is_dirty(window.app_handle()) => {
                api.prevent_close();
                let _ = window.emit("menu", "close-requested");
            }
            // Loops is one window: once it's gone, quit rather than run on with
            // nothing on screen and no way to quit (the UI handles Quit).
            #[cfg(desktop)]
            WindowEvent::Destroyed => window.app_handle().exit(0),
            _ => {}
        })
        .setup(|app| {
            app.state::<files::Files>().set_app(app.handle().clone());
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                app.set_menu(build_menu(app.handle())?)?;
                app.on_menu_event(|app, event| {
                    let id = event.id().as_ref();
                    if id == "quit" && app.get_webview_window("main").is_none() {
                        return app.exit(0);
                    }
                    // Everything custom goes to the UI; predefined items (copy, hide…) handle themselves.
                    if !id.is_empty() {
                        let _ = app.emit("menu", id);
                    }
                });
            }
            #[cfg(target_os = "ios")]
            {
                engine::ios_audio_session();
                ios_landscape(app.handle());
            }

            let bundled = bundled_soundfont(app.handle())?;
            // The user's chosen SoundFont if there is one, falling back to the bundled one.
            let saved = settings::load(app.handle());
            let mut soundfonts: Vec<_> = saved.soundfont.into_iter().collect();
            soundfonts.push(bundled);
            let engine = Engine::start(soundfonts, saved.metronome);
            let shared = engine.shared.clone();
            app.manage(engine);

            // Publish the playhead and output level ~30x/second while playing
            // (plus one final update when playback stops).
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut was_active = false;
                loop {
                    std::thread::sleep(Duration::from_millis(33));
                    // Before the tick, which is then never an older song's.
                    let song = shared.song();
                    let playing = shared.playing.load(std::sync::atomic::Ordering::Relaxed);
                    let auditioning = shared.auditioning.load(std::sync::atomic::Ordering::Relaxed);
                    let stinger = shared.stinger();
                    let active = playing || auditioning || stinger != StingerState::None;
                    if active || was_active {
                        let _ = handle.emit(
                            "transport",
                            TransportEvent {
                                playing,
                                tick: shared.tick(),
                                auditioning,
                                audition_tick: shared.audition_tick(),
                                peak: shared.take_peak(),
                                count_in: shared.count_in(),
                                pending_jump: shared.pending_jump().map(|(at, to)| [at, to]),
                                song,
                                pending_song: shared.pending_song(),
                                bpm: shared.bpm(),
                                stinger: match stinger {
                                    StingerState::None => None,
                                    StingerState::Waiting => Some("waiting"),
                                    StingerState::Playing => Some("playing"),
                                },
                            },
                        );
                    }
                    was_active = active;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            safe_area_insets,
            engine_status,
            set_playback_model,
            play_song,
            play_stinger,
            set_mixer,
            soundfont_presets,
            play,
            stop,
            seek,
            jump,
            set_parameter,
            audition_start,
            audition_update,
            audition_stop,
            preview_note,
            render_audio,
            cancel_render,
            export_bank,
            metronome,
            set_metronome,
            set_appearance_menu,
            set_language,
            updates::check_update,
            updates::install_update,
            choose_soundfont,
            files::take_opened_file,
            use_bundled_soundfont,
            third_party_licenses,
            files::open_file,
            files::save_file,
            files::save_package,
            files::read_if_changed,
            files::ask_unsaved,
            files::show_message,
            files::set_document,
            files::exit_app,
            files::open_recent,
            files::list_recent,
            files::forget_recent,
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
                if code.is_none() && files::is_dirty(app) && ask_ui_to_quit(app) {
                    api.prevent_exit();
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
