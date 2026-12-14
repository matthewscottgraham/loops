//! The master bus: master volume, a fixed make-up gain, then a look-ahead
//! peak limiter. The live output and offline renders both go through it, so
//! the app plays at the level its exports are written at.
//!
//! Runs on the audio thread: everything is allocated in `new`, and
//! `process` neither allocates nor locks. Samples are handled one at a time,
//! so the result doesn't depend on the block size.

/// Added to the mix before the limiter. rustysynth halves its own output, and
/// GM SoundFonts leave plenty of headroom besides, so without this songs play
/// around −12 dBFS. Chosen so typical songs come near the ceiling with the
/// master at its default (0.8) and only dense ones are limited much.
pub const MAKEUP_DB: f32 = 9.0;
/// No sample leaves the bus louder than this (−1 dBFS).
pub const CEILING: f32 = 0.891;
/// How far the limiter looks ahead, so it turns down before a peak arrives.
const LOOKAHEAD_SECONDS: f32 = 0.0015;
/// How quickly it lets go after a peak.
const RELEASE_SECONDS: f32 = 0.1;

pub struct MasterBus {
    makeup: f32,
    lookahead: usize,
    /// Delay lines holding the last `lookahead` frames.
    delay_l: Vec<f32>,
    delay_r: Vec<f32>,
    pos: usize,
    /// Sliding minimum of the gain each frame needs, over the look-ahead
    /// window: a monotonic queue in a fixed ring of (frame, gain).
    window: Vec<(u64, f32)>,
    head: usize,
    len: usize,
    frame: u64,
    /// The held minimum, let go slowly (instant down, `release` up).
    env: f32,
    release: f32,
    /// Moving average of `env` over the look-ahead: the gain applied. Every
    /// value it averages is at most what the frame coming out needs, so the
    /// output stays under the ceiling, and the cut ramps in smoothly.
    smooth: Vec<f32>,
    smooth_pos: usize,
    smooth_sum: f64,
    /// Frames the final safety clamp had to cut (should stay ~0).
    #[cfg(test)]
    clamped: usize,
}

impl MasterBus {
    pub fn new(sample_rate: f32) -> Self {
        let lookahead = ((LOOKAHEAD_SECONDS * sample_rate).round() as usize).max(1);
        MasterBus {
            makeup: 10f32.powf(MAKEUP_DB / 20.0),
            lookahead,
            delay_l: vec![0.0; lookahead],
            delay_r: vec![0.0; lookahead],
            pos: 0,
            window: vec![(0, 1.0); lookahead + 1],
            head: 0,
            len: 0,
            frame: 0,
            env: 1.0,
            release: (-1.0 / (RELEASE_SECONDS * sample_rate)).exp(),
            smooth: vec![1.0; lookahead],
            smooth_pos: 0,
            smooth_sum: lookahead as f64,
            #[cfg(test)]
            clamped: 0,
        }
    }

    /// Frames the output runs behind the input.
    pub fn latency(&self) -> usize {
        self.lookahead
    }

    /// Apply `volume` (the master slider) and the make-up gain, then limit,
    /// in place. Returns the loudest sample written.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32], volume: f32) -> f32 {
        let k = volume * self.makeup;
        let mut peak = 0f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let (a, b) = (*l * k, *r * k);
            let loud = a.abs().max(b.abs());
            let need = if loud > CEILING { CEILING / loud } else { 1.0 };
            let held = self.push_need(need);
            self.env = if held < self.env { held } else { held + (self.env - held) * self.release };
            self.smooth_sum += f64::from(self.env) - f64::from(self.smooth[self.smooth_pos]);
            self.smooth[self.smooth_pos] = self.env;
            self.smooth_pos = (self.smooth_pos + 1) % self.lookahead;
            let gain = (self.smooth_sum / self.lookahead as f64) as f32;

            // The frame from `lookahead` ago comes out now.
            let (dl, dr) = (self.delay_l[self.pos], self.delay_r[self.pos]);
            self.delay_l[self.pos] = a;
            self.delay_r[self.pos] = b;
            self.pos = (self.pos + 1) % self.lookahead;
            let (mut ol, mut or) = (dl * gain, dr * gain);
            if ol.abs() > CEILING || or.abs() > CEILING {
                // Only rounding can get here: never let it through.
                ol = ol.clamp(-CEILING, CEILING);
                or = or.clamp(-CEILING, CEILING);
                #[cfg(test)]
                {
                    self.clamped += 1;
                }
            }
            *l = ol;
            *r = or;
            peak = peak.max(ol.abs()).max(or.abs());
        }
        peak
    }

    /// Add this frame's needed gain; returns the smallest over the window
    /// (this frame and the `lookahead` before it, which are still queued).
    fn push_need(&mut self, need: f32) -> f32 {
        let cap = self.window.len();
        // Drop larger gains from the back: they can never be the minimum again.
        while self.len > 0 {
            let back = (self.head + self.len - 1) % cap;
            if self.window[back].1 >= need {
                self.len -= 1;
            } else {
                break;
            }
        }
        self.window[(self.head + self.len) % cap] = (self.frame, need);
        self.len += 1;
        // Drop frames that have left the window from the front.
        let oldest = self.frame.saturating_sub(self.lookahead as u64);
        while self.window[self.head].0 < oldest {
            self.head = (self.head + 1) % cap;
            self.len -= 1;
        }
        self.frame += 1;
        self.window[self.head].1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48_000.0;

    fn run(bus: &mut MasterBus, input: &[f32], volume: f32, block: usize) -> Vec<f32> {
        let mut out = Vec::new();
        for chunk in input.chunks(block) {
            let (mut l, mut r) = (chunk.to_vec(), chunk.to_vec());
            bus.process(&mut l, &mut r, volume);
            out.extend(l);
        }
        out
    }

    fn unity() -> f32 {
        1.0 / 10f32.powf(MAKEUP_DB / 20.0)
    }

    #[test]
    fn quiet_audio_passes_through_delayed() {
        let mut bus = MasterBus::new(RATE);
        let input: Vec<f32> = (0..2000).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        let out = run(&mut bus, &input, unity(), 64);
        let d = bus.latency();
        for i in d..input.len() {
            assert!((out[i] - input[i - d]).abs() < 1e-5, "frame {i}");
        }
    }

    #[test]
    fn loud_bursts_never_pass_the_ceiling_and_turn_down_in_advance() {
        let mut bus = MasterBus::new(RATE);
        let mut input = vec![0.1f32; 2000 + RATE as usize];
        for (i, s) in input.iter_mut().enumerate().skip(1000).take(1000) {
            *s = 4.0 * if i % 2 == 0 { 1.0 } else { -1.0 };
        }
        let out = run(&mut bus, &input, unity(), 64);
        assert!(out.iter().all(|s| s.abs() <= CEILING + 1e-6));
        // Turned down before the burst arrived, so the clamp barely had to act.
        assert!(bus.clamped <= 2, "clamped {}", bus.clamped);
        let d = bus.latency();
        assert!(out[1000 + d].abs() > CEILING * 0.95, "the burst is loud, not crushed");
        // And it lets go again after: back near unity well within a second.
        let late = out[out.len() - 1];
        assert!(late > 0.09 && late <= 0.1 + 1e-6, "recovered: {late}");
    }

    #[test]
    fn block_size_makes_no_difference() {
        let input: Vec<f32> = (0..5000).map(|i| (i as f32 * 0.013).sin() * (1.0 + (i / 700) as f32)).collect();
        let a = run(&mut MasterBus::new(RATE), &input, 0.8, 64);
        let b = run(&mut MasterBus::new(RATE), &input, 0.8, 5000);
        let c = run(&mut MasterBus::new(RATE), &input, 0.8, 7);
        assert_eq!(a, b);
        assert_eq!(a, c);
    }

    #[test]
    fn makeup_and_volume_scale_the_mix() {
        let mut bus = MasterBus::new(RATE);
        let input = vec![0.01f32; 500];
        let out = run(&mut bus, &input, 1.0, 64);
        let expected = 0.01 * 10f32.powf(MAKEUP_DB / 20.0);
        assert!((out[499] - expected).abs() < 1e-6);
    }
}
