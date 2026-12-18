//! The master filters: a low-pass and a high-pass on the whole mix, ahead of
//! the master bus's make-up gain and limiter. Each is a 12 dB/octave
//! Butterworth biquad whose cutoff follows a 0–1 lane value on a log scale
//! from 20 Hz to 20 kHz. Cutoffs glide to new values so automation never
//! steps or clicks, and a filter at rest (low-pass fully open, high-pass fully
//! closed) is skipped entirely, so the sound is untouched until it's used.
//!
//! Runs on the audio thread: no allocation, no locks.

use crate::model::MasterParam;

/// Lowest and highest cutoff a lane can reach.
const MIN_HZ: f32 = 20.0;
const MAX_HZ: f32 = 20_000.0;
/// Cutoffs stay below this share of the sample rate, where the biquad is stable and accurate.
const MAX_SHARE_OF_RATE: f32 = 0.45;
/// Butterworth: flat passband, no resonant bump.
const Q: f32 = std::f32::consts::FRAC_1_SQRT_2;
/// How quickly a cutoff glides to a new value (time constant).
const GLIDE_SECONDS: f32 = 0.02;
/// Within this of its resting value a filter counts as at rest.
const REST_EPSILON: f32 = 1e-3;

/// Where the filters and the echo's send should be: lane values, 0–1, and
/// whether to jump there rather than glide (after a seek, a loop wrap or a
/// new song).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FilterTargets {
    pub lowpass: f32,
    pub highpass: f32,
    /// Where the song's parameters put them (at rest when nothing drives
    /// them). The more closed of lane and parameter wins.
    pub param_lowpass: f32,
    pub param_highpass: f32,
    /// Jump to the target at the next block (cleared once applied).
    pub jump_lowpass: bool,
    pub jump_highpass: bool,
    /// The echo's send from its lane and from the parameters: the more wins.
    pub echo: f32,
    pub param_echo: f32,
    pub jump_echo: bool,
}

impl Default for FilterTargets {
    /// Both at rest.
    fn default() -> Self {
        FilterTargets {
            lowpass: MasterParam::Lowpass.rest(),
            highpass: MasterParam::Highpass.rest(),
            param_lowpass: MasterParam::Lowpass.rest(),
            param_highpass: MasterParam::Highpass.rest(),
            jump_lowpass: false,
            jump_highpass: false,
            echo: 0.0,
            param_echo: 0.0,
            jump_echo: false,
        }
    }
}

impl FilterTargets {
    /// Set one filter's target (ignores non-finite values; clamps to 0–1).
    /// `jump`: go straight there instead of gliding.
    pub fn set(&mut self, param: MasterParam, value: f32, jump: bool) {
        if !value.is_finite() {
            return;
        }
        let v = value.clamp(0.0, 1.0);
        match param {
            MasterParam::Lowpass => {
                self.lowpass = v;
                self.jump_lowpass |= jump;
            }
            MasterParam::Highpass => {
                self.highpass = v;
                self.jump_highpass |= jump;
            }
            MasterParam::Echo => {
                self.echo = v;
                self.jump_echo |= jump;
            }
            MasterParam::Unknown => {}
        }
    }

    /// Where the parameters put each filter and the echo (none: at rest). They glide there.
    pub fn set_from_parameters(&mut self, lowpass: Option<f32>, highpass: Option<f32>, echo: Option<f32>) {
        self.param_echo = echo.filter(|v| v.is_finite()).map_or(0.0, |v| v.clamp(0.0, 1.0));
        self.param_lowpass = lowpass.filter(|v| v.is_finite()).map_or(MasterParam::Lowpass.rest(), |v| v.clamp(0.0, 1.0));
        self.param_highpass = highpass.filter(|v| v.is_finite()).map_or(MasterParam::Highpass.rest(), |v| v.clamp(0.0, 1.0));
    }
}

/// Cutoff frequency for a 0–1 lane value: 20 Hz at 0, 20 kHz at 1, evenly in octaves.
pub fn cutoff_hz(value: f32) -> f32 {
    MIN_HZ * (MAX_HZ / MIN_HZ).powf(value.clamp(0.0, 1.0))
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Lowpass,
    Highpass,
}

/// One biquad, transposed direct form II, for both channels.
#[derive(Debug, Clone, Copy)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    /// State per channel: (z1, z2).
    l: (f32, f32),
    r: (f32, f32),
}

impl Biquad {
    fn new() -> Self {
        Biquad { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0, l: (0.0, 0.0), r: (0.0, 0.0) }
    }

    /// RBJ cookbook coefficients for `kind` at `hz`.
    fn tune(&mut self, kind: Kind, hz: f32, sample_rate: f32) {
        let hz = hz.clamp(MIN_HZ, sample_rate * MAX_SHARE_OF_RATE);
        let w0 = std::f32::consts::TAU * hz / sample_rate;
        let (sin, cos) = w0.sin_cos();
        let alpha = sin / (2.0 * Q);
        let a0 = 1.0 + alpha;
        let (b0, b1, b2) = match kind {
            Kind::Lowpass => ((1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0),
            Kind::Highpass => ((1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0),
        };
        self.b0 = b0 / a0;
        self.b1 = b1 / a0;
        self.b2 = b2 / a0;
        self.a1 = -2.0 * cos / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    fn reset(&mut self) {
        self.l = (0.0, 0.0);
        self.r = (0.0, 0.0);
    }

    #[inline]
    fn step(&self, z: &mut (f32, f32), x: f32) -> f32 {
        let y = self.b0 * x + z.0;
        z.0 = self.b1 * x - self.a1 * y + z.1;
        z.1 = self.b2 * x - self.a2 * y;
        y
    }

    fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        let (mut zl, mut zr) = (self.l, self.r);
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            *l = self.step(&mut zl, *l);
            *r = self.step(&mut zr, *r);
        }
        // Denormals and runaway state can't survive: flush anything unusable.
        let clean = |z: (f32, f32)| if z.0.is_finite() && z.1.is_finite() { z } else { (0.0, 0.0) };
        self.l = clean(zl);
        self.r = clean(zr);
    }
}

/// One filter: its glide toward the target, and whether it's in use.
#[derive(Debug, Clone, Copy)]
struct Stage {
    kind: Kind,
    rest: f32,
    /// The value the cutoff is at now (gliding toward the target).
    value: f32,
    active: bool,
    biquad: Biquad,
}

impl Stage {
    fn new(kind: Kind, rest: f32) -> Self {
        Stage { kind, rest, value: rest, active: false, biquad: Biquad::new() }
    }

    fn process(&mut self, target: f32, jump: bool, left: &mut [f32], right: &mut [f32], sample_rate: f32) {
        let frames = left.len().min(right.len());
        if frames == 0 {
            return;
        }
        let glide = if jump { 1.0 } else { 1.0 - (-(frames as f32) / (GLIDE_SECONDS * sample_rate)).exp() };
        self.value += (target - self.value) * glide;
        let resting = (target - self.rest).abs() < REST_EPSILON && (self.value - self.rest).abs() < REST_EPSILON;
        if resting {
            self.value = self.rest;
            self.active = false;
            return;
        }
        if !self.active {
            self.biquad.reset();
            self.active = true;
        }
        self.biquad.tune(self.kind, cutoff_hz(self.value), sample_rate);
        self.biquad.process(&mut left[..frames], &mut right[..frames]);
    }
}

/// The low-pass and high-pass, in that order.
pub struct MasterFilters {
    sample_rate: f32,
    lowpass: Stage,
    highpass: Stage,
}

impl MasterFilters {
    pub fn new(sample_rate: f32) -> Self {
        MasterFilters {
            sample_rate,
            lowpass: Stage::new(Kind::Lowpass, MasterParam::Lowpass.rest()),
            highpass: Stage::new(Kind::Highpass, MasterParam::Highpass.rest()),
        }
    }

    /// Filter a block in place, gliding (or jumping) toward `targets`, and
    /// clear their jump flags. Call with short blocks (the engine uses 64
    /// frames): cutoffs move once per block.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32], targets: &mut FilterTargets) {
        // (The echo's send is the echo's to use: see `echo.rs`.)
        self.lowpass.process(targets.lowpass.min(targets.param_lowpass), targets.jump_lowpass, left, right, self.sample_rate);
        self.highpass.process(targets.highpass.max(targets.param_highpass), targets.jump_highpass, left, right, self.sample_rate);
        targets.jump_lowpass = false;
        targets.jump_highpass = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48_000.0;

    /// RMS of a sine at `hz` after the filters settle at `targets`.
    fn rms_through(targets: FilterTargets, hz: f32) -> f32 {
        let mut f = MasterFilters::new(RATE);
        let mut t = 0usize;
        let mut sum = 0.0f64;
        let mut n = 0usize;
        // One second in 64-frame blocks; measure the last quarter.
        for block in 0..750 {
            let mut l = [0f32; 64];
            for s in l.iter_mut() {
                *s = (std::f32::consts::TAU * hz * t as f32 / RATE).sin();
                t += 1;
            }
            let mut r = l;
            f.process(&mut l, &mut r, &mut targets.clone());
            if block >= 560 {
                for (a, b) in l.iter().zip(&r) {
                    assert!(a.is_finite() && b.is_finite());
                    sum += f64::from(a * a);
                    n += 1;
                }
            }
        }
        (sum / n as f64).sqrt() as f32
    }

    const FULL: f32 = std::f32::consts::FRAC_1_SQRT_2;

    #[test]
    fn cutoff_scale_spans_the_audible_range() {
        assert!((cutoff_hz(0.0) - 20.0).abs() < 1e-3);
        assert!((cutoff_hz(1.0) - 20_000.0).abs() < 0.5);
        assert!((cutoff_hz(0.5) - 632.5).abs() < 1.0, "geometric middle");
        assert_eq!(cutoff_hz(-3.0), cutoff_hz(0.0));
    }

    #[test]
    fn at_rest_the_signal_is_untouched() {
        let mut f = MasterFilters::new(RATE);
        let mut l: Vec<f32> = (0..64).map(|i| (i as f32 * 0.37).sin()).collect();
        let mut r = l.clone();
        let before = l.clone();
        f.process(&mut l, &mut r, &mut FilterTargets::default());
        assert_eq!(l, before);
        assert_eq!(r, before);
    }

    #[test]
    fn lowpass_cuts_highs_and_keeps_lows() {
        // Cutoff ~400 Hz.
        let targets = FilterTargets { lowpass: 0.433, ..FilterTargets::default() };
        assert!(rms_through(targets, 100.0) > FULL * 0.9, "lows pass");
        assert!(rms_through(targets, 6_400.0) < FULL * 0.01, "four octaves up is ~48 dB down");
    }

    #[test]
    fn highpass_cuts_lows_and_keeps_highs() {
        // Cutoff ~2 kHz.
        let targets = FilterTargets { highpass: 0.667, ..FilterTargets::default() };
        assert!(rms_through(targets, 8_000.0) > FULL * 0.9, "highs pass");
        assert!(rms_through(targets, 125.0) < FULL * 0.01, "four octaves down is ~48 dB down");
    }

    #[test]
    fn the_more_closed_of_lane_and_parameter_wins() {
        let mut targets = FilterTargets { lowpass: 0.9, highpass: 0.1, ..FilterTargets::default() };
        targets.set_from_parameters(Some(0.433), Some(f32::NAN), Some(2.0));
        assert!(rms_through(targets, 6_400.0) < FULL * 0.01, "the parameter closes the low-pass");
        assert_eq!(targets.param_highpass, MasterParam::Highpass.rest());
        assert_eq!(targets.param_echo, 1.0, "the echo's send is clamped");
        targets.set_from_parameters(None, None, None);
        assert_eq!(targets.param_echo, 0.0);
        assert!(rms_through(targets, 6_400.0) > FULL * 0.5, "back to the lane");
    }

    #[test]
    fn targets_ignore_nonsense() {
        let mut t = FilterTargets::default();
        t.set(MasterParam::Lowpass, f32::NAN, true);
        t.set(MasterParam::Highpass, 7.0, false);
        t.set(MasterParam::Unknown, 0.2, true);
        assert_eq!(t, FilterTargets { lowpass: 1.0, highpass: 1.0, jump_lowpass: false, jump_highpass: false, ..FilterTargets::default() });
    }

    /// Sweeping to the extremes and back stays finite and comes back to rest.
    #[test]
    fn sweeps_are_stable() {
        let mut f = MasterFilters::new(44_100.0);
        for (i, target) in [0.0f32, 1.0, 0.0, 0.5, 1.0].into_iter().enumerate() {
            for _ in 0..200 {
                let mut l = [0.5f32; 64];
                let mut r = [-0.5f32; 64];
                f.process(&mut l, &mut r, &mut FilterTargets { lowpass: target, highpass: 1.0 - target, ..FilterTargets::default() });
                assert!(l.iter().chain(&r).all(|s| s.is_finite() && s.abs() < 4.0), "step {i}");
            }
        }
        assert!(!f.lowpass.active && !f.highpass.active, "both back at rest");
    }

    /// A jump lands on the target at once (a glide would take ~20 ms) and is cleared.
    #[test]
    fn jumps_skip_the_glide() {
        let mut f = MasterFilters::new(RATE);
        let mut t = FilterTargets::default();
        t.set(MasterParam::Lowpass, 0.0, true);
        let (mut l, mut r) = ([0f32; 64], [0f32; 64]);
        f.process(&mut l, &mut r, &mut t);
        assert_eq!(f.lowpass.value, 0.0);
        assert!(!t.jump_lowpass, "cleared once applied");
        t.set(MasterParam::Lowpass, 1.0, false);
        f.process(&mut l, &mut r, &mut t);
        assert!(f.lowpass.value > 0.0 && f.lowpass.value < 0.2, "glides: {}", f.lowpass.value);
    }
}
