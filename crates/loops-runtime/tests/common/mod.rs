//! A bank to test with: two songs, a stinger, a parameter and signals.
#![allow(dead_code)] // Each test file uses its own part.

use std::sync::LazyLock;

use loops_engine::bank::{self, BankContent};
use serde_json::{Value, json};

pub const RATE: u32 = 44_100;

pub static SOUNDFONT: LazyLock<Vec<u8>> =
    LazyLock::new(|| std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../src-tauri/resources/GeneralUser-GS.sf2")).unwrap());

/// A bank of `content()`, with its own sounds.
pub static BANK: LazyLock<Vec<u8>> = LazyLock::new(|| bank::write(content(), Some(&SOUNDFONT)).unwrap());

fn track(channel: u8, program: u8, pitch: u32, bars: u32) -> Value {
    let notes: Vec<_> = (0..bars * 4).map(|i| json!({ "tick": i * 960, "duration": 700, "pitch": pitch + i % 5, "velocity": 70 + i % 4 * 10 })).collect();
    json!({ "channel": channel, "program": program, "volume": 0.8, "pan": 0.3, "mute": false, "solo": false, "reverb": 0.3, "chorus": 0.1, "notes": notes })
}

fn model(bars: u32, bpm: u32, tracks: Vec<Value>) -> Value {
    json!({ "ppq": 960, "tempoMap": [{ "tick": 0, "bpm": bpm }], "meterMap": [], "loopRegion": null, "endTick": bars * 3840, "masterVolume": 0.8, "tracks": tracks })
}

/// "Town" loops its second section; "Battle" has its drums and filter on the
/// parameter; "Fanfare" is a stinger with a beat before its hit.
pub fn content() -> BankContent {
    let mut town = model(4, 120, vec![track(0, 0, 60, 4), track(1, 48, 48, 4)]);
    town["sections"] = json!([{ "start": 0, "end": 3840 }, { "start": 3840, "end": 11520, "next": 3840 }, { "start": 11520, "end": 15360 }]);
    let mut battle = model(4, 150, vec![track(0, 30, 45, 4), track(9, 0, 36, 4)]);
    battle["mappings"] = json!([
        { "parameter": 0, "target": { "kind": "trackVolume", "track": 1 }, "curve": [{ "x": 0, "y": 0.2 }, { "x": 1, "y": 1 }] },
        { "parameter": 0, "target": { "kind": "tempo" }, "curve": [{ "x": 0, "y": 1 }, { "x": 1, "y": 1.5 }] },
    ]);
    serde_json::from_value(json!({
        "songs": [
            { "name": "Town", "model": town, "sectionNames": ["Intro", "Loop", "Out"] },
            { "name": "Battle", "model": battle },
            { "name": "Fanfare", "model": model(1, 120, vec![track(0, 56, 67, 1)]), "hitTick": 960 },
        ],
        "parameters": [{ "name": "Danger", "default": 0.25 }],
        "signals": [
            { "name": "explore", "actions": [{ "kind": "playSong", "song": 0, "when": "now" }, { "kind": "setParameter", "parameter": 0, "value": 0.6, "seconds": 2 }] },
            { "name": "combat", "actions": [{ "kind": "playSong", "song": 1, "when": "bar", "fade": 0.5 }, { "kind": "setParameter", "parameter": 0, "value": 1, "seconds": 1 }] },
            { "name": "leave", "actions": [{ "kind": "goToSection", "song": 0, "section": 2, "when": "bar" }] },
            { "name": "found", "actions": [{ "kind": "stinger", "song": 2, "when": "bar", "duckTo": 0.4 }] },
            { "name": "quiet", "actions": [{ "kind": "stop", "fade": 0.3 }] },
        ],
    }))
    .unwrap()
}
