//! File dialogs and file I/O. The UI never names a path itself: it can only
//! read or write files the user picked in a dialog during this session.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

#[derive(Default)]
pub struct Files {
    /// Paths chosen in a dialog; only these may be written back without asking.
    approved: Mutex<HashSet<PathBuf>>,
    /// Unsaved changes: closing the window or quitting asks first.
    pub dirty: AtomicBool,
    /// Files opened from Finder, waiting for the UI to load them.
    opened: Mutex<Vec<PathBuf>>,
}

/// A file was opened from Finder (double-click, Open With, or dropped on the
/// Dock icon). Queue it and tell the UI, which may not be listening yet on a
/// cold start; it also checks the queue when it starts.
pub fn file_opened(app: &AppHandle, path: PathBuf) {
    app.state::<Files>().opened.lock().unwrap().push(path);
    let _ = tauri::Emitter::emit(app, "menu", "open-pending");
}

/// The next file opened from Finder, if any.
#[tauri::command]
pub fn take_opened_file(files: State<'_, Files>) -> Result<Option<OpenedFile>, String> {
    let next = {
        let mut queue = files.opened.lock().unwrap();
        if queue.is_empty() { None } else { Some(queue.remove(0)) }
    };
    let Some(path) = next else { return Ok(None) };
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    files.approved.lock().unwrap().insert(path.clone());
    Ok(Some(OpenedFile {
        name: path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        bytes,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    path: String,
    name: String,
    bytes: Vec<u8>,
}

fn filter(kind: &str) -> (&'static str, &'static [&'static str]) {
    match kind {
        "midi" => ("MIDI file", &["mid", "midi"]),
        "tuxguitar" => ("TuxGuitar file", &["tg"]),
        // Saves use the first extension; .17t is the name before the rename.
        _ => ("Loops project", &["loops", "17t"]),
    }
}

fn to_path(p: FilePath) -> Result<PathBuf, String> {
    p.into_path().map_err(|e| e.to_string())
}

/// Ask for a file to open and return its contents (None if cancelled).
#[tauri::command]
pub async fn open_file(app: AppHandle, files: State<'_, Files>, kind: String) -> Result<Option<OpenedFile>, String> {
    let (name, exts) = filter(&kind);
    let Some(picked) = app.dialog().file().add_filter(name, exts).blocking_pick_file() else {
        return Ok(None);
    };
    let path = to_path(picked)?;
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    files.approved.lock().unwrap().insert(path.clone());
    Ok(Some(OpenedFile {
        name: path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        bytes,
    }))
}

/// Write `bytes` to `path` if the user chose it earlier, otherwise ask where
/// (suggesting `suggested_name`). Returns the path written, or None if cancelled.
#[tauri::command]
pub async fn save_file(
    app: AppHandle,
    files: State<'_, Files>,
    kind: String,
    path: Option<String>,
    suggested_name: String,
    bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    let known = path.map(PathBuf::from).filter(|p| files.approved.lock().unwrap().contains(p));
    let target = match known {
        Some(p) => p,
        None => {
            let (name, exts) = filter(&kind);
            let Some(picked) = app.dialog().file().add_filter(name, exts).set_file_name(suggested_name).blocking_save_file() else {
                return Ok(None);
            };
            let mut p = to_path(picked)?;
            if p.extension().is_none() {
                p.set_extension(exts[0]);
            }
            p
        }
    };
    // Write to a temporary file first so a failed save never truncates the original.
    let tmp = target.with_extension("saving");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("Couldn't save {}: {e}", target.display()))?;
    std::fs::rename(&tmp, &target).map_err(|e| format!("Couldn't save {}: {e}", target.display()))?;
    files.approved.lock().unwrap().insert(target.clone());
    Ok(Some(target.to_string_lossy().into_owned()))
}

/// "Save changes?" Returns "save", "discard" or "cancel".
#[tauri::command]
pub async fn ask_unsaved(app: AppHandle, name: String, action: String) -> String {
    let result = app
        .dialog()
        .message(format!("Your changes will be lost if you don't save them before you {action}."))
        .title(format!("Save changes to \u{201c}{name}\u{201d}?"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom("Save".into(), "Don't Save".into(), "Cancel".into()))
        .blocking_show_with_result();
    match result {
        MessageDialogResult::Yes | MessageDialogResult::Ok => "save",
        MessageDialogResult::No => "discard",
        MessageDialogResult::Custom(s) if s == "Save" => "save",
        MessageDialogResult::Custom(s) if s == "Don't Save" => "discard",
        _ => "cancel",
    }
    .into()
}

/// Show an error or notice.
#[tauri::command]
pub async fn show_message(app: AppHandle, title: String, message: String, error: bool) {
    app.dialog()
        .message(message)
        .title(title)
        .kind(if error { MessageDialogKind::Error } else { MessageDialogKind::Info })
        .blocking_show();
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
pub fn exit_app(app: AppHandle, files: State<'_, Files>) {
    files.dirty.store(false, Ordering::Relaxed);
    app.exit(0);
}

pub fn is_dirty(app: &AppHandle) -> bool {
    app.try_state::<Files>().is_some_and(|f| f.dirty.load(Ordering::Relaxed))
}
