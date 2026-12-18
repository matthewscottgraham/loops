//! Offline rendering: plays a song on a deck of its own (its synths, buses and
//! effects, as playback has them), as fast as it can, into a WAV file. Runs off the audio thread, so playback carries on.
//! It goes through the same master bus as the live output (make-up gain and
//! limiter), so the file is as loud as the app plays it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};

use crate::deck::{Deck, Strips};
use crate::master::MasterBus;
use crate::model::{CompiledSong, EventKind, LoopRegion, PlaybackModel, ResolvedMix, MAX_PARAMETERS};
use crate::player::SUB_BLOCK;

/// Files are written at CD rate, whatever the output device runs at.
pub const RENDER_RATE: u32 = 44_100;
/// Longest song rendered (the whole song is held in memory while rendering).
pub const MAX_SECONDS: f64 = 15.0 * 60.0;
/// The reverb tail after the song's end stops at this, silent or not.
const TAIL_MAX_SECONDS: f64 = 5.0;
/// Below this (−80 dB) the tail counts as silent.
const SILENCE: f32 = 1e-4;
/// The tail ends after this much silence (and that silence is cut off).
const SILENT_RUN_SECONDS: f64 = 0.1;

/// What to render.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pass {
    /// From the start to the model's end, then the reverb tail.
    Song,
    /// One pass of a loop that joins up when repeated: the second of two
    /// passes, so what rings on from the end overlaps the start, as it does
    /// when the app loops it.
    Loop,
}

#[derive(Debug, PartialEq)]
pub enum RenderError {
    Cancelled,
    /// Can't be rendered; the message says why, for the user.
    Refused(String),
}

/// One render. `progress` gets 0–1 as it goes; setting `cancel` stops it.
pub struct RenderJob<'a> {
    pub soundfont: &'a Arc<SoundFont>,
    pub model: &'a PlaybackModel,
    pub pass: Pass,
    pub cancel: &'a AtomicBool,
    pub progress: &'a mut dyn FnMut(f32),
}

/// Render the job to a 16-bit stereo WAV file.
pub fn render(job: RenderJob) -> Result<Vec<u8>, RenderError> {
    let samples = render_samples(job)?;
    wav(&samples, RENDER_RATE)
}

fn render_samples(job: RenderJob) -> Result<Vec<f32>, RenderError> {
    let RenderJob { soundfont, model, pass, cancel, progress } = job;
    let (mut song, mix) = CompiledSong::compile(model);
    check(&song, &mix)?;
    // An export is the song as laid out: section ends that loop or jump would never finish.
    song.sections.clear();
    song.loop_region = match pass {
        Pass::Song => None,
        Pass::Loop => Some(LoopRegion { start_tick: 0, end_tick: song.end_tick }),
    };
    let rate = RENDER_RATE as f64;
    let one_pass = (seconds_to(&song, song.end_tick) * rate).ceil() as usize;
    let mut bus = MasterBus::new(RENDER_RATE as f32);
    // The bus runs this far behind: render that much more, and drop it from the front.
    let delay = bus.latency();
    let main = match pass {
        Pass::Song => one_pass,
        Pass::Loop => one_pass.saturating_mul(2).saturating_add(delay),
    };
    let tail_max = match pass {
        Pass::Song => (TAIL_MAX_SECONDS * rate) as usize,
        Pass::Loop => 0,
    };

    // A deck as playback has, with a synth for the main mix and each of the song's buses.
    let settings = SynthesizerSettings::new(RENDER_RATE as i32);
    let synths = (0..=song.bus_count())
        .map(|_| Synthesizer::new(soundfont, &settings))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| RenderError::Refused(format!("This SoundFont can't be used: {e:?}")))?;
    let mut deck = Deck::new(Strips::new(synths, RENDER_RATE as f32), RENDER_RATE as f32);
    // The parameters stay where the song was sent with them.
    let values = parameter_values(&song);
    let _ = deck.start(0, Arc::new(song), Arc::new(mix), 0.0, 0.0, &values);

    let mut out: Vec<f32> = Vec::with_capacity(main.saturating_add(tail_max).saturating_mul(2));
    let (mut left, mut right) = ([0f32; SUB_BLOCK], [0f32; SUB_BLOCK]);
    let mut block = |deck: &mut Deck, out: &mut Vec<f32>, frames: usize| -> (f32, bool) {
        let (l, r) = (&mut left[..frames], &mut right[..frames]);
        l.fill(0.0);
        r.fill(0.0);
        deck.advance(frames);
        // At the song's master volume (the deck applies it).
        deck.mix_into(l, r);
        let peak = bus.process(l, r, 1.0);
        for (a, b) in l.iter().zip(r.iter()) {
            out.push(*a);
            out.push(*b);
        }
        // Repeats leave gaps between them: the tail isn't over while an echo still has some.
        (peak, deck.is_echoing())
    };

    let mut reported = 0f32;
    let mut rendered = 0;
    while rendered < main {
        if cancel.load(Ordering::Relaxed) {
            return Err(RenderError::Cancelled);
        }
        let frames = SUB_BLOCK.min(main - rendered);
        block(&mut deck, &mut out, frames);
        rendered += frames;
        let done = rendered as f32 / main as f32;
        if done - reported >= 0.01 {
            reported = done;
            progress(done);
        }
    }

    match pass {
        Pass::Song => {
            deck.release();
            let silent_run = (SILENT_RUN_SECONDS * rate) as usize;
            let (mut tail, mut silent) = (0, 0);
            while tail < tail_max && silent < silent_run {
                if cancel.load(Ordering::Relaxed) {
                    return Err(RenderError::Cancelled);
                }
                let frames = SUB_BLOCK.min(tail_max - tail);
                let (peak, echoing) = block(&mut deck, &mut out, frames);
                silent = if peak < SILENCE && !echoing { silent + frames } else { 0 };
                tail += frames;
            }
            // Cut the silence the tail ended on.
            out.truncate(out.len().saturating_sub(silent * 2));
        }
        Pass::Loop => {
            // The second pass, from where the bus delay puts it.
            out.drain(..(one_pass + delay) * 2);
            out.truncate(one_pass * 2);
        }
    }
    if pass == Pass::Song {
        // The song starts after the bus delay. (A tail cut at TAIL_MAX loses
        // its last 1.5 ms; one that ended in silence loses nothing.)
        out.drain(..(delay * 2).min(out.len()));
    }
    progress(1.0);
    Ok(out)
}

/// Refuse what can't (or shouldn't) be rendered.
fn check(song: &CompiledSong, mix: &ResolvedMix) -> Result<(), RenderError> {
    if song.end_tick == 0 {
        return Err(RenderError::Refused("There's nothing to export: the song has no clips.".into()));
    }
    let audible = song
        .events
        .iter()
        .any(|e| matches!(e.kind, EventKind::NoteOn { .. }) && e.tick < song.end_tick && mix.is_audible(e.track));
    if !audible {
        return Err(RenderError::Refused("There's nothing to hear: every track with notes is muted, or there are no notes.".into()));
    }
    let seconds = seconds_to(song, song.end_tick);
    if !seconds.is_finite() || seconds > MAX_SECONDS {
        return Err(RenderError::Refused(format!(
            "This is too long to export as audio: the limit is {} minutes.",
            MAX_SECONDS / 60.0
        )));
    }
    Ok(())
}

/// The parameters' values as the song was sent.
fn parameter_values(song: &CompiledSong) -> [f32; MAX_PARAMETERS] {
    let mut values = [0.0; MAX_PARAMETERS];
    values.iter_mut().zip(&song.parameter_values).for_each(|(v, &p)| *v = p);
    values
}

/// Seconds from the start of the song to `tick`, following its tempo map
/// and the parameters driving its tempo.
fn seconds_to(song: &CompiledSong, tick: u64) -> f64 {
    song.seconds_at(tick as f64) / song.tempo_scale(&parameter_values(song))
}

/// Interleaved stereo samples (−1 to 1) as a 16-bit PCM WAV file.
pub fn wav(samples: &[f32], rate: u32) -> Result<Vec<u8>, RenderError> {
    let too_long = || RenderError::Refused("This is too long to save as a WAV file.".into());
    let data_len = u32::try_from(samples.len().checked_mul(2).ok_or_else(too_long)?).map_err(|_| too_long())?;
    let riff_len = data_len.checked_add(36).ok_or_else(too_long)?;
    let (channels, bits) = (2u16, 16u16);
    let block_align = channels * bits / 8;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_len.to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * block_align as u32).to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        let v = if s.is_finite() { (s.clamp(-1.0, 1.0) * 32767.0).round() as i16 } else { 0 };
        out.extend_from_slice(&v.to_le_bytes());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::*;
    use std::fs::File;
    use std::io::BufReader;
    use std::sync::OnceLock;

    fn soundfont() -> &'static Arc<SoundFont> {
        static SF: OnceLock<Arc<SoundFont>> = OnceLock::new();
        SF.get_or_init(|| {
            let path = crate::bundled_soundfont_path();
            Arc::new(SoundFont::new(&mut BufReader::new(File::open(path).unwrap())).unwrap())
        })
    }

    fn mix(volume: f32, mute: bool) -> TrackMix {
        TrackMix { volume, pan: 0.0, mute, solo: false, reverb: 0.3, chorus: 0.0 }
    }

    /// Two bars at 120 bpm (two seconds), one piano note per beat.
    fn model() -> PlaybackModel {
        PlaybackModel {
            ppq: 960,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            meter_map: vec![],
            loop_region: None,
            end_tick: 3840,
            master_volume: 0.8,
            tracks: vec![TrackIn {
                channel: 0,
                program: 0,
                mix: mix(0.8, false),
                notes: (0..4).map(|i| NoteIn { tick: i * 960, duration: 480, pitch: 60 + i as u8 * 4, velocity: 100 }).collect(),
                controls: vec![],
                bus: 0,
            }],
            no_clicks: false,
            master_controls: vec![],
            echo: None,
            buses: vec![],
            sections: vec![],
            parameter_values: vec![],
            mappings: vec![],
        }
    }

    fn run(model: &PlaybackModel, pass: Pass, cancel: bool) -> Result<Vec<f32>, RenderError> {
        let cancel = AtomicBool::new(cancel);
        let mut last = 0.0;
        let mut progress = |p: f32| {
            assert!(p >= last, "progress went back");
            last = p;
        };
        let out = render_samples(RenderJob { soundfont: soundfont(), model, pass, cancel: &cancel, progress: &mut progress });
        if out.is_ok() {
            assert_eq!(last, 1.0, "ends at 100%");
        }
        out
    }

    fn peak(samples: &[f32]) -> f32 {
        samples.iter().fold(0f32, |m, s| m.max(s.abs()))
    }

    #[test]
    fn song_renders_its_length_plus_a_short_tail() {
        let out = run(&model(), Pass::Song, false).unwrap();
        let frames = out.len() / 2;
        let rate = RENDER_RATE as usize;
        assert!(frames > 2 * rate, "at least the song: {frames}");
        assert!(frames <= 2 * rate + (TAIL_MAX_SECONDS as usize) * rate + SUB_BLOCK, "tail capped: {frames}");
        assert!(peak(&out[..rate * 2]) > 0.01, "audible");
        assert!(peak(&out) <= crate::master::CEILING + 1e-6, "under the ceiling");
        assert!(peak(&out[..SUB_BLOCK]) > 0.0, "starts on the first note, not after the bus delay");
    }

    /// Exports go through the master filters as playback does: a low-pass
    /// closed right down leaves almost nothing of a piano melody.
    #[test]
    fn exports_follow_the_master_filters() {
        let open = run(&model(), Pass::Song, false).unwrap();
        let mut closed = model();
        closed.master_controls = vec![MasterControlIn { tick: 0, param: MasterParam::Lowpass, value: 0.0 }];
        let muffled = run(&closed, Pass::Song, false).unwrap();
        let rms = |s: &[f32]| (s.iter().map(|x| f64::from(x * x)).sum::<f64>() / s.len() as f64).sqrt();
        let n = RENDER_RATE as usize * 2;
        assert!(rms(&muffled[..n]) < rms(&open[..n]) * 0.1, "a 20 Hz low-pass leaves little: {} vs {}", rms(&muffled[..n]), rms(&open[..n]));
    }

    /// Exports have the echo too, and their tail waits for its repeats.
    #[test]
    fn exports_echo_and_wait_for_the_repeats() {
        let dry = run(&model(), Pass::Song, false).unwrap();
        let mut wet = model();
        wet.master_controls = vec![MasterControlIn { tick: 0, param: MasterParam::Echo, value: 1.0 }];
        // A half note at 120 bpm: a second between repeats, past the tail's silence check.
        wet.echo = Some(EchoSettings { quarters: 2.0, feedback: 0.5 });
        let echoed = run(&wet, Pass::Song, false).unwrap();
        assert!(echoed.len() > dry.len() + RENDER_RATE as usize * 2, "the tail runs on through the repeats: {} vs {}", echoed.len(), dry.len());
        let rate = RENDER_RATE as usize * 2;
        assert!(peak(&echoed[2 * rate..]) > 0.01, "repeats after the song ends");
        assert!(peak(&echoed) <= crate::master::CEILING + 1e-6, "under the ceiling");
    }

    /// The model with a second track (a bass line on channel 1) and one bus.
    fn with_bus(bus: BusIn, on_bus: u8) -> PlaybackModel {
        let mut m = model();
        let mut bass = m.tracks[0].clone();
        bass.channel = 1;
        bass.program = 33;
        bass.notes.iter_mut().for_each(|n| n.pitch -= 24);
        bass.bus = on_bus;
        m.tracks.push(bass);
        m.buses = vec![bus];
        m
    }

    fn at_rest() -> BusIn {
        BusIn { volume: 1.0, controls: vec![], echo: None }
    }

    fn rms(s: &[f32]) -> f64 {
        (s.iter().map(|x| f64::from(x * x)).sum::<f64>() / s.len().max(1) as f64).sqrt()
    }

    /// A bus at rest sounds as if its tracks were on no bus at all (its own
    /// synth, summed: the same within rounding).
    #[test]
    fn a_bus_at_rest_changes_nothing() {
        let plain = run(&with_bus(at_rest(), 0), Pass::Song, false).unwrap();
        let bused = run(&with_bus(at_rest(), 1), Pass::Song, false).unwrap();
        let worst = plain.iter().zip(&bused).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
        // Rounding can keep a reverb tail a hair over the silence line a little longer.
        let slack = RENDER_RATE as usize / 5 * 2;
        assert!(plain.len().abs_diff(bused.len()) < slack, "{} vs {}", plain.len(), bused.len());
        assert!(worst < 1e-3, "differs by {worst}");
    }

    /// A bus's volume and filters work on its tracks only.
    #[test]
    fn a_bus_works_on_its_tracks_only() {
        let n = RENDER_RATE as usize * 2;
        let only_main = {
            let mut m = with_bus(at_rest(), 1);
            m.tracks[1].mix.mute = true;
            run(&m, Pass::Song, false).unwrap()
        };
        let silent_bus = run(&with_bus(BusIn { volume: 0.0, ..at_rest() }, 1), Pass::Song, false).unwrap();
        let worst = only_main[..n].iter().zip(&silent_bus[..n]).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
        assert!(worst < 1e-3, "a silent bus leaves just the other track: off by {worst}");

        let full = run(&with_bus(at_rest(), 1), Pass::Song, false).unwrap();
        let closed = BusIn { controls: vec![MasterControlIn { tick: 0, param: MasterParam::Lowpass, value: 0.0 }], ..at_rest() };
        let muffled = run(&with_bus(closed, 1), Pass::Song, false).unwrap();
        let (full, muffled, main) = (rms(&full[..n]), rms(&muffled[..n]), rms(&only_main[..n]));
        assert!(muffled < full * 0.95 && muffled > main * 0.9, "closing the bus's low-pass takes away its track, not the other: {muffled} of {full}, main alone {main}");
    }

    /// A parameter can turn a bus down; tracks on a bus the song hasn't play on the main mix.
    #[test]
    fn bus_parameters_and_missing_buses() {
        let n = RENDER_RATE as usize * 2;
        let mut m = with_bus(at_rest(), 1);
        m.parameter_values = vec![0.0];
        m.mappings = vec![MappingIn { parameter: 0, target: ParamTarget::BusVolume { bus: 1 }, curve: vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 1.0, y: 1.0 }] }];
        let down = run(&m, Pass::Song, false).unwrap();
        let only_main = {
            let mut m = with_bus(at_rest(), 1);
            m.tracks[1].mix.mute = true;
            run(&m, Pass::Song, false).unwrap()
        };
        assert!((rms(&down[..n]) - rms(&only_main[..n])).abs() < 1e-3, "the parameter at 0 silences the bus");

        let plain = run(&with_bus(at_rest(), 0), Pass::Song, false).unwrap();
        let mut stray = with_bus(at_rest(), 3);
        stray.buses.clear();
        let stray = run(&stray, Pass::Song, false).unwrap();
        assert_eq!(plain, stray, "a bus the song hasn't is no bus");
    }

    #[test]
    fn loop_is_exactly_one_pass() {
        let out = run(&model(), Pass::Loop, false).unwrap();
        assert_eq!(out.len(), 2 * RENDER_RATE as usize * 2);
        assert!(peak(&out) <= crate::master::CEILING + 1e-6, "under the ceiling");
    }

    #[test]
    fn follows_tempo_changes() {
        let mut m = model();
        // Second bar at 60 bpm: 1 s + 2 s.
        m.tempo_map.push(TempoPoint { tick: 1920, bpm: 60.0 });
        let out = run(&m, Pass::Loop, false).unwrap();
        assert_eq!(out.len(), 3 * RENDER_RATE as usize * 2);
    }

    #[test]
    fn follows_the_parameters_tempo() {
        let plain = run(&model(), Pass::Loop, false).unwrap().len();
        let mut m = model();
        m.parameter_values = vec![1.0];
        m.mappings = vec![MappingIn { parameter: 0, target: ParamTarget::Tempo, curve: vec![CurvePoint { x: 0.0, y: 0.5 }, CurvePoint { x: 1.0, y: 1.0 }] }];
        let double = run(&m, Pass::Loop, false).unwrap().len();
        assert!(double.abs_diff(plain / 2) <= 2, "{double} against {plain}");
    }

    #[test]
    fn cancelling_stops_it() {
        assert_eq!(run(&model(), Pass::Song, true), Err(RenderError::Cancelled));
    }

    #[test]
    fn refuses_empty_muted_and_overlong_songs() {
        let mut empty = model();
        empty.end_tick = 0;
        assert!(matches!(run(&empty, Pass::Song, false), Err(RenderError::Refused(_))));

        let mut muted = model();
        muted.tracks[0].mix.mute = true;
        assert!(matches!(run(&muted, Pass::Song, false), Err(RenderError::Refused(_))));

        let mut silent = model();
        silent.tracks[0].notes.clear();
        assert!(matches!(run(&silent, Pass::Song, false), Err(RenderError::Refused(_))));

        let mut long = model();
        long.tempo_map[0].bpm = 1.0;
        long.end_tick = 960 * 1200; // 1200 beats at 1 bpm: 20 hours
        assert!(matches!(run(&long, Pass::Song, false), Err(RenderError::Refused(_))));
    }

    #[test]
    fn plays_at_the_app_level_under_the_ceiling() {
        use crate::master::CEILING;
        // Quiet: not turned up to the ceiling any more, just the make-up gain.
        let mut quiet = model();
        quiet.master_volume = 0.1;
        let q = peak(&run(&quiet, Pass::Song, false).unwrap());
        let mut louder = model();
        louder.master_volume = 0.2;
        let l = peak(&run(&louder, Pass::Song, false).unwrap());
        assert!(q < CEILING * 0.5, "quiet stays quiet: {q}");
        assert!((l / q - 2.0).abs() < 0.02, "level follows the master: {}", l / q);
        // Loud: limited, never past the ceiling.
        let mut loud = model();
        loud.master_volume = 1.0;
        loud.tracks[0].mix.volume = 1.0;
        loud.tracks[0].notes.iter_mut().for_each(|n| n.velocity = 127);
        assert!(peak(&run(&loud, Pass::Song, false).unwrap()) <= CEILING + 1e-6);
    }

    #[test]
    fn automation_is_in_the_export() {
        // Expression down to silence over the first bar, held there for the second.
        let mut m = model();
        m.tracks[0].controls = (0..=16).map(|i| ControlIn { tick: i * 120, controller: 11, value: 127 - (i * 127 / 16) as u8 }).collect();
        let out = run(&m, Pass::Loop, false).unwrap();
        let half = out.len() / 2;
        let (first, second) = (peak(&out[..half]), peak(&out[half..]));
        assert!(first > 0.05, "audible at first: {first}");
        assert!(second < first * 0.05, "faded out: {second} vs {first}");
    }

    #[test]
    fn writes_a_valid_wav() {
        let bytes = wav(&[1.0, -1.0, 0.0, 0.5, f32::NAN, 3.0], 44_100).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 36 + 12);
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 2, "stereo");
        assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), 44_100);
        assert_eq!(u32::from_le_bytes(bytes[28..32].try_into().unwrap()), 44_100 * 4, "byte rate");
        assert_eq!(u16::from_le_bytes([bytes[34], bytes[35]]), 16, "bits");
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 12);
        let s: Vec<i16> = bytes[44..].chunks(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
        assert_eq!(s, vec![32767, -32767, 0, 16384, 0, 32767]);
    }
}
