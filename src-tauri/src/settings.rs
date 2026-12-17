//! App settings that outlive a project (the chosen SoundFont, recently used
//! projects and the metronome), stored as JSON in the app's config folder.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use loops_engine::metronome::MetronomeSettings;

/// How many projects File → Open Recent lists.
pub const MAX_RECENT: usize = 10;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// A SoundFont the user chose; None means the bundled one.
    pub soundfont: Option<PathBuf>,
    /// Projects opened or saved lately, most recent first.
    pub recent: Vec<PathBuf>,
    /// Metronome on/off, click volume and count-in.
    pub metronome: MetronomeSettings,
}

impl Settings {
    /// Put `path` at the top of the recent list.
    pub fn add_recent(&mut self, path: &Path) {
        self.recent.retain(|p| p != path);
        // Rebuilt from its parts: Finder ends a package's path with a slash.
        self.recent.insert(0, path.components().collect());
        self.recent.truncate(MAX_RECENT);
    }
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    file(app)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let f = file(app).ok_or("No settings folder")?;
    if let Some(dir) = f.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    crate::atomic::write(&f, &json).map_err(|e| e.to_string())
}

/// Load, change and save the settings.
pub fn update(app: &AppHandle, change: impl FnOnce(&mut Settings)) -> Result<(), String> {
    let mut s = load(app);
    change(&mut s);
    save(app, &s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_list_moves_to_top_and_is_capped() {
        let mut s = Settings::default();
        for i in 0..12 {
            s.add_recent(Path::new(&format!("/p/{i}.loops")));
        }
        assert_eq!(s.recent.len(), MAX_RECENT);
        assert_eq!(s.recent[0], PathBuf::from("/p/11.loops"));
        s.add_recent(Path::new("/p/5.loops"));
        assert_eq!(s.recent[0], PathBuf::from("/p/5.loops"));
        s.add_recent(Path::new("/p/5.loops/"));
        assert_eq!(s.recent[0].as_os_str(), "/p/5.loops");
        assert_eq!(s.recent.iter().filter(|p| p.ends_with("5.loops")).count(), 1);
        assert_eq!(s.recent.len(), MAX_RECENT);
    }
}
