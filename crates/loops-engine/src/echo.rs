//! The master echo: a delay on the whole mix, timed in quarter notes so it
//! follows the tempo. A lane or a parameter sets how much of the mix goes in
//! (0–1); each repeat comes back `feedback` as loud and a little darker, and
//! what's already in rings out when the send is turned down. At rest (nothing
//! sent and the repeats died away) it's skipped, so the sound is untouched
//! until it's used.
//!
//! Runs on the audio thread: the line is allocated in `new`, and `process`
//! neither allocates nor locks.

use crate::model::EchoSettings;

/// The longest a repeat can wait (a slow song's half note at half tempo is cut to this).
pub const MAX_SECONDS: f32 = 4.0;
/// How quickly the send glides to a new value (time constant).
const SEND_GLIDE_SECONDS: f32 = 0.02;
/// How quickly the delay time follows a tempo change (it bends the repeats' pitch while it moves).
const TIME_GLIDE_SECONDS: f32 = 0.1;
/// Repeats lose their top above this, so each sounds further away.
const DAMP_HZ: f32 = 4_000.0;
/// A send this small counts as nothing.
const REST_SEND: f32 = 1e-4;
/// Repeats this quiet count as gone.
const SILENT: f32 = 1e-5;

pub struct Echo {
    sample_rate: f32,
    left: Vec<f32>,
    right: Vec<f32>,
    pos: usize,
    /// The send and the delay (in frames) now: they glide to their targets.
    send: f32,
    delay: f32,
    damp_left: f32,
    damp_right: f32,
    damp_k: f32,
    active: bool,
    /// Frames the repeats have been silent with nothing sent.
    quiet: usize,
}

impl Echo {
    pub fn new(sample_rate: f32) -> Self {
        let len = (MAX_SECONDS * sample_rate).ceil() as usize + 2;
        Echo {
            sample_rate,
            left: vec![0.0; len],
            right: vec![0.0; len],
            pos: 0,
            send: 0.0,
            delay: 1.0,
            damp_left: 0.0,
            damp_right: 0.0,
            damp_k: 1.0 - (-std::f32::consts::TAU * DAMP_HZ / sample_rate).exp(),
            active: false,
            quiet: 0,
        }
    }

    /// Drop the repeats (a new song): silent until something is sent again.
    pub fn reset(&mut self) {
        self.active = false;
    }

    /// Whether it's doing anything: sending, or still repeating.
    pub fn is_active(&self) -> bool {
        self.active
    }

    /// How long a repeat waits at `bpm`, in seconds (at most `MAX_SECONDS`).
    pub fn seconds(settings: EchoSettings, bpm: f64) -> f32 {
        if !(bpm.is_finite() && bpm > 0.0) {
            return MAX_SECONDS;
        }
        ((f64::from(settings.quarters) * 60.0 / bpm) as f32).min(MAX_SECONDS)
    }

    /// Echo a block in place. `send`: how much goes in (0–1); `seconds`: how
    /// long each repeat waits; `jump`: go straight to `send` instead of gliding.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32], send: f32, seconds: f32, feedback: f32, jump: bool) {
        let n = left.len().min(right.len());
        if n == 0 {
            return;
        }
        let send = if send.is_finite() { send.clamp(0.0, 1.0) } else { 0.0 };
        let feedback = if feedback.is_finite() { feedback.clamp(0.0, EchoSettings::MAX_FEEDBACK) } else { 0.0 };
        let len = self.left.len();
        let delay_to = if seconds.is_finite() { seconds * self.sample_rate } else { 1.0 }.clamp(1.0, (len - 2) as f32);
        if !self.active {
            if send <= REST_SEND {
                return;
            }
            self.left.fill(0.0);
            self.right.fill(0.0);
            self.damp_left = 0.0;
            self.damp_right = 0.0;
            self.send = 0.0;
            self.delay = delay_to;
            self.quiet = 0;
            self.active = true;
        }
        if jump {
            self.send = send;
            self.delay = delay_to;
        }
        // Glide once per block, ramping across it so nothing steps.
        let block = n as f32 / self.sample_rate;
        let send_end = self.send + (send - self.send) * (1.0 - (-block / SEND_GLIDE_SECONDS).exp());
        let delay_end = self.delay + (delay_to - self.delay) * (1.0 - (-block / TIME_GLIDE_SECONDS).exp());
        let mut loudest = 0f32;
        for i in 0..n {
            let t = (i + 1) as f32 / n as f32;
            let s = self.send + (send_end - self.send) * t;
            let d = self.delay + (delay_end - self.delay) * t;
            // Read `d` frames back, between samples.
            let mut at = self.pos as f32 - d;
            if at < 0.0 {
                at += len as f32;
            }
            let i0 = (at as usize).min(len - 1);
            let i1 = (i0 + 1) % len;
            let frac = at - i0 as f32;
            let wet_l = self.left[i0] + (self.left[i1] - self.left[i0]) * frac;
            let wet_r = self.right[i0] + (self.right[i1] - self.right[i0]) * frac;
            self.damp_left += (wet_l - self.damp_left) * self.damp_k;
            self.damp_right += (wet_r - self.damp_right) * self.damp_k;
            self.left[self.pos] = left[i] * s + self.damp_left * feedback;
            self.right[self.pos] = right[i] * s + self.damp_right * feedback;
            self.pos = (self.pos + 1) % len;
            left[i] += wet_l;
            right[i] += wet_r;
            loudest = loudest.max(wet_l.abs()).max(wet_r.abs());
        }
        self.send = send_end;
        self.delay = delay_end;
        // Once nothing goes in and a whole delay's worth came out silent, the line is empty.
        if send <= REST_SEND && self.send <= REST_SEND && loudest < SILENT {
            self.quiet += n;
            if self.quiet as f32 > self.delay + 1.0 {
                self.active = false;
            }
        } else {
            self.quiet = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48_000.0;

    /// Run `frames` of `input` (one impulse at frame 0 when `impulse`) through, in 64-frame blocks.
    fn run(echo: &mut Echo, frames: usize, send: f32, seconds: f32, feedback: f32, impulse: bool) -> Vec<f32> {
        let mut out = Vec::with_capacity(frames);
        let mut done = 0;
        while done < frames {
            let n = 64.min(frames - done);
            let mut l = vec![0f32; n];
            if impulse && done == 0 {
                l[0] = 1.0;
            }
            let mut r = l.clone();
            echo.process(&mut l, &mut r, send, seconds, feedback, true);
            out.extend_from_slice(&l);
            done += n;
        }
        out
    }

    #[test]
    fn at_rest_it_leaves_the_sound_alone() {
        let mut echo = Echo::new(RATE);
        let out = run(&mut echo, 4_800, 0.0, 0.25, 0.5, true);
        assert_eq!(out[0], 1.0);
        assert!(out[1..].iter().all(|&v| v == 0.0));
        assert!(!echo.is_active());
    }

    #[test]
    fn repeats_come_at_the_delay_and_fade() {
        let mut echo = Echo::new(RATE);
        let delay = 4_800; // 0.1 s
        let out = run(&mut echo, delay * 3 + 100, 1.0, 0.1, 0.5, true);
        assert_eq!(out[0], 1.0, "the dry sound passes as it was");
        let first = out[delay - 2..delay + 3].iter().fold(0f32, |m, v| m.max(v.abs()));
        let second = out[2 * delay - 4..2 * delay + 6].iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((first - 1.0).abs() < 0.01, "the first repeat comes a delay later: {first}");
        assert!(second > 0.05 && second < 0.5, "the next is quieter (and darker): {second}");
        assert!(out[1..delay - 2].iter().all(|v| v.abs() < 1e-6), "nothing before the first repeat");
    }

    #[test]
    fn it_rings_out_then_rests() {
        let mut echo = Echo::new(RATE);
        run(&mut echo, 64, 1.0, 0.05, 0.6, true);
        let out = run(&mut echo, 48_000, 0.0, 0.05, 0.6, false);
        assert!(out[..4_800].iter().any(|v| v.abs() > 0.01), "turning the send down lets the repeats ring");
        assert!(!echo.is_active(), "and once they've died away it rests");
    }

    #[test]
    fn its_time_follows_the_tempo() {
        let s = EchoSettings { quarters: 0.75, feedback: 0.4 };
        assert!((Echo::seconds(s, 120.0) - 0.375).abs() < 1e-6);
        assert!((Echo::seconds(s, 60.0) - 0.75).abs() < 1e-6);
        assert_eq!(Echo::seconds(EchoSettings { quarters: 4.0, feedback: 0.0 }, 30.0), MAX_SECONDS);
        assert_eq!(Echo::seconds(s, f64::NAN), MAX_SECONDS);
    }

    #[test]
    fn bad_values_do_nothing_harmful() {
        let mut echo = Echo::new(RATE);
        let out = run(&mut echo, 9_600, f32::NAN, f32::INFINITY, 5.0, true);
        assert!(out.iter().all(|v| v.is_finite()));
        let out = run(&mut echo, 48_000 * 2, 1.0, 0.01, 5.0, true);
        assert!(out.iter().all(|v| v.is_finite() && v.abs() < 20.0), "feedback is capped, so it never runs away");
    }
}
