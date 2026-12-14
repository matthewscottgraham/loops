//! What a loaded SoundFont offers.

use rustysynth::SoundFont;
use serde::Serialize;

/// A preset in a SoundFont (bank 128 = drum kits).
#[derive(Debug, Clone, Serialize)]
pub struct PresetInfo {
    pub bank: i32,
    pub program: i32,
    pub name: String,
}

/// The SoundFont's presets, sorted by bank and program.
pub fn presets(soundfont: &SoundFont) -> Vec<PresetInfo> {
    let mut list: Vec<PresetInfo> = soundfont
        .get_presets()
        .iter()
        .map(|p| PresetInfo { bank: p.get_bank_number(), program: p.get_patch_number(), name: p.get_name().trim().to_string() })
        .collect();
    list.sort_by_key(|p| (p.bank, p.program));
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustysynth::{Synthesizer, SynthesizerSettings};
    use std::fs::File;
    use std::io::BufReader;
    use std::sync::Arc;

    fn bundled() -> Arc<SoundFont> {
        Arc::new(SoundFont::new(&mut BufReader::new(File::open(crate::bundled_soundfont_path()).unwrap())).unwrap())
    }

    /// The bundled SoundFont loads and a note produces audible output.
    #[test]
    fn soundfont_renders_audio() {
        let sf = bundled();
        let mut synth = Synthesizer::new(&sf, &SynthesizerSettings::new(48_000)).unwrap();
        synth.note_on(0, 60, 100);
        let (mut l, mut r) = (vec![0.0; 4800], vec![0.0; 4800]);
        synth.render(&mut l, &mut r);
        let peak = l.iter().chain(&r).fold(0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.01, "peak {peak}");
    }

    #[test]
    fn lists_presets_in_order() {
        let list = presets(&bundled());
        assert!(list.len() > 100);
        assert!(list.windows(2).all(|w| (w[0].bank, w[0].program) <= (w[1].bank, w[1].program)));
        assert!(list.iter().any(|p| p.bank == 0 && p.program == 0), "has a piano");
        assert!(list.iter().any(|p| p.bank == 128), "has drum kits");
    }

    /// `cargo test -p loops-engine dump_presets -- --ignored --nocapture` lists the bundled presets.
    #[test]
    #[ignore]
    fn dump_presets() {
        for p in presets(&bundled()) {
            if p.bank == 0 || p.bank == 128 {
                println!("{} {} {}", p.bank, p.program, p.name);
            }
        }
    }
}
