//! Writing a file all at once: the new contents go to a hidden temporary file
//! beside it, which then replaces it. A failed or interrupted write never
//! leaves the file truncated or half-written, and the temporary file can't
//! collide with any other file (it's created new, under a unique name).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Replace `path`'s contents with `bytes`, all at once.
pub fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let (tmp, mut file) = create_temp(path)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    let result = written.and_then(|()| std::fs::rename(&tmp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// A new, empty hidden file in `path`'s folder, named after it.
fn create_temp(path: &Path) -> std::io::Result<(PathBuf, std::fs::File)> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().unwrap_or(Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    loop {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let tmp = dir.join(format!(".{name}.{}-{n}.saving", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(file) => return Ok((tmp, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/atomic-tests").join(name);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn writes_and_replaces_without_leaving_temporary_files() {
        let dir = scratch("replace");
        let file = dir.join("song.loops");
        write(&file, b"first").unwrap();
        write(&file, b"second").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"second");
        assert_eq!(entries(&dir), ["song.loops"]);
    }

    #[test]
    fn leaves_neighbouring_files_alone() {
        // The old scheme wrote song.loops via song.saving, overwriting any file of that name.
        let dir = scratch("neighbours");
        std::fs::write(dir.join("song.saving"), b"someone else's").unwrap();
        write(&dir.join("song.loops"), b"project").unwrap();
        assert_eq!(std::fs::read(dir.join("song.saving")).unwrap(), b"someone else's");
        assert_eq!(entries(&dir), ["song.loops", "song.saving"]);
    }

    #[test]
    fn a_failed_write_changes_nothing() {
        let dir = scratch("fails");
        // Replacing a folder with a file fails at the rename, after the temporary file is written.
        std::fs::create_dir(dir.join("taken")).unwrap();
        assert!(write(&dir.join("taken"), b"data").is_err());
        assert_eq!(entries(&dir), ["taken"]);
        assert!(write(&dir.join("missing/song.loops"), b"data").is_err());
    }
}
