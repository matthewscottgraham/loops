//! App updates on the desktop: look for a newer release (the endpoint and the
//! public key that every update must be signed with are in tauri.conf.json),
//! then download, verify and install it and restart. The UI settles unsaved
//! changes before asking for the install. On iPhone and iPad updates come
//! from the App Store, so these commands find nothing there.

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::AppHandle;

/// Release notes longer than this are cut short for the notice.
#[cfg(desktop)]
const MAX_NOTES: usize = 4000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
#[cfg_attr(not(desktop), allow(dead_code))]
pub enum Progress {
    /// Bytes downloaded so far, of `total` when the server says.
    Downloading { downloaded: u64, total: Option<u64> },
    /// Downloaded and verified; installing, then restarting.
    Installing,
}

/// The update found by the last check, kept for install_update.
#[derive(Default)]
pub struct Pending(#[cfg(desktop)] std::sync::Mutex<Option<tauri_plugin_updater::Update>>);

#[cfg(desktop)]
fn cut(notes: String) -> String {
    match notes.char_indices().nth(MAX_NOTES) {
        Some((i, _)) => format!("{}…", &notes[..i]),
        None => notes,
    }
}

/// Look for a newer version. None when this one is the latest.
#[tauri::command]
pub async fn check_update(app: AppHandle, pending: tauri::State<'_, Pending>) -> Result<Option<UpdateInfo>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::UpdaterExt;
        let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
        let info = update.as_ref().map(|u| UpdateInfo {
            version: u.version.clone(),
            current_version: u.current_version.clone(),
            notes: u.body.clone().filter(|b| !b.trim().is_empty()).map(cut),
        });
        *pending.0.lock().map_err(|e| e.to_string())? = update;
        Ok(info)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, pending);
        Ok(None)
    }
}

/// Download and install the update found by check_update, then restart. The
/// download is checked against the public key before anything is replaced.
/// Only returns on failure; on Windows the installer closes the app itself.
#[tauri::command]
pub async fn install_update(app: AppHandle, pending: tauri::State<'_, Pending>, progress: Channel<Progress>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let update = pending.0.lock().map_err(|e| e.to_string())?.take().ok_or("No update to install. Check for updates again.")?;
        let mut downloaded: u64 = 0;
        let bytes = update
            .download(
                |chunk, total| {
                    downloaded = downloaded.saturating_add(chunk as u64);
                    let _ = progress.send(Progress::Downloading { downloaded, total });
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        let _ = progress.send(Progress::Installing);
        // The UI has saved or deliberately discarded any changes by now.
        crate::files::forget_unsaved(&app);
        update.install(bytes).map_err(|e| e.to_string())?;
        app.restart()
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, pending, progress);
        Err("Updates come from the App Store on this device.".into())
    }
}
