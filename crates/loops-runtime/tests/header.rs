//! The C header: that it's up to date, and that C can use the library.

mod common;

use std::path::{Path, PathBuf};

const CRATE: &str = env!("CARGO_MANIFEST_DIR");

fn generated() -> String {
    let config = cbindgen::Config {
        language: cbindgen::Language::C,
        header: Some("/* Plays Loops banks (.loopsbank) in games. MIT licence: see LICENSE.\n * Made from src/ffi.rs; don't edit. */".into()),
        include_guard: Some("LOOPS_H".into()),
        no_includes: true,
        sys_includes: vec!["stddef.h".into(), "stdint.h".into()],
        cpp_compat: true,
        usize_is_size_t: true,
        documentation_style: cbindgen::DocumentationStyle::C99,
        ..Default::default()
    };
    let mut out = Vec::new();
    cbindgen::Builder::new().with_config(config).with_src(Path::new(CRATE).join("src/ffi.rs")).generate().unwrap().write(&mut out);
    // Rust's own notes on safety mean nothing in C.
    let text = String::from_utf8(out).unwrap();
    let mut kept = String::new();
    let mut safety = false;
    for line in text.lines() {
        safety = line.starts_with("//") && (safety || line.contains("# Safety"));
        if safety {
            while kept.ends_with("//\n") {
                kept.truncate(kept.len() - 3);
            }
        } else {
            kept += line.trim_end();
            kept.push('\n');
        }
    }
    kept
}

/// After a change to ffi.rs: `UPDATE_HEADER=1 cargo test -p loops-runtime --test header`.
#[test]
fn the_header_is_up_to_date() {
    let path = Path::new(CRATE).join("include/loops.h");
    if std::env::var_os("UPDATE_HEADER").is_some() {
        std::fs::write(&path, generated()).unwrap();
    }
    let current = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
    assert!(current == generated(), "include/loops.h is out of date: run this test with UPDATE_HEADER=1");
}

/// The most recently built `libloops_runtime*.a` under `dir`, a few levels down.
#[cfg(unix)]
fn newest_static_library(dir: &Path) -> Option<PathBuf> {
    fn walk(dir: &Path, depth: u32, found: &mut Vec<(std::time::SystemTime, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if path.is_dir() {
                if depth > 0 {
                    walk(&path, depth - 1, found);
                }
            } else if name.starts_with("libloops_runtime")
                && name.ends_with(".a")
                && let Ok(modified) = entry.metadata().and_then(|m| m.modified())
            {
                found.push((modified, path));
            }
        }
    }
    let mut found = Vec::new();
    walk(dir, 3, &mut found);
    found.into_iter().max_by_key(|(modified, _)| *modified).map(|(_, path)| path)
}

/// Compile smoke.c against the header and the library, and run it.
#[cfg(unix)]
#[test]
fn c_can_use_it() {
    use std::process::Command;
    // The newest static library in this profile's output (`cargo build` puts it
    // in target/<profile>; tests leave it nearer the test, where Cargo's layout says).
    let deps: PathBuf = std::env::current_exe().unwrap().parent().unwrap().into();
    let profile = deps.parent().unwrap();
    let library = newest_static_library(profile).expect("the static library: run `cargo build -p loops-runtime` first");
    let dir = deps.join(format!("loops-smoke-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (program, bank) = (dir.join("smoke"), dir.join("test.loopsbank"));
    std::fs::write(&bank, &*common::BANK).unwrap();
    let built = Command::new("cc")
        .args(["-std=c99", "-Wall", "-Wextra", "-Werror", "-o"])
        .args([&program, &Path::new(CRATE).join("tests/smoke.c"), &library])
        .args(["-lpthread", "-lm"])
        .output()
        .unwrap();
    let ran = built.status.success().then(|| Command::new(&program).arg(&bank).output().unwrap());
    let _ = std::fs::remove_dir_all(&dir);
    assert!(built.status.success(), "{}", String::from_utf8_lossy(&built.stderr));
    let ran = ran.unwrap();
    assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
}
