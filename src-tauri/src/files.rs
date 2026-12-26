//! File dialogs and file I/O. The UI never names a path itself: it can only
//! read or write files the user picked in a dialog during this session.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Manager, State};

use crate::frame;
use crate::package;

use crate::settings;
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

/// Show a callback-style dialog and wait for its answer without holding a
/// runtime thread (as the `blocking_*` dialog methods do). `open` gets the
/// callback to hand to the dialog.
pub async fn answer<T: Send + 'static>(open: impl FnOnce(Box<dyn FnOnce(T) + Send>)) -> Option<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    open(Box::new(move |v| {
        let _ = tx.send(v);
    }));
    rx.await.ok()
}

#[derive(Default)]
pub struct Files {
    /// Paths chosen in a dialog; only these may be written back without asking.
    approved: Mutex<HashSet<PathBuf>>,
    /// Unsaved changes: closing the window or quitting asks first.
    pub dirty: AtomicBool,
    /// Files opened from Finder, waiting for the UI to load them.
    opened: Mutex<Vec<PathBuf>>,
    app: std::sync::OnceLock<AppHandle>,
}

impl Files {
    /// Called once at start-up, so commands can update the settings and menu.
    pub fn set_app(&self, app: AppHandle) {
        let _ = self.app.set(app);
    }

    fn app(&self) -> Option<&AppHandle> {
        self.app.get()
    }
}

/// A file was opened from Finder (double-click, Open With, or dropped on the
/// Dock icon). Queue it and tell the UI, which may not be listening yet on a
/// cold start; it also checks the queue when it starts.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // only macOS sends Opened events
pub fn file_opened(app: &AppHandle, path: PathBuf) {
    app.state::<Files>().opened.lock().unwrap().push(path);
    let _ = tauri::Emitter::emit(app, "menu", "open-pending");
}

/// The next file opened from Finder, if any.
#[tauri::command]
pub fn take_opened_file(files: State<'_, Files>) -> Result<Response, String> {
    let next = {
        let mut queue = files.opened.lock().unwrap();
        if queue.is_empty() { None } else { Some(queue.remove(0)) }
    };
    let Some(path) = next else { return reply::<OpenedFile>(None) };
    if is_project(&path) {
        remember(files.app(), &path);
    }
    reply(Some(read_opened(&files, path)?))
}

/// Read a file the user picked (or opened from Finder or Open Recent) and
/// allow it to be saved back.
fn read_opened(files: &Files, path: PathBuf) -> Result<OpenedFile, String> {
    // Finder names folders (packages) with a slash at the end.
    let path: PathBuf = path.components().collect();
    let Contents { bytes, version, package } = contents(&path)?;
    files.approved.lock().unwrap().insert(path.clone());
    Ok(OpenedFile {
        name: path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        version,
        package,
        bytes,
    })
}

/// What's at a path: a file's bytes, or a project package's files as JSON (text by name).
struct Contents {
    bytes: Vec<u8>,
    version: String,
    package: bool,
}

fn contents(path: &std::path::Path) -> Result<Contents, String> {
    if is_project(path) && path.is_dir() {
        let files = package::read(path)?;
        let bytes = serde_json::to_vec(&files).map_err(|e| e.to_string())?;
        return Ok(Contents { bytes, version: package::version(&files), package: true });
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    Ok(Contents { version: version(&bytes), bytes, package: false })
}

/// A fingerprint of a file's contents (64-bit FNV-1a, as hex), to notice
/// changes made outside the app. It's kept in the recovery copy, so it must
/// stay the same between versions of the app.
pub fn version(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3));
    format!("{hash:016x}")
}

/// Whether the project at `path` is no longer `known`. One that's gone
/// counts as unchanged: there's nothing to load, and nothing to save over.
fn has_changed(path: &std::path::Path, known: &str) -> Result<bool, String> {
    Ok(path.exists() && contents(path)?.version != known)
}

/// The open project's file, if its contents are no longer `known`.
#[tauri::command]
pub fn read_if_changed(files: State<'_, Files>, path: PathBuf, known: String) -> Result<Response, String> {
    if !files.approved.lock().unwrap().contains(&path) {
        return Err("That file isn't open.".into());
    }
    if !has_changed(&path, &known)? {
        return reply::<OpenedFile>(None);
    }
    reply(Some(read_opened(&files, path)?))
}

fn is_project(path: &std::path::Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("loops") || e.eq_ignore_ascii_case("17t"))
}

/// Add a project to File → Open Recent.
fn remember(app: Option<&AppHandle>, path: &std::path::Path) {
    let Some(app) = app else { return };
    if settings::update(app, |s| s.add_recent(path)).is_ok() {
        crate::refresh_menu(app);
    }
}

/// Open the `index`th project in File → Open Recent. A file that's gone is
/// taken off the list.
#[tauri::command]
pub fn open_recent(app: AppHandle, files: State<'_, Files>, index: usize) -> Result<Response, String> {
    let Some(path) = settings::load(&app).recent.get(index).cloned() else { return reply::<OpenedFile>(None) };
    match read_opened(&files, path.clone()) {
        Ok(f) => {
            remember(Some(&app), &path);
            reply(Some(f))
        }
        Err(e) => {
            let _ = settings::update(&app, |s| s.recent.retain(|p| p != &path));
            crate::refresh_menu(&app);
            Err(e)
        }
    }
}

#[tauri::command]
pub fn clear_recent(app: AppHandle) -> Result<(), String> {
    settings::update(&app, |s| s.recent.clear())?;
    crate::refresh_menu(&app);
    Ok(())
}

/// One entry of the recent-projects list, for the start screen.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    path: String,
    /// The project's name: its file name without the extension.
    name: String,
    /// The folder it is in, with the home folder shown as `~`.
    folder: String,
    /// It isn't where it was: opening it would fail, so the row says so.
    missing: bool,
}

/// Shorten a folder under the home folder to `~/…`.
fn tilde(app: &AppHandle, dir: &std::path::Path) -> String {
    let home = app.path().home_dir().ok();
    match home.and_then(|h| dir.strip_prefix(h).ok().map(|rest| rest.to_path_buf())) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~/{}", rest.display()),
        None => dir.display().to_string(),
    }
}

/// The recent projects, newest first, in the same order as File → Open Recent
/// (so a row's index opens it with `open_recent`).
#[tauri::command]
pub fn list_recent(app: AppHandle) -> Vec<RecentProject> {
    settings::load(&app)
        .recent
        .iter()
        .map(|path| RecentProject {
            name: path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            folder: path.parent().map(|d| tilde(&app, d)).unwrap_or_default(),
            missing: !path.exists(),
            path: path.display().to_string(),
        })
        .collect()
}

/// Take the `index`th project off File → Open Recent. The file itself is left alone.
#[tauri::command]
pub fn forget_recent(app: AppHandle, index: usize) -> Result<(), String> {
    settings::update(&app, |s| {
        if index < s.recent.len() {
            s.recent.remove(index);
        }
    })?;
    crate::refresh_menu(&app);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    path: String,
    name: String,
    version: String,
    /// A project package: the bytes are its files as JSON (text by name).
    package: bool,
    #[serde(skip)]
    bytes: Vec<u8>,
}

/// Something sent to the UI with a file's bytes (see frame.rs).
trait WithBytes: Serialize {
    fn bytes(&self) -> &[u8];
}

impl WithBytes for OpenedFile {
    fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

/// `item` as one binary frame for the UI; an empty one if there's nothing.
fn reply<T: WithBytes>(item: Option<T>) -> Result<Response, String> {
    Ok(Response::new(match item {
        Some(f) => frame::pack(&f, f.bytes())?,
        None => Vec::new(),
    }))
}

fn filter(kind: &str) -> (&'static str, &'static [&'static str]) {
    match kind {
        "midi" => ("MIDI file", &["mid", "midi"]),
        "audio" => ("WAV audio", &["wav"]),
        "bank" => ("Loops bank", &["loopsbank"]),
        // Saves use the first extension; .17t is the name before the rename.
        _ => ("Crusty Loops project", &["loops", "17t"]),
    }
}

/// A dialog to pick a file of this kind. Projects can be packages too, which
/// the Mac's dialog knows. The iOS plugin can only filter for files, so there
/// anything can be picked (and is checked by project_at). Elsewhere a package
/// is an ordinary folder, picked by its project.json.
fn picker(app: &AppHandle, kind: &str) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let dialog = app.dialog().file();
    let (name, exts) = filter(kind);
    match kind {
        "project" if cfg!(target_os = "ios") => dialog,
        "project" if !cfg!(target_os = "macos") => dialog.add_filter(name, &[exts, &["json"]].concat()),
        _ => dialog.add_filter(name, exts),
    }
}

/// The project meant by picking `path`: itself, or the package whose project.json it is.
fn project_at(path: PathBuf) -> Result<PathBuf, String> {
    if is_project(&path) {
        return Ok(path);
    }
    match path.parent() {
        Some(dir) if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("project.json")) && is_project(dir) => Ok(dir.to_path_buf()),
        _ if cfg!(any(target_os = "macos", target_os = "ios")) => Err("That isn’t a Crusty Loops project.".into()),
        _ => Err("That isn’t a Crusty Loops project. Choose a .loops file, or the project.json in a .loops folder.".into()),
    }
}

fn to_path(p: FilePath) -> Result<PathBuf, String> {
    p.into_path().map_err(|e| e.to_string())
}

/// Ask for a file to open and return its contents (None if cancelled).
#[tauri::command]
pub async fn open_file(app: AppHandle, files: State<'_, Files>, kind: String) -> Result<Response, String> {
    let Some(picked) = answer(|done| picker(&app, &kind).pick_file(done)).await.flatten() else {
        return reply::<OpenedFile>(None);
    };
    let mut path = to_path(picked)?;
    if kind == "project" {
        path = project_at(path)?;
    }
    #[cfg(target_os = "ios")]
    let path = if kind == "project" { ios_adopt(&app, path)? } else { path };
    if kind == "project" {
        remember(Some(&app), &path);
    }
    reply(Some(read_opened(&files, path)?))
}

/// iOS: the picker hands over a temporary copy (in tmp/…-Inbox), which Save
/// can't write back to. Use the project's file in Documents instead: the one
/// it was copied from if that's where it came from (same name and contents),
/// otherwise a copy of it there, so Save overwrites the project the user sees
/// in Files (On My iPhone → Crusty Loops) rather than making "Name 2".
#[cfg(target_os = "ios")]
fn ios_adopt(app: &AppHandle, picked: PathBuf) -> Result<PathBuf, String> {
    let dir = app.path().document_dir().map_err(|e| e.to_string())?;
    if picked.starts_with(&dir) {
        return Ok(picked);
    }
    let found = contents(&picked)?;
    let name = picked.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let same = dir.join(&name);
    let target = if contents(&same).is_ok_and(|c| c.package == found.package && c.version == found.version) {
        same
    } else {
        let t = ios_save_target(app, "project", &name)?;
        if found.package { package::write(&t, &package::read(&picked)?) } else { crate::atomic::write(&t, &found.bytes) }
            .map_err(|e| format!("Couldn't copy {name} to Crusty Loops: {e}"))?;
        t
    };
    // The temporary copy isn't needed any more.
    if picked.parent().and_then(|d| d.file_name()).is_some_and(|d| d.to_string_lossy().ends_with("-Inbox")) {
        let _ = if found.package { std::fs::remove_dir_all(&picked) } else { std::fs::remove_file(&picked) };
    }
    Ok(target)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveRequest {
    kind: String,
    path: Option<String>,
    suggested_name: String,
    /// The version of the file this save replaces; None replaces whatever's there.
    replaces: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveResult {
    Saved { path: String, version: String },
    /// Not written: the file was changed outside the app.
    Changed,
}

/// Write the file's bytes to `path` if the user chose it earlier, otherwise
/// ask where (suggesting `suggested_name`). The call's body is a frame (see
/// frame.rs) of a SaveRequest and the bytes. Returns None if cancelled.
#[tauri::command]
pub async fn save_file(app: AppHandle, files: State<'_, Files>, request: Request<'_>) -> Result<Option<SaveResult>, String> {
    let (SaveRequest { kind, path, suggested_name, replaces }, bytes) = frame::unpack(frame::request_body(&request)?)?;
    let known = path.map(PathBuf::from).filter(|p| files.approved.lock().unwrap().contains(p));
    // iOS: only write back to files in the app's own Documents folder (picked
    // projects are moved there on opening; see ios_adopt).
    #[cfg(target_os = "ios")]
    let known = known.filter(|p| app.path().document_dir().is_ok_and(|d| p.starts_with(d)));
    if let (Some(p), Some(v)) = (&known, &replaces)
        && has_changed(p, v)?
    {
        return Ok(Some(SaveResult::Changed));
    }
    let target = match known {
        Some(p) => p,
        None => match ask_where(&app, &kind, suggested_name).await? {
            Some(p) => p,
            None => return Ok(None),
        },
    };
    if target.is_dir() {
        return Err(format!("“{}” is a project package. Choose another name.", target.file_stem().unwrap_or_default().to_string_lossy()));
    }
    // All at once, so a failed save never truncates the original.
    crate::atomic::write(&target, bytes).map_err(|e| format!("Couldn't save {}: {e}", target.display()))?;
    files.approved.lock().unwrap().insert(target.clone());
    if kind == "project" {
        remember(Some(&app), &target);
    }
    Ok(Some(SaveResult::Saved { path: target.to_string_lossy().into_owned(), version: version(bytes) }))
}

/// Where to save something new: asked in a save dialog (None if cancelled),
/// except on iOS, which puts it in the app's folder.
#[cfg_attr(target_os = "ios", allow(clippy::unused_async))]
async fn ask_where(app: &AppHandle, kind: &str, suggested_name: String) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "ios")]
    return ios_save_target(app, kind, &suggested_name).map(Some);
    #[cfg(not(target_os = "ios"))]
    {
        let (name, exts) = filter(kind);
        let Some(picked) = answer(|done| app.dialog().file().add_filter(name, exts).set_file_name(suggested_name).save_file(done)).await.flatten() else {
            return Ok(None);
        };
        let mut path = to_path(picked)?;
        if path.extension().is_none() {
            path.set_extension(exts[0]);
        }
        Ok(Some(path))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavePackageRequest {
    path: Option<PathBuf>,
    suggested_name: String,
    replaces: Option<String>,
}

/// Save a project as a package: to `path` if it's the open project's,
/// otherwise ask where. The call's body is a frame of a SavePackageRequest
/// and the files as JSON (text by name). Returns None if cancelled.
#[tauri::command]
pub async fn save_package(app: AppHandle, files: State<'_, Files>, request: Request<'_>) -> Result<Option<SaveResult>, String> {
    let (SavePackageRequest { path, suggested_name, replaces }, bytes) = frame::unpack(frame::request_body(&request)?)?;
    let parts: package::Files = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let known = path.filter(|p| is_project(p) && files.approved.lock().unwrap().contains(p));
    #[cfg(target_os = "ios")]
    let known = known.filter(|p| app.path().document_dir().is_ok_and(|d| p.starts_with(d))); // as in save_file
    if let (Some(p), Some(v)) = (&known, &replaces)
        && has_changed(p, v)?
    {
        return Ok(Some(SaveResult::Changed));
    }
    let path = match known {
        Some(p) => p,
        None => match ask_where(&app, "project", suggested_name).await? {
            Some(p) => p,
            None => return Ok(None),
        },
    };
    package::write(&path, &parts).map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
    files.approved.lock().unwrap().insert(path.clone());
    remember(Some(&app), &path);
    Ok(Some(SaveResult::Saved { path: path.to_string_lossy().into_owned(), version: package::version(&parts) }))
}

/// iOS has no save dialog worth the name (the system one can only export a
/// copy), so new saves go to the app's Documents folder, which the Files app
/// shows as On My iPhone → Crusty Loops. A name already taken gets a number.
#[cfg(target_os = "ios")]
fn ios_save_target(app: &AppHandle, kind: &str, suggested_name: &str) -> Result<PathBuf, String> {
    let dir = app.path().document_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ext = filter(kind).1[0];
    let file = std::path::Path::new(suggested_name);
    let stem = file.file_stem().and_then(|s| s.to_str()).filter(|s| !s.trim().is_empty()).unwrap_or("Untitled");
    let mut target = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while target.exists() {
        target = dir.join(format!("{stem} {n}.{ext}"));
        n += 1;
    }
    Ok(target)
}

/// An alert attached to the app's window. On the Mac an alert with no parent
/// goes through the system's user-notification alerts, which may never show
/// (seen at launch: the crash-recovery question never appeared, and every
/// later alert and file action waited behind it). With the window as parent
/// it's an ordinary sheet on the window.
fn alert(app: &AppHandle, message: impl Into<String>) -> tauri_plugin_dialog::MessageDialogBuilder<tauri::Wry> {
    let builder = app.dialog().message(message);
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        return builder.parent(&window);
    }
    builder
}

/// "Save changes?" Returns "save", "discard" or "cancel". The text comes from
/// the UI, in the language in use.
#[tauri::command]
pub async fn ask_unsaved(app: AppHandle, title: String, message: String, save: String, discard: String, cancel: String) -> String {
    let buttons = MessageDialogButtons::YesNoCancelCustom(save.clone(), discard.clone(), cancel);
    let result = answer(|done| alert(&app, message).title(title).kind(MessageDialogKind::Warning).buttons(buttons).show_with_result(done)).await;
    match result.unwrap_or(MessageDialogResult::Cancel) {
        MessageDialogResult::Yes | MessageDialogResult::Ok => "save",
        MessageDialogResult::No => "discard",
        MessageDialogResult::Custom(s) if s == save => "save",
        MessageDialogResult::Custom(s) if s == discard => "discard",
        _ => "cancel",
    }
    .into()
}

/// Show an error or notice.
#[tauri::command]
pub async fn show_message(app: AppHandle, title: String, message: String, error: bool) {
    answer(|done| {
        alert(&app, message)
            .title(title)
            .kind(if error { MessageDialogKind::Error } else { MessageDialogKind::Info })
            .show(done)
    })
    .await;
}

/// Window title and unsaved-changes flag.
#[tauri::command]
pub fn set_document(app: AppHandle, files: State<'_, Files>, title: String, dirty: bool) {
    files.dirty.store(dirty, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_title(&title);
    }
}

/// Quit without asking again (the UI already dealt with unsaved changes).
#[tauri::command]
pub fn exit_app(app: AppHandle) {
    forget_unsaved(&app);
    app.exit(0);
}

/// Unsaved changes were saved or deliberately discarded (before quitting or
/// installing an update): stop asking about them, and there's nothing to recover.
pub fn forget_unsaved(app: &AppHandle) {
    if let Some(files) = app.try_state::<Files>() {
        files.dirty.store(false, Ordering::Relaxed);
    }
    let _ = clear_recovery(app.clone());
}

pub fn is_dirty(app: &AppHandle) -> bool {
    app.try_state::<Files>().is_some_and(|f| f.dirty.load(Ordering::Relaxed))
}

// ── Crash recovery ──────────────────────────────────────────────────────
//
// While a project has unsaved changes the UI keeps a copy in the app's data
// folder. It's removed once the changes are saved or discarded, so finding
// one at start-up means the app didn't quit normally.

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryInfo {
    name: String,
    /// The project's file, if it had one (only ever a path the user chose).
    path: Option<PathBuf>,
    /// The version of that file the changes were made to (missing in older copies).
    version: Option<String>,
    /// When the copy was written, in milliseconds since 1970.
    saved_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovered {
    name: String,
    path: Option<String>,
    version: Option<String>,
    saved_at: u64,
    #[serde(skip)]
    bytes: Vec<u8>,
}

impl WithBytes for Recovered {
    fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

#[derive(Deserialize)]
struct RecoveryRequest {
    name: String,
    path: Option<String>,
    version: Option<String>,
}

fn recovery_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("Recovery")).map_err(|e| e.to_string())
}

/// Keep a copy of the unsaved project. The call's body is a frame (see
/// frame.rs) of a RecoveryRequest and the project's bytes.
#[tauri::command]
pub fn write_recovery(app: AppHandle, files: State<'_, Files>, request: Request<'_>) -> Result<(), String> {
    let (RecoveryRequest { name, path, version }, bytes) = frame::unpack(frame::request_body(&request)?)?;
    let dir = recovery_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = path.map(PathBuf::from).filter(|p| files.approved.lock().unwrap().contains(p));
    let saved_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let info = serde_json::to_vec(&RecoveryInfo { name, path, version, saved_at }).map_err(|e| e.to_string())?;
    // Project first, then the info that marks it complete.
    crate::atomic::write(&dir.join("project.loops"), bytes).map_err(|e| e.to_string())?;
    crate::atomic::write(&dir.join("info.json"), &info).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_recovery(app: AppHandle) -> Result<(), String> {
    let dir = recovery_dir(&app)?;
    // project.saving: left by versions before atomic writes.
    for f in ["info.json", "project.loops", "project.saving"] {
        let _ = std::fs::remove_file(dir.join(f));
    }
    Ok(())
}

/// The copy left by a session that didn't end normally, if any. Its file
/// (if it had one) may be saved to again without asking.
#[tauri::command]
pub fn take_recovery(app: AppHandle, files: State<'_, Files>) -> Result<Response, String> {
    reply(load_recovery(&app, &files))
}

fn load_recovery(app: &AppHandle, files: &Files) -> Option<Recovered> {
    let dir = recovery_dir(app).ok()?;
    let info: RecoveryInfo = serde_json::from_slice(&std::fs::read(dir.join("info.json")).ok()?).ok()?;
    let bytes = std::fs::read(dir.join("project.loops")).ok()?;
    // The path in info.json may be saved over without asking, so only trust
    // one that is still a project file; otherwise the copy comes back untitled.
    let path = info.path.filter(|p| trusted_recovery_path(p));
    if let Some(p) = &path {
        files.approved.lock().unwrap().insert(p.clone());
    }
    Some(Recovered { name: info.name, path: path.map(|p| p.to_string_lossy().into_owned()), version: info.version, saved_at: info.saved_at, bytes })
}

/// A recovered project's file may be saved to again only if it's still an existing project file.
fn trusted_recovery_path(p: &std::path::Path) -> bool {
    p.is_absolute() && is_project(p) && (p.is_file() || p.join("project.json").is_file())
}

/// A two-button question. Returns true for `ok`. When `ok` is destructive,
/// `cancel` is the default button: the alert's first button is the default
/// (Return), so the two swap places and the answer is turned round.
#[tauri::command]
pub async fn ask(app: AppHandle, title: String, message: String, ok: String, cancel: String, destructive: Option<bool>) -> bool {
    let destructive = destructive.unwrap_or(false);
    let buttons = if destructive { MessageDialogButtons::OkCancelCustom(cancel, ok) } else { MessageDialogButtons::OkCancelCustom(ok, cancel) };
    let first = answer(|done| alert(&app, message).title(title).kind(MessageDialogKind::Warning).buttons(buttons).show(done)).await;
    match first {
        Some(pressed_first) => pressed_first != destructive,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_contents_changed_outside_the_app() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/version-tests");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("song.loops");
        std::fs::write(&file, b"ours").unwrap();
        let ours = version(b"ours");
        assert_eq!(has_changed(&file, &ours), Ok(false));
        std::fs::write(&file, b"ours").unwrap();
        assert_eq!(has_changed(&file, &ours), Ok(false), "touched, but the same");
        std::fs::write(&file, b"theirs").unwrap();
        assert_eq!(has_changed(&file, &ours), Ok(true));
        std::fs::remove_file(&file).unwrap();
        assert_eq!(has_changed(&file, &ours), Ok(false), "gone: nothing to save over");
        // Kept in recovery copies: must never change. (FNV-1a's published test value.)
        assert_eq!(version(b"a"), "af63dc4c8601ec8c");
    }

    #[test]
    fn opens_a_package_named_with_a_slash_at_the_end() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/open-tests/Game.loops");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("project.json"), "{}").unwrap();
        let f = read_opened(&Files::default(), PathBuf::from(format!("{}/", dir.display()))).unwrap();
        assert_eq!((f.name.as_str(), f.path, f.package), ("Game", dir.to_string_lossy().into_owned(), true));
        assert_eq!(f.bytes, br#"{"project.json":"{}"}"#);
    }

    #[test]
    fn a_packages_project_json_opens_the_package() {
        let at = |p: &str| project_at(PathBuf::from(p));
        assert_eq!(at("/a/Game.loops/project.json"), Ok("/a/Game.loops".into()));
        assert_eq!(at("/a/Game.loops"), Ok("/a/Game.loops".into()));
        assert!(at("/a/Game/project.json").is_err(), "not a project's folder");
        assert!(at("/a/Game.loops/view.json").is_err());
        assert!(at("/a/photo.png").is_err(), "iOS lets anything be picked");
    }

    #[test]
    fn only_existing_project_files_are_trusted_after_a_crash() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/recovery-tests");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let project = dir.join("song.loops");
        std::fs::write(&project, b"{}").unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, b"x").unwrap();
        assert!(trusted_recovery_path(&project));
        assert!(!trusted_recovery_path(&other), "not a project file");
        assert!(!trusted_recovery_path(&dir.join("gone.loops")), "no longer there");
        assert!(!trusted_recovery_path(std::path::Path::new("song.loops")), "relative");
        std::fs::create_dir_all(dir.join("folder.loops")).unwrap();
        assert!(!trusted_recovery_path(&dir.join("folder.loops")), "a folder");
        std::fs::write(dir.join("folder.loops/project.json"), "{}").unwrap();
        assert!(trusted_recovery_path(&dir.join("folder.loops")), "a package");
    }
}
