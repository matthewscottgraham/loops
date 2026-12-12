//! Real-time-safe sequencer: advances a tick position by audio frames and
//! fires MIDI events into a [`MidiSink`], along with the beats it passes
//! (for the metronome) and an optional count-in before the song starts.
//! No allocation in `advance`.

use std::sync::Arc;

use super::model::{CompiledSong, EventKind, ResolvedMix, NUM_CHANNELS};

pub trait MidiSink {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8);
    fn note_off(&mut self, channel: u8, key: u8);
    fn control_change(&mut self, channel: u8, controller: u8, value: u8);
    fn program_change(&mut self, channel: u8, program: u8);
    /// A beat passed (the metronome's cue). Most sinks ignore it.
    fn beat(&mut self, _beat: Beat) {}
}

/// A beat of the song or of the count-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Beat {
    /// The first beat of a bar.
    pub accent: bool,
    /// Part of the count-in before the song starts.
    pub count_in: bool,
}

/// Bars of count-in still to play, in ticks at the tempo where playback started.
#[derive(Clone, Copy, Default)]
struct CountIn {
    left: f64,
    total: f64,
    beat: f64,
    beats_per_bar: u32,
}

const MAX_ACTIVE: usize = 2048;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Active {
    track: u16,
    channel: u8,
    key: u8,
}

pub struct Sequencer {
    song: Arc<CompiledSong>,
    mix: Arc<ResolvedMix>,
    playing: bool,
    tick: f64,
    cursor: usize,
    /// Notes currently sounding; fixed capacity, never reallocated.
    active: Vec<Active>,
    /// Last value sent per channel for each of the mixer CCs (volume, pan, reverb, chorus).
    sent: [[Option<u8>; 4]; NUM_CHANNELS],
    /// The next beat to report, and whether it starts a bar.
    next_beat: (f64, bool),
    count_in: CountIn,
}

impl Sequencer {
    pub fn new() -> Self {
        Sequencer {
            song: Arc::new(CompiledSong::empty()),
            mix: Arc::new(ResolvedMix::empty()),
            playing: false,
            tick: 0.0,
            cursor: 0,
            active: Vec::with_capacity(MAX_ACTIVE),
            sent: [[None; 4]; NUM_CHANNELS],
            next_beat: (0.0, true),
            count_in: CountIn::default(),
        }
    }

    pub fn master(&self) -> f32 {
        self.mix.master
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn tick(&self) -> f64 {
        self.tick
    }

    /// Swap in a new song and its mix. Returns the old ones so the caller can
    /// drop them off the audio thread.
    pub fn set_song(
        &mut self,
        song: Arc<CompiledSong>,
        mix: Arc<ResolvedMix>,
        sink: &mut impl MidiSink,
    ) -> (Arc<CompiledSong>, Arc<ResolvedMix>) {
        self.release_all(sink);
        for (ch, prog) in song.channel_programs().iter().enumerate() {
            if let Some(p) = prog {
                sink.program_change(ch as u8, *p);
            }
        }
        let old_song = std::mem::replace(&mut self.song, song);
        self.cursor = self.song.event_index_at(self.tick);
        self.next_beat = self.song.beat_at_or_after(self.tick);
        let old_mix = self.set_mix(mix, sink);
        (old_song, old_mix)
    }

    /// Apply a mixer change live: sends only changed CCs and silences notes
    /// on tracks that became inaudible. Returns the old mix.
    pub fn set_mix(&mut self, mix: Arc<ResolvedMix>, sink: &mut impl MidiSink) -> Arc<ResolvedMix> {
        for (ch, sent) in self.sent.iter_mut().enumerate().take(NUM_CHANNELS) {
            for (slot, (cc, value)) in mix.channel_ccs(ch).into_iter().enumerate() {
                if let Some(v) = value
                    && sent[slot] != Some(v)
                {
                    sink.control_change(ch as u8, cc, v);
                    sent[slot] = Some(v);
                }
            }
        }
        let mut i = 0;
        while i < self.active.len() {
            let a = self.active[i];
            if mix.is_audible(a.track) {
                i += 1;
            } else {
                sink.note_off(a.channel, a.key);
                self.active.swap_remove(i);
            }
        }
        std::mem::replace(&mut self.mix, mix)
    }

    /// Re-send programs and mixer CCs, e.g. after another sequencer used the synth.
    pub fn resync(&mut self, sink: &mut impl MidiSink) {
        for (ch, prog) in self.song.channel_programs().iter().enumerate() {
            if let Some(p) = prog {
                sink.program_change(ch as u8, *p);
            }
        }
        self.sent = [[None; 4]; NUM_CHANNELS];
        let mix = self.mix.clone();
        self.set_mix(mix, sink);
    }

    pub fn play(&mut self) {
        self.play_with_count_in(0);
    }

    /// Play after `bars` bars of count-in beats, at the tempo and time
    /// signature where playback starts (none for 0).
    pub fn play_with_count_in(&mut self, bars: u32) {
        self.playing = true;
        self.next_beat = self.song.beat_at_or_after(self.tick);
        self.count_in = CountIn::default();
        if bars > 0 {
            let (beats_per_bar, _) = self.song.meter_at(self.tick);
            let beat = self.song.beat_ticks_at(self.tick);
            let total = (bars * beats_per_bar) as f64 * beat;
            self.count_in = CountIn { left: total, total, beat, beats_per_bar };
        }
    }

    /// Count-in beats still to play, counting the one sounding now (0 when not counting in).
    pub fn count_in_beats(&self) -> u32 {
        let c = &self.count_in;
        if c.left > 0.0 { (c.left / c.beat - 1e-9).ceil() as u32 } else { 0 }
    }

    pub fn stop(&mut self, sink: &mut impl MidiSink) {
        self.playing = false;
        self.count_in = CountIn::default();
        self.release_all(sink);
    }

    pub fn seek(&mut self, tick: f64, sink: &mut impl MidiSink) {
        self.release_all(sink);
        self.tick = tick.max(0.0);
        self.cursor = self.song.event_index_at(self.tick);
        self.next_beat = self.song.beat_at_or_after(self.tick);
    }

    /// Advance by `frames` at `sample_rate`, firing every event that falls
    /// inside the elapsed tick range. Callers should keep `frames` small
    /// (e.g. 64) so tempo changes and event timing stay tight.
    pub fn advance(&mut self, frames: usize, sample_rate: f64, sink: &mut impl MidiSink) {
        if !self.playing || frames == 0 {
            return;
        }
        let ticks_per_frame = self.song.bpm_at(self.tick) / 60.0 * self.song.ppq / sample_rate;
        let mut remaining = frames as f64 * ticks_per_frame;
        if self.count_in.left > 0.0 {
            remaining = self.advance_count_in(remaining, sink);
            if remaining <= 0.0 {
                return;
            }
        }

        // Bounded loop: each iteration either finishes or consumes a wrap.
        for _ in 0..64 {
            let target = self.tick + remaining;

            let loop_end = self.song.loop_region.filter(|r| self.tick < r.end_tick as f64);

            if let Some(region) = loop_end {
                let end = region.end_tick as f64;
                if target >= end {
                    self.beats_until(end, sink);
                    self.fire_until(end, sink);
                    self.release_all(sink);
                    remaining = target - end;
                    self.tick = region.start_tick as f64;
                    self.cursor = self.song.event_index_at(self.tick);
                    self.next_beat = self.song.beat_at_or_after(self.tick);
                    continue;
                }
            } else if self.song.end_tick > 0 && target >= self.song.end_tick as f64 {
                self.beats_until(self.song.end_tick as f64, sink);
                self.fire_until(self.song.end_tick as f64, sink);
                self.stop(sink);
                self.tick = 0.0;
                self.cursor = 0;
                return;
            }

            self.beats_until(target, sink);
            self.fire_until(target, sink);
            self.tick = target;
            return;
        }
    }

    /// Spend up to `ticks` of the count-in, reporting its beats. Returns the ticks left over.
    fn advance_count_in(&mut self, ticks: f64, sink: &mut impl MidiSink) -> f64 {
        let c = self.count_in;
        let start = c.total - c.left;
        let used = ticks.min(c.left);
        let end = start + used;
        let mut k = (start / c.beat - 1e-9).ceil().max(0.0);
        // Bounded: a block spans few beats; the cap only guards odd input.
        for _ in 0..256 {
            if k * c.beat >= end {
                break;
            }
            sink.beat(Beat { accent: (k as u64).is_multiple_of(c.beats_per_bar as u64), count_in: true });
            k += 1.0;
        }
        self.count_in.left = if c.left - used <= 1e-9 { 0.0 } else { c.left - used };
        ticks - used
    }

    /// Report the song's beats before `end`.
    fn beats_until(&mut self, end: f64, sink: &mut impl MidiSink) {
        // Bounded: beats are at least a tick apart, and a block spans few.
        for _ in 0..256 {
            let (tick, accent) = self.next_beat;
            if tick >= end {
                return;
            }
            sink.beat(Beat { accent, count_in: false });
            self.next_beat = self.song.beat_at_or_after(tick + 0.5);
        }
    }

    fn fire_until(&mut self, end: f64, sink: &mut impl MidiSink) {
        let song = &self.song;
        while let Some(ev) = song.events.get(self.cursor) {
            if ev.tick as f64 >= end {
                break;
            }
            let a = Active { track: ev.track, channel: ev.channel, key: ev.key };
            match ev.kind {
                EventKind::NoteOn { velocity } => {
                    if self.mix.is_audible(ev.track) {
                        sink.note_on(ev.channel, ev.key, self.mix.scaled_velocity(ev.track, velocity));
                        if self.active.len() < MAX_ACTIVE {
                            self.active.push(a);
                        }
                    }
                }
                EventKind::NoteOff => {
                    if let Some(i) = self.active.iter().position(|&x| x == a) {
                        sink.note_off(ev.channel, ev.key);
                        self.active.swap_remove(i);
                    }
                }
            }
            self.cursor += 1;
        }
    }

    fn release_all(&mut self, sink: &mut impl MidiSink) {
        for a in &self.active {
            sink.note_off(a.channel, a.key);
        }
        self.active.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::*;

    #[derive(Default)]
    struct Log(Vec<String>);
    impl MidiSink for Log {
        fn note_on(&mut self, c: u8, k: u8, v: u8) {
            self.0.push(format!("on {c} {k} {v}"));
        }
        fn note_off(&mut self, c: u8, k: u8) {
            self.0.push(format!("off {c} {k}"));
        }
        fn control_change(&mut self, c: u8, cc: u8, v: u8) {
            self.0.push(format!("cc {c} {cc} {v}"));
        }
        fn program_change(&mut self, c: u8, p: u8) {
            self.0.push(format!("pc {c} {p}"));
        }
        fn beat(&mut self, b: Beat) {
            self.0.push(format!("beat{}{}", if b.accent { " accent" } else { "" }, if b.count_in { " count-in" } else { "" }));
        }
    }
    impl Log {
        fn notes(&self) -> Vec<&str> {
            self.0.iter().map(|s| s.as_str()).filter(|s| s.starts_with("on") || s.starts_with("off")).collect()
        }
    }

    /// Advance one frame (one tick) at a time; each beat reported as (tick it fell in, accent, count-in).
    fn beats(seq: &mut Sequencer, log: &mut Log, frames: usize) -> Vec<(u64, bool, bool)> {
        let mut out = Vec::new();
        for _ in 0..frames {
            let at = seq.tick() as u64;
            let n = log.0.len();
            seq.advance(1, SR, log);
            for e in &log.0[n..] {
                if e.starts_with("beat") {
                    out.push((at, e.contains("accent"), e.contains("count-in")));
                }
            }
        }
        out
    }

    const MIX: TrackMix = TrackMix { volume: 1.0, pan: 0.0, mute: false, solo: false, reverb: 0.0, chorus: 0.0 };

    fn track(channel: u8, notes: Vec<NoteIn>) -> TrackIn {
        TrackIn { channel, program: 0, mix: MIX, notes }
    }

    fn model(tracks: Vec<TrackIn>, loop_region: Option<LoopRegion>, end_tick: u64) -> PlaybackModel {
        PlaybackModel { ppq: 960, tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }], meter_map: vec![], loop_region, end_tick, master_volume: 1.0, tracks }
    }

    fn load(seq: &mut Sequencer, m: &PlaybackModel, log: &mut Log) -> Arc<CompiledSong> {
        let (song, mix) = CompiledSong::compile(m);
        let song = Arc::new(song);
        seq.set_song(song.clone(), Arc::new(mix), log);
        song
    }

    fn note(tick: u64, duration: u64, pitch: u8) -> NoteIn {
        NoteIn { tick, duration, pitch, velocity: 100 }
    }

    // 120 bpm, ppq 960 => 1920 ticks/second. At 1920 Hz "sample rate", 1 tick per frame.
    const SR: f64 = 1920.0;

    #[test]
    fn fires_events_in_order_at_the_right_time() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![track(0, vec![note(0, 480, 60), note(480, 480, 62)])], None, 0), &mut log);
        seq.play();
        seq.advance(1, SR, &mut log);
        assert_eq!(log.notes(), vec!["on 0 60 100"]);
        seq.advance(479, SR, &mut log);
        assert_eq!(log.notes().len(), 1, "nothing due before tick 480");
        seq.advance(1, SR, &mut log);
        assert_eq!(log.notes(), vec!["on 0 60 100", "off 0 60", "on 0 62 100"]);
    }

    /// Values from the page that would overflow are clamped, not wrapped (or a panic).
    #[test]
    fn compile_survives_extreme_input() {
        let (song, _) = CompiledSong::compile(&model(vec![track(0, vec![note(u64::MAX - 10, u64::MAX, 60)])], None, 0));
        assert_eq!(song.events.iter().map(|e| e.tick).max(), Some(u64::MAX), "note-off saturates at the end of time");
        assert!(song.events.iter().all(|e| e.tick >= u64::MAX - 10), "no note-off wrapped round to the start");

        let many: Vec<TrackIn> = (0..MAX_TRACKS + 5).map(|_| track(0, vec![])).collect();
        let (song, mix) = CompiledSong::compile(&model(many, None, 0));
        assert_eq!(song.tracks.len(), MAX_TRACKS);
        assert_eq!(mix.audible.len(), MAX_TRACKS);
    }

    #[test]
    fn loop_region_wraps_and_releases_notes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let region = LoopRegion { start_tick: 0, end_tick: 960 };
        load(&mut seq, &model(vec![track(0, vec![note(0, 2000, 60)])], Some(region), 0), &mut log);
        seq.play();
        seq.advance(1000, SR, &mut log);
        assert_eq!(log.notes(), vec!["on 0 60 100", "off 0 60", "on 0 60 100"]);
        assert!((seq.tick() - 40.0).abs() < 1e-9);
    }

    #[test]
    fn stops_at_end_without_loop() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![track(0, vec![note(0, 100, 60)])], None, 500), &mut log);
        seq.play();
        seq.advance(600, SR, &mut log);
        assert!(!seq.is_playing());
        assert_eq!(seq.tick(), 0.0);
        assert_eq!(log.notes(), vec!["on 0 60 100", "off 0 60"]);
    }

    #[test]
    fn mute_and_solo_are_applied_live() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let m = model(vec![track(0, vec![note(0, 960, 60)]), track(1, vec![note(0, 960, 64), note(480, 10, 65)])], None, 0);
        let song = load(&mut seq, &m, &mut log);
        seq.play();
        seq.advance(10, SR, &mut log);
        assert_eq!(log.notes(), vec!["on 0 60 100", "on 1 64 100"]);

        // Solo track 0 mid-note: track 1's sounding note is cut, its later note skipped.
        log.0.clear();
        let mixer = MixerModel { master_volume: 0.5, tracks: vec![TrackMix { solo: true, ..MIX }, MIX] };
        seq.set_mix(Arc::new(song.resolve_mix(&mixer)), &mut log);
        assert_eq!(log.notes(), vec!["off 1 64"]);
        assert_eq!(seq.master(), 0.5);
        seq.advance(1000, SR, &mut log);
        assert_eq!(log.notes(), vec!["off 1 64", "off 0 60"]);
    }

    #[test]
    fn mixer_sends_only_changed_ccs() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let song = load(&mut seq, &model(vec![track(0, vec![]), track(1, vec![])], None, 0), &mut log);
        assert_eq!(log.0, vec!["pc 0 0", "pc 1 0", "cc 0 7 127", "cc 0 10 64", "cc 0 91 0", "cc 0 93 0", "cc 1 7 127", "cc 1 10 64", "cc 1 91 0", "cc 1 93 0"]);
        log.0.clear();
        let mixer = MixerModel { master_volume: 1.0, tracks: vec![MIX, TrackMix { volume: 0.5, ..MIX }] };
        seq.set_mix(Arc::new(song.resolve_mix(&mixer)), &mut log);
        assert_eq!(log.0, vec!["cc 1 7 64"]);
        log.0.clear();
        let mixer = MixerModel { master_volume: 1.0, tracks: vec![TrackMix { reverb: 0.5, chorus: 1.0, ..MIX }, TrackMix { volume: 0.5, ..MIX }] };
        seq.set_mix(Arc::new(song.resolve_mix(&mixer)), &mut log);
        assert_eq!(log.0, vec!["cc 0 91 64", "cc 0 93 127"]);
    }

    #[test]
    fn resync_resends_programs_and_ccs() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let mut m = model(vec![track(0, vec![])], None, 0);
        m.tracks[0].program = 33;
        load(&mut seq, &m, &mut log);
        log.0.clear();
        seq.resync(&mut log);
        assert_eq!(log.0, vec!["pc 0 33", "cc 0 7 127", "cc 0 10 64", "cc 0 91 0", "cc 0 93 0"]);
    }

    #[test]
    fn shared_drum_channel_balances_by_velocity() {
        let tracks = [(9, MIX), (9, TrackMix { volume: 0.5, pan: 1.0, ..MIX })];
        let mix = ResolvedMix::resolve(1.0, &tracks);
        assert_eq!(mix.channel_volume[9], Some(127));
        assert_eq!(mix.channel_pan[9], Some(95), "average of centre and right");
        assert_eq!(mix.scaled_velocity(0, 100), 100);
        assert_eq!(mix.scaled_velocity(1, 100), 50);
    }

    #[test]
    fn tempo_map_changes_speed() {
        let mut m = model(vec![], None, 0);
        m.tempo_map = vec![TempoPoint { tick: 0, bpm: 120.0 }, TempoPoint { tick: 960, bpm: 60.0 }];
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &m, &mut log);
        seq.play();
        for _ in 0..960 {
            seq.advance(1, SR, &mut log);
        }
        assert!((seq.tick() - 960.0).abs() < 1e-6);
        seq.advance(10, SR, &mut log);
        assert!((seq.tick() - 965.0).abs() < 1e-6, "half speed after tempo change");
    }

    #[test]
    fn beats_follow_the_time_signatures() {
        let mut m = model(vec![], None, 0);
        // Two bars of 3/4, then 6/8 (eighth-note beats, 480 ticks).
        m.meter_map = vec![MeterPoint { tick: 0, num: 3, den: 4 }, MeterPoint { tick: 5760, num: 6, den: 8 }];
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &m, &mut log);
        seq.play();
        let got = beats(&mut seq, &mut log, 8700);
        let ticks: Vec<u64> = got.iter().map(|b| b.0).collect();
        assert_eq!(ticks, vec![0, 960, 1920, 2880, 3840, 4800, 5760, 6240, 6720, 7200, 7680, 8160, 8640]);
        let accents: Vec<u64> = got.iter().filter(|b| b.1).map(|b| b.0).collect();
        assert_eq!(accents, vec![0, 2880, 5760, 8640]);
        assert!(got.iter().all(|b| !b.2));
    }

    #[test]
    fn beats_start_again_when_the_loop_wraps() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![], Some(LoopRegion { start_tick: 0, end_tick: 1920 }), 0), &mut log);
        seq.play();
        let got = beats(&mut seq, &mut log, 4000);
        let ticks: Vec<u64> = got.iter().map(|b| b.0).collect();
        assert_eq!(ticks, vec![0, 960, 0, 960, 0]);
        assert_eq!(got.iter().filter(|b| b.1).count(), 3, "beat 1 accented each time round");
    }

    #[test]
    fn seeking_mid_bar_counts_from_the_next_beat() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![], None, 0), &mut log);
        seq.seek(1000.0, &mut log);
        seq.play();
        let got = beats(&mut seq, &mut log, 3000);
        assert_eq!(got.iter().map(|b| b.0).collect::<Vec<_>>(), vec![1920, 2880, 3840]);
        assert_eq!(got.iter().map(|b| b.1).collect::<Vec<_>>(), vec![false, false, true]);
    }

    #[test]
    fn count_in_plays_a_bar_then_the_song() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![track(0, vec![note(0, 480, 60)])], None, 0), &mut log);
        seq.play_with_count_in(1);
        assert_eq!(seq.count_in_beats(), 4);
        let got = beats(&mut seq, &mut log, 3840);
        assert_eq!(got, vec![(0, true, true), (0, false, true), (0, false, true), (0, false, true)], "four count-in beats, song held at 0");
        assert!(log.notes().is_empty(), "no notes during the count-in");
        assert_eq!(seq.count_in_beats(), 0);
        let got = beats(&mut seq, &mut log, 1);
        assert_eq!(got, vec![(0, true, false)], "then the song's first beat");
        assert_eq!(log.notes(), vec!["on 0 60 100"]);
    }

    #[test]
    fn count_in_counts_down_and_stop_cancels_it() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let mut m = model(vec![], None, 0);
        m.meter_map = vec![MeterPoint { tick: 0, num: 3, den: 4 }];
        load(&mut seq, &m, &mut log);
        seq.play_with_count_in(2);
        let mut counts = vec![seq.count_in_beats()];
        for _ in 0..6 {
            seq.advance(960, SR, &mut log);
            counts.push(seq.count_in_beats());
        }
        assert_eq!(counts, vec![6, 5, 4, 3, 2, 1, 0], "two bars of 3/4");
        seq.play_with_count_in(1);
        seq.advance(100, SR, &mut log);
        seq.stop(&mut log);
        assert_eq!(seq.count_in_beats(), 0);
        seq.play();
        assert_eq!(seq.count_in_beats(), 0, "plain play has no count-in");
    }

    #[test]
    fn bad_time_signatures_are_ignored() {
        let mut m = model(vec![], None, 0);
        m.meter_map = vec![
            MeterPoint { tick: 1920, num: 3, den: 4 },
            MeterPoint { tick: 3840, num: 0, den: 4 },
            MeterPoint { tick: 3840, num: 5, den: 3 },
            MeterPoint { tick: 3840, num: 999, den: 8 },
        ];
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.meter_map, vec![MeterPoint { tick: 0, num: 3, den: 4 }, MeterPoint { tick: 1920, num: 3, den: 4 }], "first moved to the start, bad ones dropped");
        let (song, _) = CompiledSong::compile(&model(vec![], None, 0));
        assert_eq!(song.meter_at(10_000.0), (4, 4), "4/4 when none are given");
    }
}
