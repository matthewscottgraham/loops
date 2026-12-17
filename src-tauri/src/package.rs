//! A project saved as a package: a folder holding project.json, one file per
//! song in songs/, and view.json (docs/V2.md §3). What the files say is the
//! UI's business (src/files/projectPackage.ts); this reads and writes them.

use std::collections::BTreeMap;
use std::io::{Error, ErrorKind};
use std::path::{Path, PathBuf};

/// The package's files: text by name, such as "project.json" or "songs/boss-fight.json".
pub type Files = BTreeMap<String, String>;

const PROJECT: &str = "project.json";
/// How the project was left on screen. Not part of its version, and not for git.
const VIEW: &str = "view.json";
const SONGS: &str = "songs";
/// More than the app makes (100): a limit for damaged packages.
const MAX_SONG_FILES: usize = 1000;

/// The song file's own name, if `name` is one we'd read or write: directly in songs/, not hidden.
fn song_file(name: &str) -> Option<&str> {
    let file = name.strip_prefix("songs/")?;
    let stem = file.strip_suffix(".json")?;
    let plain = !stem.is_empty() && file.len() <= 200 && !file.starts_with('.') && !file.contains(['/', '\\', ':']) && !file.contains(char::is_control);
    plain.then_some(file)
}

/// A regular file's text. Links aren't followed: they could lead outside the package.
fn read_text(path: &Path) -> Result<String, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let meta = std::fs::symlink_metadata(path).map_err(|e| format!("Couldn't read {name}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("Couldn't read {name}: it isn't an ordinary file."));
    }
    std::fs::read_to_string(path).map_err(|e| format!("Couldn't read {name}: {e}"))
}

fn is_real_folder(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

/// Every file of the package at `dir`.
pub fn read(dir: &Path) -> Result<Files, String> {
    let mut files = Files::new();
    files.insert(PROJECT.into(), read_text(&dir.join(PROJECT))?);
    if let Ok(view) = read_text(&dir.join(VIEW)) {
        files.insert(VIEW.into(), view);
    }
    let songs = dir.join(SONGS);
    if !is_real_folder(&songs) {
        return Ok(files);
    }
    for entry in std::fs::read_dir(&songs).map_err(|e| format!("Couldn't read the songs: {e}"))? {
        let path = entry.map_err(|e| format!("Couldn't read the songs: {e}"))?.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| format!("{SONGS}/{n}")) else { continue };
        if song_file(&name).is_none() {
            continue;
        }
        if files.len() > MAX_SONG_FILES {
            return Err("This project has too many song files.".into());
        }
        files.insert(name, read_text(&path)?);
    }
    Ok(files)
}

/// A fingerprint of the package's contents, leaving out how it was left on screen.
pub fn version(files: &Files) -> String {
    let mut all = Vec::new();
    for (name, text) in files.iter().filter(|(name, _)| *name != VIEW) {
        for part in [name, text] {
            all.extend_from_slice(part.as_bytes());
            all.push(0);
        }
    }
    crate::files::version(&all)
}

/// Make the package at `dir` hold exactly `files`. Only files that differ
/// are written, each all at once: songs, then project.json, and only then
/// are songs it no longer lists removed. So stopping at any point leaves
/// every file whole and loses no song. Anything else in the folder is left alone.
pub fn write(dir: &Path, files: &Files) -> std::io::Result<()> {
    if !files.contains_key(PROJECT) || files.keys().any(|n| n != PROJECT && n != VIEW && song_file(n).is_none()) {
        return Err(Error::new(ErrorKind::InvalidInput, "not a project's files"));
    }
    if is_real_folder(dir) { update(dir, files) } else { create(dir, files) }
}

fn update(dir: &Path, files: &Files) -> std::io::Result<()> {
    let songs = dir.join(SONGS);
    if !is_real_folder(&songs) {
        std::fs::create_dir(&songs)?; // fails if it's a link or a file
    }
    let in_order = files.iter().filter(|(n, _)| song_file(n).is_some()).chain(files.get_key_value(PROJECT)).chain(files.get_key_value(VIEW));
    for (name, text) in in_order {
        let path = dir.join(name);
        if !read_text(&path).is_ok_and(|now| now == *text) {
            crate::atomic::write(&path, text.as_bytes())?;
        }
    }
    for entry in std::fs::read_dir(&songs)? {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(|n| format!("{SONGS}/{n}")) else { continue };
        if song_file(&name).is_some() && !files.contains_key(&name) && std::fs::symlink_metadata(&path)?.is_file() {
            std::fs::remove_file(&path)?;
        }
    }
    Ok(())
}

/// A new package, built beside its destination and moved into place. A file
/// already there (the user chose to replace it) is only removed after that.
fn create(dir: &Path, files: &Files) -> std::io::Result<()> {
    let building = beside(dir, "saving");
    let _ = std::fs::remove_dir_all(&building);
    let old = beside(dir, "replaced");
    let result = (|| {
        std::fs::create_dir(&building)?;
        update(&building, files)?;
        std::fs::write(building.join(".gitignore"), format!("{VIEW}\n"))?;
        let replacing = std::fs::symlink_metadata(dir).is_ok();
        if replacing {
            std::fs::rename(dir, &old)?;
        }
        std::fs::rename(&building, dir).inspect_err(|_| {
            if replacing {
                let _ = std::fs::rename(&old, dir);
            }
        })?;
        if replacing {
            let _ = std::fs::remove_file(&old);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&building);
    }
    result
}

/// A hidden name next to `dir`, this process's own.
fn beside(dir: &Path, what: &str) -> PathBuf {
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    dir.with_file_name(format!(".{name}.{}.{what}", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/package-tests").join(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("Game.loops")
    }

    fn files(items: &[(&str, &str)]) -> Files {
        items.iter().map(|(n, t)| (n.to_string(), t.to_string())).collect()
    }

    #[test]
    fn reads_back_what_it_wrote_leaving_nothing_else_behind() {
        let dir = scratch("round-trip");
        let f = files(&[("project.json", "{}"), ("songs/a.json", "1"), ("view.json", "v")]);
        write(&dir, &f).unwrap();
        assert_eq!(read(&dir), Ok(f));
        assert_eq!(std::fs::read_to_string(dir.join(".gitignore")).unwrap(), "view.json\n");
        assert_eq!(std::fs::read_dir(dir.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn saving_touches_only_what_changed() {
        let dir = scratch("update");
        write(&dir, &files(&[("project.json", "1"), ("songs/a.json", "a"), ("songs/b.json", "b"), ("songs/gone.json", "g")])).unwrap();
        for (name, text) in [(".gitignore", "mine"), ("songs/notes.txt", "keep"), ("songs/.hidden.json", "keep")] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        let modified = |n: &str| std::fs::metadata(dir.join(n)).unwrap().modified().unwrap();
        let (a, b) = (modified("songs/a.json"), modified("songs/b.json"));
        std::thread::sleep(std::time::Duration::from_millis(20));
        let next = files(&[("project.json", "2"), ("songs/a.json", "a"), ("songs/b.json", "b2")]);
        write(&dir, &next).unwrap();
        assert_eq!(read(&dir), Ok(next));
        assert_eq!(modified("songs/a.json"), a, "unchanged, so not written");
        assert_ne!(modified("songs/b.json"), b);
        assert_eq!(std::fs::read_to_string(dir.join(".gitignore")).unwrap(), "mine");
        assert!(dir.join("songs/notes.txt").exists() && dir.join("songs/.hidden.json").exists());
    }

    #[test]
    fn the_version_ignores_how_it_was_left_on_screen() {
        let a = files(&[("project.json", "1"), ("songs/a.json", "a"), ("view.json", "x")]);
        let mut b = a.clone();
        b.insert("view.json".into(), "y".into());
        assert_eq!(version(&a), version(&b));
        b.insert("songs/a.json".into(), "b".into());
        assert_ne!(version(&a), version(&b));
    }

    #[test]
    fn writes_nowhere_but_its_own_files() {
        let dir = scratch("names");
        for bad in ["songs/../../x.json", "../x.json", "songs/a/b.json", "songs/.json", "songs/.a.json", "songs/a.txt", "other.json", "songs/a\\b.json"] {
            assert!(write(&dir, &files(&[("project.json", "{}"), (bad, "x")])).is_err(), "{bad}");
        }
        assert!(write(&dir, &files(&[("songs/a.json", "x")])).is_err(), "no project.json");
        assert!(!dir.exists());
    }

    #[test]
    #[cfg(unix)]
    fn does_not_follow_links_out_of_the_package() {
        let dir = scratch("links");
        let f = files(&[("project.json", "{}"), ("songs/a.json", "new")]);
        write(&dir, &f).unwrap();
        let outside = dir.with_file_name("outside.json");
        std::fs::write(&outside, "secret").unwrap();
        std::fs::remove_file(dir.join("songs/a.json")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("songs/a.json")).unwrap();
        assert!(read(&dir).is_err());
        write(&dir, &f).unwrap();
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "secret");
        assert_eq!(read(&dir), Ok(f));
    }

    #[test]
    fn a_new_package_can_replace_a_single_file() {
        let dir = scratch("replace");
        std::fs::write(&dir, "single file").unwrap();
        let f = files(&[("project.json", "{}")]);
        write(&dir, &f).unwrap();
        assert_eq!(read(&dir), Ok(f));
        assert_eq!(std::fs::read_dir(dir.parent().unwrap()).unwrap().count(), 1);
    }
}
