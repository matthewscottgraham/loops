//! The metronome: its settings, and the click it plays on the beats the
//! sequencer reports. The click is a short synthesized tone, so it sounds
//! the same whatever SoundFont is loaded and stays out of the song's mix.

use serde::{Deserialize, Serialize};

/// Longest count-in offered, in bars.
pub const MAX_COUNT_IN_BARS: u32 = 2;

/// Remembered between launches (settings.rs); changed live (`set_metronome`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetronomeSettings {
    /// Click on every beat while playing.
    pub enabled: bool,
    /// Click level, 0–1 (not affected by the master volume).
    pub volume: f32,
    /// Bars counted in before playback starts (clicks even when not enabled).
    pub count_in_bars: u32,
}

impl Default for MetronomeSettings {
    fn default() -> Self {
        MetronomeSettings { enabled: false, volume: 0.7, count_in_bars: 0 }
    }
}

impl MetronomeSettings {
    /// The settings with every value in range (they come from the page or a file).
    pub fn sanitized(self) -> Self {
        let volume = if self.volume.is_finite() { self.volume.clamp(0.0, 1.0) } else { Self::default().volume };
        MetronomeSettings { enabled: self.enabled, volume, count_in_bars: self.count_in_bars.min(MAX_COUNT_IN_BARS) }
    }
}

/// Pitch of the click on the first beat of a bar, and on the others.
const ACCENT_HZ: f32 = 1760.0;
const BEAT_HZ: f32 = 1320.0;
/// Level of the click on the other beats, relative to the accent.
const BEAT_LEVEL: f32 = 0.6;
/// Fade-in, so the click starts without a pop.
const ATTACK_SECONDS: f32 = 0.001;
/// Decay time constant (falls to about −70 dB in 60 ms).
const DECAY_SECONDS: f32 = 0.0075;
/// After this the click is silent and stops.
const LENGTH_SECONDS: f32 = 0.06;
/// The click at full volume peaks here, leaving room under the song.
const PEAK: f32 = 0.5;

/// One click at a time; a new one replaces any still sounding.
/// Real-time safe: no allocation or locking.
pub struct Click {
    sample_rate: f32,
    phase: f32,
    step: f32,
    level: f32,
    envelope: f32,
    decay: f32,
    age: u32,
    attack: u32,
    length: u32,
}

impl Click {
    pub fn new(sample_rate: f32) -> Self {
        let sample_rate = sample_rate.max(1.0);
        Click {
            sample_rate,
            phase: 0.0,
            step: 0.0,
            level: 0.0,
            envelope: 0.0,
            decay: (-1.0 / (DECAY_SECONDS * sample_rate)).exp(),
            age: 0,
            attack: ((ATTACK_SECONDS * sample_rate) as u32).max(1),
            length: 0,
        }
    }

    /// Start a click: higher and louder for the first beat of a bar.
    pub fn trigger(&mut self, accent: bool) {
        let hz = if accent { ACCENT_HZ } else { BEAT_HZ };
        self.step = std::f32::consts::TAU * hz / self.sample_rate;
        self.level = if accent { 1.0 } else { BEAT_LEVEL };
        self.phase = 0.0;
        self.envelope = 1.0;
        self.age = 0;
        self.length = (LENGTH_SECONDS * self.sample_rate) as u32;
    }

    pub fn is_sounding(&self) -> bool {
        self.age < self.length
    }

    /// Add the click to `left` and `right` at `volume` (0–1).
    pub fn mix_into(&mut self, left: &mut [f32], right: &mut [f32], volume: f32) {
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if !self.is_sounding() {
                return;
            }
            let fade_in = (self.age as f32 / self.attack as f32).min(1.0);
            let s = self.phase.sin() * self.envelope * fade_in * self.level * PEAK * volume;
            *l += s;
            *r += s;
            self.phase += self.step;
            if self.phase > std::f32::consts::TAU {
                self.phase -= std::f32::consts::TAU;
            }
            self.envelope *= self.decay;
            self.age += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render(click: &mut Click, frames: usize, volume: f32) -> Vec<f32> {
        let (mut l, mut r) = (vec![0.0; frames], vec![0.0; frames]);
        click.mix_into(&mut l, &mut r, volume);
        assert_eq!(l, r, "centred");
        l
    }

    fn peak(s: &[f32]) -> f32 {
        s.iter().fold(0f32, |m, x| m.max(x.abs()))
    }

    #[test]
    fn clicks_then_falls_silent() {
        let mut c = Click::new(48_000.0);
        assert!(!c.is_sounding(), "silent until triggered");
        c.trigger(true);
        let out = render(&mut c, 4800, 1.0);
        assert!(out[0].abs() < 1e-6, "starts from silence (no pop)");
        assert!(peak(&out[..480]) > 0.3, "audible");
        assert!(peak(&out[..480]) <= PEAK + 1e-6);
        assert!(peak(&out[2880..]) == 0.0, "stopped after 60 ms (2880 frames)");
        assert!(peak(&out[1440..2880]) < 0.01, "down about 35 dB by 30 ms");
        assert!(!c.is_sounding());
    }

    #[test]
    fn accent_is_louder_and_volume_scales_it() {
        let mut c = Click::new(48_000.0);
        c.trigger(true);
        let accent = peak(&render(&mut c, 2000, 1.0));
        c.trigger(false);
        let beat = peak(&render(&mut c, 2000, 1.0));
        assert!(beat < accent * 0.7, "accent {accent}, beat {beat}");
        c.trigger(true);
        assert_eq!(peak(&render(&mut c, 2000, 0.0)), 0.0, "volume 0 is silent");
    }

    #[test]
    fn mixes_into_what_is_there() {
        let mut c = Click::new(48_000.0);
        let (mut l, mut r) = (vec![0.25; 64], vec![-0.25; 64]);
        c.mix_into(&mut l, &mut r, 1.0);
        assert!(l.iter().all(|&s| s == 0.25) && r.iter().all(|&s| s == -0.25), "nothing added when silent");
    }

    #[test]
    fn settings_are_kept_in_range() {
        let s = MetronomeSettings { enabled: true, volume: 7.0, count_in_bars: 9 }.sanitized();
        assert_eq!(s, MetronomeSettings { enabled: true, volume: 1.0, count_in_bars: MAX_COUNT_IN_BARS });
        let s = MetronomeSettings { volume: f32::NAN, ..Default::default() }.sanitized();
        assert_eq!(s.volume, MetronomeSettings::default().volume);
        let parsed: MetronomeSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert_eq!(parsed, MetronomeSettings { enabled: true, ..Default::default() }, "missing fields default");
    }
}
