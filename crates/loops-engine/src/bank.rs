//! Banks (`.loopsbank`): a project ready to play in a game. One file holds
//! every song, compiled, with the project's parameters and signals, and a
//! SoundFont cut down to the sounds the songs use.
//!
//! ```text
//! "LOOPSBNK" · u32 version · u32 length · JSON · u32 length · SF2
//! ```
//!
//! Numbers are little-endian. The SF2 may be empty: the host then supplies
//! its own SoundFont.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt;

use rustysynth::SoundFont;
use serde::{Deserialize, Serialize};

use crate::model::{CompiledSong, DRUM_CHANNEL, EventKind, JumpWhen, MAX_PARAMETERS, MAX_SECTIONS, PlaybackModel};
use crate::sf2::{self, PresetUse};

const MAGIC: &[u8; 8] = b"LOOPSBNK";
/// Raised when an older runtime couldn't play a new bank correctly.
pub const VERSION: u32 = 1;

pub const MAX_SONGS: usize = 100;
pub const MAX_SIGNALS: usize = 128;
pub const MAX_ACTIONS: usize = 16;
/// Longest fade or glide a signal can ask for.
pub const MAX_SECONDS: f32 = 60.0;
const MAX_NAME_BYTES: usize = 400;

/// What a bank holds besides its sounds. Songs, sections and parameters are
/// referred to by index.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BankContent {
    pub songs: Vec<BankSong>,
    #[serde(default)]
    pub parameters: Vec<BankParameter>,
    #[serde(default)]
    pub signals: Vec<BankSignal>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BankSong {
    pub name: String,
    /// The song as the engine plays it. Parameter values are left out: they
    /// belong to the player, starting from [`BankParameter::default`].
    pub model: PlaybackModel,
    /// The names of the model's sections, in order.
    #[serde(default)]
    pub section_names: Vec<String>,
    /// As a stinger: the tick that lands on the moment asked for.
    #[serde(default)]
    pub hit_tick: u64,
    /// As a stinger: keep its own tempo, not the music's.
    #[serde(default)]
    pub keeps_tempo: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct BankParameter {
    pub name: String,
    /// Where it starts, 0–1.
    pub default: f32,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct BankSignal {
    pub name: String,
    pub actions: Vec<BankAction>,
}

/// One thing a signal does. Fades and glides are in seconds.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BankAction {
    PlaySong {
        song: usize,
        when: JumpWhen,
        #[serde(default)]
        fade: f32,
    },
    GoToSection {
        song: usize,
        section: usize,
        when: JumpWhen,
        #[serde(default)]
        fade: f32,
    },
    Stinger { song: usize, when: JumpWhen, duck_to: f32 },
    SetParameter {
        parameter: usize,
        value: f32,
        /// Missing: the engine's usual short glide.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seconds: Option<f32>,
    },
    Stop {
        #[serde(default)]
        fade: f32,
    },
}

/// A bank read back, checked and ready to play.
pub struct Bank {
    pub content: BankContent,
    /// None if the host is to supply one.
    pub soundfont: Option<SoundFont>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BankError {
    /// Made by a newer Loops, in this format version.
    Newer(u32),
    /// It isn't a bank, or it's damaged; the message says how.
    Damaged(String),
    /// This project can't be made into a bank; the message says why.
    Refused(String),
}

impl fmt::Display for BankError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BankError::Newer(v) => write!(f, "This bank was made by a newer version of Loops (bank format {v})."),
            BankError::Damaged(why) => write!(f, "This bank can't be read: {why}."),
            BankError::Refused(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for BankError {}

/// Make a bank, with the sounds the songs use cut from `soundfont` (the bytes
/// of an SF2 file), or with no sounds.
pub fn write(mut content: BankContent, soundfont: Option<&[u8]>) -> Result<Vec<u8>, BankError> {
    content.check().map_err(BankError::Refused)?;
    content.songs.iter_mut().for_each(|s| tidy(&mut s.model));
    let uses = uses(&content.songs);
    if uses.is_empty() {
        return Err(BankError::Refused("There's nothing to hear: every track with notes is muted, or there are no notes.".into()));
    }
    let json = serde_json::to_vec(&content).map_err(|e| BankError::Refused(e.to_string()))?;
    let sounds = match soundfont {
        Some(bytes) => sf2::trim(bytes, &uses).map_err(|e| BankError::Refused(e.to_string()))?,
        None => Vec::new(),
    };
    let mut out = Vec::with_capacity(MAGIC.len() + 12 + json.len() + sounds.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    for part in [&json, &sounds] {
        let size = u32::try_from(part.len()).map_err(|_| BankError::Refused("This project is too large for a bank.".into()))?;
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(part);
    }
    Ok(out)
}

/// Read a bank, checking everything it says.
pub fn read(bytes: &[u8]) -> Result<Bank, BankError> {
    let damaged = |why: &str| BankError::Damaged(why.into());
    let rest = bytes.strip_prefix(MAGIC).ok_or_else(|| damaged("it isn't a Loops bank"))?;
    let (version, rest) = number(rest)?;
    if version > VERSION {
        return Err(BankError::Newer(version));
    }
    let (json, rest) = part(rest)?;
    let (sounds, rest) = part(rest)?;
    if version == 0 || !rest.is_empty() {
        return Err(damaged("it has the wrong size"));
    }
    let content: BankContent = serde_json::from_slice(json).map_err(|e| BankError::Damaged(e.to_string()))?;
    content.check().map_err(|e| BankError::Damaged(e.trim_end_matches('.').into()))?;
    let soundfont = if sounds.is_empty() { None } else { Some(sf2::load(sounds).map_err(|e| BankError::Damaged(e.to_string().trim_end_matches('.').into()))?) };
    Ok(Bank { content, soundfont })
}

fn number(bytes: &[u8]) -> Result<(u32, &[u8]), BankError> {
    let (head, rest) = bytes.split_first_chunk::<4>().ok_or_else(|| BankError::Damaged("it's cut short".into()))?;
    Ok((u32::from_le_bytes(*head), rest))
}

/// A part that starts with its length.
fn part(bytes: &[u8]) -> Result<(&[u8], &[u8]), BankError> {
    let (size, rest) = number(bytes)?;
    rest.split_at_checked(size as usize).ok_or_else(|| BankError::Damaged("it's cut short".into()))
}

impl BankContent {
    /// Every index points at something, every number is in range, and every
    /// name can be looked up. The songs' own numbers are checked when they're
    /// compiled, as in the editor.
    fn check(&self) -> Result<(), String> {
        if self.songs.is_empty() {
            return Err("There are no songs.".into());
        }
        for (count, most, what) in [(self.songs.len(), MAX_SONGS, "songs"), (self.parameters.len(), MAX_PARAMETERS, "parameters"), (self.signals.len(), MAX_SIGNALS, "signals")] {
            if count > most {
                return Err(format!("There are too many {what} ({count}, at most {most})."));
            }
        }
        names("songs", self.songs.iter().map(|s| &s.name))?;
        names("parameters", self.parameters.iter().map(|p| &p.name))?;
        names("signals", self.signals.iter().map(|s| &s.name))?;
        for s in &self.songs {
            if s.section_names.len() != s.model.sections.len() || s.section_names.len() > MAX_SECTIONS {
                return Err(format!("The sections of “{}” don't match their names.", s.name));
            }
        }
        if let Some(p) = self.parameters.iter().find(|p| !(0.0..=1.0).contains(&p.default)) {
            return Err(format!("The parameter “{}” starts outside 0 to 1.", p.name));
        }
        for s in &self.signals {
            if s.actions.len() > MAX_ACTIONS || !s.actions.iter().all(|a| self.can_do(a)) {
                return Err(format!("The signal “{}” does something this project can't.", s.name));
            }
        }
        Ok(())
    }

    fn can_do(&self, action: &BankAction) -> bool {
        let seconds = |s: f32| (0.0..=MAX_SECONDS).contains(&s);
        let unit = |v: f32| (0.0..=1.0).contains(&v);
        match *action {
            BankAction::PlaySong { song, fade, .. } => song < self.songs.len() && seconds(fade),
            BankAction::GoToSection { song, section, fade, .. } => self.songs.get(song).is_some_and(|s| section < s.model.sections.len()) && seconds(fade),
            BankAction::Stinger { song, duck_to, .. } => song < self.songs.len() && unit(duck_to),
            BankAction::SetParameter { parameter, value, seconds: glide } => parameter < self.parameters.len() && unit(value) && glide.is_none_or(seconds),
            BankAction::Stop { fade } => seconds(fade),
        }
    }
}

/// A game finds things by name, so names must be there and differ.
fn names<'a>(what: &str, list: impl Iterator<Item = &'a String>) -> Result<(), String> {
    let mut seen = HashSet::new();
    for name in list {
        if name.trim().is_empty() || name.len() > MAX_NAME_BYTES || name.contains('\0') {
            return Err(format!("One of the {what} has a name a game can't use."));
        }
        if !seen.insert(name) {
            return Err(format!("Two {what} are called “{name}”. A game finds them by name, so rename one."));
        }
    }
    Ok(())
}

/// Leave out what's never heard or used: muted tracks' notes (the tracks
/// stay, as parameters refer to them by index) and the sliders' positions.
fn tidy(model: &mut PlaybackModel) {
    let (_, mix) = CompiledSong::compile(model);
    for (i, track) in model.tracks.iter_mut().enumerate() {
        if !mix.audible.get(i).copied().unwrap_or(false) {
            track.notes.clear();
        }
    }
    model.parameter_values.clear();
}

/// The presets the songs play, and which keys on each.
fn uses(songs: &[BankSong]) -> Vec<PresetUse> {
    let mut found: BTreeMap<(bool, u8), u128> = BTreeMap::new();
    for song in songs {
        let (song, _) = CompiledSong::compile(&song.model);
        let mut keys: BTreeMap<u8, u128> = BTreeMap::new();
        for e in song.events.iter().filter(|e| matches!(e.kind, EventKind::NoteOn { .. })) {
            *keys.entry(e.channel).or_default() |= 1 << e.key;
        }
        // Tracks past the 15th share channels, and then each other's programs.
        for (channel, program) in song.tracks.iter().copied().collect::<BTreeSet<_>>() {
            if let Some(keys) = keys.get(&channel) {
                *found.entry((channel == DRUM_CHANNEL, program)).or_default() |= keys;
            }
        }
    }
    found.into_iter().map(|((drums, program), keys)| PresetUse { drums, program, keys }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::{self, Pass, RenderJob};
    use serde_json::json;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, LazyLock};

    static BUNDLED: LazyLock<Vec<u8>> = LazyLock::new(|| std::fs::read(crate::bundled_soundfont_path()).unwrap());

    /// Content as the editor sends it: a song with a piano, a muted organ and
    /// drums, and a stinger.
    fn content() -> serde_json::Value {
        let track = |channel: u8, program: u8, mute: bool, pitch: u32| {
            let notes: Vec<_> = (0..4).map(|i| json!({ "tick": i * 960, "duration": 480, "pitch": pitch + i, "velocity": 100 })).collect();
            json!({ "channel": channel, "program": program, "volume": 0.8, "pan": 0.2, "mute": mute, "solo": false, "reverb": 0.3, "chorus": 0.1, "notes": notes })
        };
        let model = |tracks: Vec<serde_json::Value>| {
            json!({ "ppq": 960, "tempoMap": [{ "tick": 0, "bpm": 120 }], "meterMap": [], "loopRegion": null, "endTick": 3840, "masterVolume": 0.8, "tracks": tracks,
                "sections": [{ "start": 0, "end": 1920, "next": 0 }, { "start": 1920, "end": 3840 }], "parameterValues": [0.7],
                "mappings": [{ "parameter": 0, "target": { "kind": "trackVolume", "track": 2 }, "curve": [{ "x": 0, "y": 0.5 }, { "x": 1, "y": 1 }] }],
                "masterControls": [{ "tick": 0, "param": "lowpass", "value": 0.8 }] })
        };
        json!({
            "songs": [
                { "name": "Town", "model": model(vec![track(0, 0, false, 60), track(1, 19, true, 50), track(9, 0, false, 36)]), "sectionNames": ["Intro", "Loop"] },
                { "name": "Fanfare", "model": model(vec![track(0, 56, false, 67)]), "sectionNames": ["A", "B"], "hitTick": 960, "keepsTempo": true },
            ],
            "parameters": [{ "name": "Danger", "default": 0.25 }],
            "signals": [{ "name": "combat", "actions": [
                { "kind": "playSong", "song": 0, "when": "bar", "fade": 2 },
                { "kind": "goToSection", "song": 0, "section": 1, "when": "sectionEnd" },
                { "kind": "stinger", "song": 1, "when": "beat", "duckTo": 0.5 },
                { "kind": "setParameter", "parameter": 0, "value": 1, "seconds": 3 },
                { "kind": "stop" },
            ] }],
        })
    }

    fn parsed(v: &serde_json::Value) -> BankContent {
        serde_json::from_value(v.clone()).unwrap()
    }

    fn refused(change: impl Fn(&mut serde_json::Value)) -> String {
        let mut v = content();
        change(&mut v);
        match write(parsed(&v), None) {
            Err(BankError::Refused(why)) => why,
            other => panic!("not refused: {:?}", other.map(|b| b.len())),
        }
    }

    fn hear(model: &PlaybackModel, soundfont: &Arc<SoundFont>) -> Vec<u8> {
        render::render(RenderJob { soundfont, model, pass: Pass::Song, cancel: &AtomicBool::new(false), progress: &mut |_| {} }).unwrap()
    }

    #[test]
    fn a_bank_sounds_like_the_project() {
        let before = parsed(&content());
        let bytes = write(before.clone(), Some(&BUNDLED)).unwrap();
        assert!(bytes.len() < BUNDLED.len() / 10, "{}", bytes.len());
        let bank = read(&bytes).unwrap();
        let full = Arc::new(sf2::load(&BUNDLED).unwrap());
        let trimmed = Arc::new(bank.soundfont.unwrap());
        // The muted organ isn't in there.
        assert_eq!(trimmed.get_presets().len(), 3);
        for (a, b) in before.songs.iter().zip(&bank.content.songs) {
            let mut model = b.model.clone();
            assert!(model.parameter_values.is_empty());
            model.parameter_values = a.model.parameter_values.clone();
            assert!(hear(&a.model, &full) == hear(&model, &trimmed), "{} sounds different", a.name);
        }
    }

    #[test]
    fn keeps_names_signals_and_timing() {
        let before = parsed(&content());
        let bank = read(&write(before.clone(), None).unwrap()).unwrap();
        assert!(bank.soundfont.is_none());
        assert_eq!(bank.content.signals, before.signals);
        assert_eq!(bank.content.parameters, before.parameters);
        let s = &bank.content.songs[1];
        assert_eq!((s.name.as_str(), s.hit_tick, s.keeps_tempo), ("Fanfare", 960, true));
        assert_eq!(s.section_names, ["A", "B"]);
        assert_eq!(s.model.sections, before.songs[1].model.sections);
        assert_eq!(s.model.mappings, before.songs[1].model.mappings);
        assert_eq!(s.model.master_controls, before.songs[1].model.master_controls);
        // Tracks keep their places; a muted one loses its notes.
        assert_eq!(bank.content.songs[0].model.tracks.iter().map(|t| t.notes.len()).collect::<Vec<_>>(), [4, 0, 4]);
    }

    #[test]
    fn refuses_what_a_game_could_not_use() {
        assert!(refused(|v| v["songs"][1]["name"] = json!("Town")).contains("Two songs are called “Town”"));
        assert!(refused(|v| v["signals"][0]["name"] = json!(" ")).contains("signals"));
        assert!(refused(|v| v["songs"] = json!([])).contains("no songs"));
        assert!(refused(|v| v["parameters"][0]["default"] = json!(2)).contains("Danger"));
        for (at, key, value) in [(0, "song", json!(2)), (0, "fade", json!(-1)), (1, "section", json!(2)), (2, "duckTo", json!(1.5)), (3, "parameter", json!(1)), (3, "seconds", json!(61))] {
            assert!(refused(|v| v["signals"][0]["actions"][at][key] = value.clone()).contains("combat"), "{key}");
        }
        let silent = |v: &mut serde_json::Value| {
            for s in v["songs"].as_array_mut().unwrap() {
                s["model"]["tracks"].as_array_mut().unwrap().iter_mut().for_each(|t| t["mute"] = json!(true));
            }
        };
        assert!(refused(silent).contains("nothing to hear"));
    }

    #[test]
    fn refuses_damaged_and_newer_banks() {
        let good = write(parsed(&content()), None).unwrap();
        for cut in 0..good.len() {
            assert!(matches!(read(&good[..cut]), Err(BankError::Damaged(_))), "cut at {cut}");
        }
        assert!(matches!(read(&[&good[..], b"x"].concat()), Err(BankError::Damaged(_))));
        assert!(matches!(read(b"RIFF....sfbk"), Err(BankError::Damaged(_))));
        let mut newer = good.clone();
        newer[8] = 2;
        assert_eq!(read(&newer).err(), Some(BankError::Newer(2)));
        // A bank edited to point at nothing is refused on reading too.
        let at = good.windows(8).position(|w| w == b"\"song\":0").unwrap();
        let mut wrong = good.clone();
        wrong[at + 7] = b'9';
        assert!(matches!(read(&wrong), Err(BankError::Damaged(_))));
    }
}
