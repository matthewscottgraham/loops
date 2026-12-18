//! Real-time-safe sequencer: advances a tick position by audio frames and
//! fires MIDI events into a [`MidiSink`], along with the beats it passes
//! (for the metronome) and an optional count-in before the song starts.
//! No allocation in `advance`.

use std::sync::Arc;

use crate::model::{CompiledSong, EventKind, JumpWhen, MasterParam, ResolvedMix, MASTER_STEPS, MAX_PARAMETERS, NUM_CHANNELS};

/// The mixer's controllers, in the order of `ResolvedMix::channel_ccs`.
const MIXER_CCS: [u8; 4] = [7, 10, 91, 93];
/// Expression (the volume lane) and modulation (vibrato): reset to these on
/// channels without a lane for them, so one song's automation can't linger.
const EXPRESSION: (u8, u8) = (11, 127);
const MODULATION: (u8, u8) = (1, 0);

pub trait MidiSink {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8);
    fn note_off(&mut self, channel: u8, key: u8);
    fn control_change(&mut self, channel: u8, controller: u8, value: u8);
    fn program_change(&mut self, channel: u8, program: u8);
    /// A beat passed (the metronome's cue). Most sinks ignore it.
    fn beat(&mut self, _beat: Beat) {}
    /// A beat of the song passed, at this bar and beat (from 1), metronome or not.
    fn song_beat(&mut self, _bar: u32, _beat: u32) {}
    /// Playback entered a section, by index: from the one before, round its
    /// loop, or by going there.
    fn section(&mut self, _index: usize) {}
    /// An effect of `owner` (0 the master, else a bus) moved to `value`
    /// (0–1): gliding there from a lane event, or with `jump` after a seek,
    /// loop wrap or new song. Sinks without effects ignore it.
    fn master(&mut self, _owner: u8, _param: MasterParam, _value: f32, _jump: bool) {}
    /// The bus each channel plays on from now (0: none), sent before any
    /// event of a new song. Sinks with one synth ignore it.
    fn route(&mut self, _route: &[u8; NUM_CHANNELS]) {}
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
    /// The parameters' values now (0–1), by index.
    params: [f32; MAX_PARAMETERS],
    /// Per channel: the loudest member track's fader × parameter gain, which
    /// sets the channel's volume; quieter members are scaled by velocity.
    peak: [f32; NUM_CHANNELS],
    /// Master volume × the parameters driving it.
    master_gain: f32,
    /// Per channel: the reverb and chorus sends with parameters applied, and
    /// the parameters' gain on them (for a lane driving the send).
    sends: [[f32; 2]; NUM_CHANNELS],
    send_gain: [[f32; 2]; NUM_CHANNELS],
    /// The next beat to report, and whether it starts a bar.
    next_beat: (f64, bool),
    /// The next section to report.
    next_section: usize,
    count_in: CountIn,
    /// A requested jump: at this tick, go to that one. It takes the place of
    /// a section's own end there.
    pending: Option<(f64, f64)>,
    /// How much faster than set the parameters make the song.
    tempo_scale: f64,
    /// A tempo to follow in place of the song's own.
    tempo: Option<f64>,
}

/// Time needed ahead of a point in the song: in its quarter notes, or in seconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Lead {
    Beats(f64),
    Seconds(f64),
}

impl Default for Sequencer {
    fn default() -> Self {
        Self::new()
    }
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
            params: [0.0; MAX_PARAMETERS],
            peak: [0.0; NUM_CHANNELS],
            master_gain: 1.0,
            sends: [[0.0; 2]; NUM_CHANNELS],
            send_gain: [[1.0; 2]; NUM_CHANNELS],
            next_beat: (0.0, true),
            next_section: 0,
            count_in: CountIn::default(),
            pending: None,
            tempo_scale: 1.0,
            tempo: None,
        }
    }

    /// Master volume, with the parameters driving it.
    pub fn master(&self) -> f32 {
        self.mix.master * self.master_gain
    }

    /// A bus's volume (from 1), with the parameters driving it.
    pub fn bus_volume(&self, bus: u8) -> f32 {
        let set = self.mix.buses.get((bus as usize).wrapping_sub(1)).copied().unwrap_or(1.0);
        set * self.song.bus_gain(bus, &self.params)
    }

    /// New parameter values (from the player, which glides them): rescale
    /// the track and master volumes they drive.
    pub fn set_parameters(&mut self, values: &[f32; MAX_PARAMETERS], sink: &mut impl MidiSink) {
        self.params = *values;
        self.send_mix(sink);
    }

    /// The song playing.
    pub fn song(&self) -> &Arc<CompiledSong> {
        &self.song
    }

    /// A track's fader × its parameter gain.
    fn track_level(&self, track: u16) -> f32 {
        let fader = self.mix.track_volume.get(track as usize).copied().unwrap_or(0.0);
        if self.song.mappings.is_empty() { fader } else { fader * self.song.track_gain(track, &self.params).clamp(0.0, 1.0) }
    }

    /// Work out each channel's level and sends, and send the mixer's CCs that
    /// changed (and a send lane's value, rescaled).
    fn send_mix(&mut self, sink: &mut impl MidiSink) {
        let mapped = !self.song.mappings.is_empty();
        self.master_gain = if mapped { self.song.master_gain(&self.params).clamp(0.0, 1.0) } else { 1.0 };
        self.tempo_scale = if mapped { self.song.tempo_scale(&self.params) } else { 1.0 };
        self.peak = [0.0; NUM_CHANNELS];
        self.sends = [[0.0; 2]; NUM_CHANNELS];
        self.send_gain = [[if mapped { 0.0 } else { 1.0 }; 2]; NUM_CHANNELS];
        for (i, &(ch, _)) in self.song.tracks.iter().enumerate() {
            let ch = ch as usize % NUM_CHANNELS;
            let level = self.track_level(i as u16);
            self.peak[ch] = self.peak[ch].max(level);
            // Tracks sharing a channel share its sends: the largest wins.
            let (gr, gc) = if mapped { self.song.send_gains(i as u16, &self.params) } else { (1.0, 1.0) };
            let (gr, gc) = (gr.clamp(0.0, 1.0), gc.clamp(0.0, 1.0));
            let reverb = self.mix.track_reverb.get(i).copied().unwrap_or(0.0) * gr;
            let chorus = self.mix.track_chorus.get(i).copied().unwrap_or(0.0) * gc;
            self.sends[ch] = [self.sends[ch][0].max(reverb), self.sends[ch][1].max(chorus)];
            if mapped {
                self.send_gain[ch] = [self.send_gain[ch][0].max(gr), self.send_gain[ch][1].max(gc)];
            }
        }
        let to7 = |v: f32| (v.clamp(0.0, 1.0) * 127.0).round() as u8;
        for ch in 0..NUM_CHANNELS {
            for (slot, (cc, value)) in self.mix.channel_ccs(ch).into_iter().enumerate() {
                let value = if self.song.is_automated(ch, cc) {
                    // A lane drives this one: only a send lane, rescaled, is resent here.
                    if !matches!(cc, 91 | 93) || value.is_none() {
                        continue;
                    }
                    let lane = self.song.lanes.iter().find(|l| l.channel as usize == ch && l.controller == cc);
                    lane.map(|l| self.lane_value(ch as u8, cc, l.value_at(self.tick)))
                } else {
                    match cc {
                        7 => value.map(|_| to7(self.peak[ch])),
                        91 => value.map(|_| to7(self.sends[ch][0])),
                        93 => value.map(|_| to7(self.sends[ch][1])),
                        _ => value,
                    }
                };
                if let Some(v) = value
                    && self.sent[ch][slot] != Some(v)
                {
                    sink.control_change(ch as u8, cc, v);
                    self.sent[ch][slot] = Some(v);
                }
            }
        }
    }

    /// A lane's value as sent: a send lane is scaled by the parameters driving the send.
    fn lane_value(&self, channel: u8, controller: u8, value: u8) -> u8 {
        let gain = match controller {
            91 => self.send_gain[channel as usize % NUM_CHANNELS][0],
            93 => self.send_gain[channel as usize % NUM_CHANNELS][1],
            _ => return value,
        };
        (value as f32 * gain).round().clamp(0.0, 127.0) as u8
    }

    /// Send a lane's value; the mixer resends its own if the lane goes away.
    fn send_lane(&mut self, channel: u8, controller: u8, value: u8, sink: &mut impl MidiSink) {
        let v = self.lane_value(channel, controller, value);
        sink.control_change(channel, controller, v);
        forget_mixer_cc(&mut self.sent, channel, controller);
        // A send lane's value is remembered, so a parameter change resends it only when it differs.
        if matches!(controller, 91 | 93)
            && let Some(slot) = MIXER_CCS.iter().position(|&c| c == controller)
        {
            self.sent[channel as usize % NUM_CHANNELS][slot] = Some(v);
        }
    }

    /// A note's velocity, scaled for a quieter track sharing its channel.
    fn velocity(&self, track: u16, channel: u8, velocity: u8) -> u8 {
        let peak = self.peak[channel as usize % NUM_CHANNELS];
        let scale = if peak > 0.0 { self.track_level(track) / peak } else { 0.0 };
        ((velocity as f32 * scale).round() as u8).clamp(1, 127)
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn tick(&self) -> f64 {
        self.tick
    }

    /// The requested jump still to come, as (at, to).
    pub fn pending_jump(&self) -> Option<(f64, f64)> {
        self.pending
    }

    /// Drop a requested jump still to come.
    pub fn cancel_jump(&mut self) {
        self.pending = None;
    }

    /// The tick at which `when` comes, or None for straight away (as it
    /// always is stopped or counting in). Never past the point where playback
    /// next goes somewhere else (a loop's or section's end, the song's end),
    /// or it might never come.
    pub fn moment(&self, when: JumpWhen) -> Option<f64> {
        if !self.playing || self.count_in.left > 0.0 {
            return None;
        }
        if when == JumpWhen::Now {
            return None;
        }
        let at = self.point_after(self.tick + 0.5, self.tick, when);
        Some(self.turn_after(self.tick).filter(|t| t.0 > self.tick).map_or(at, |t| at.min(t.0)))
    }

    /// The first beat or bar from `from`, or the end of the section at `tick`.
    fn point_after(&self, from: f64, tick: f64, when: JumpWhen) -> f64 {
        match when {
            JumpWhen::Now => from,
            JumpWhen::Beat => self.song.beat_at_or_after(from).0,
            JumpWhen::Bar => self.song.bar_at_or_after(from),
            JumpWhen::SectionEnd => match self.song.section_at(tick) {
                Some(s) => s.end as f64,
                None if self.song.end_tick as f64 > tick => self.song.end_tick as f64,
                None => self.song.bar_at_or_after(from),
            },
        }
    }

    /// Where playback from `tick` next goes somewhere else by itself, and
    /// where to (None: it stops). Loops win over sections, as in `advance`.
    fn turn_after(&self, tick: f64) -> Option<(f64, Option<f64>)> {
        if let Some(r) = self.song.loop_region.filter(|r| tick < r.end_tick as f64) {
            return Some((r.end_tick as f64, Some(r.start_tick as f64)));
        }
        let section = self.song.section_jump_after(tick).map(|(at, to)| (at, Some(to)));
        section.or(Some((self.song.end_tick as f64, None)).filter(|t| t.0 > tick))
    }

    /// How many ticks something can wait and still have `lead` to go before a
    /// `when` point: 0 means start now. If there's too little time before the
    /// next point, it's the one after. Follows playback round loops, through
    /// section ends and a waiting jump. 0 for straight away, stopped, counting
    /// in, or if the song ends first.
    pub fn slack(&self, when: JumpWhen, lead: Lead) -> f64 {
        if !self.playing || self.count_in.left > 0.0 || when == JumpWhen::Now {
            return 0.0;
        }
        let mut pos = self.tick;
        let mut left = match lead {
            Lead::Beats(beats) => beats * self.song.ppq,
            Lead::Seconds(seconds) => seconds,
        };
        let mut pending = self.pending;
        // Bounded: each step passes a tempo change or a turn.
        for _ in 0..256 {
            let mut turn = self.turn_after(pos);
            if let Some((at, to)) = pending.filter(|p| turn.is_none_or(|t| p.0 <= t.0)) {
                turn = Some((at, Some(to)));
            }
            let turn_at = turn.map_or(f64::INFINITY, |t| t.0);
            let (cost, end) = match lead {
                Lead::Beats(_) => (1.0, turn_at),
                Lead::Seconds(_) => (60.0 / (self.song.bpm_at(pos) * self.tempo_scale * self.song.ppq), self.song.tempo_change_after(pos).map_or(turn_at, |t| t.min(turn_at))),
            };
            if pos + left / cost <= end {
                let from = pos + left / cost;
                let at = self.point_after(from, from, when);
                return (if turn_at >= from { at.min(turn_at) } else { at }) - from;
            }
            left -= (end - pos) * cost;
            pos = if end < turn_at {
                end
            } else {
                pending = None;
                match turn {
                    Some((_, Some(to))) => to,
                    _ => return 0.0,
                }
            };
        }
        0.0
    }

    /// The tempo here: the song's with its parameters, unless it's following another's.
    pub fn bpm(&self) -> f64 {
        self.tempo.unwrap_or_else(|| self.song.bpm_at(self.tick) * self.tempo_scale)
    }

    /// Go at this tempo instead of the song's own (None: its own).
    pub fn set_tempo(&mut self, bpm: Option<f64>) {
        self.tempo = bpm;
    }

    /// How fast the song is going here.
    pub fn ticks_per_second(&self) -> f64 {
        self.bpm() / 60.0 * self.song.ppq
    }

    /// Go to `to` at the moment `when` says. Stopped, it's a seek. A later
    /// request replaces one still waiting.
    pub fn jump(&mut self, to: f64, when: JumpWhen, sink: &mut impl MidiSink) {
        let to = to.max(0.0);
        let Some(at) = self.moment(when) else { return self.seek(to, sink) };
        self.pending = Some((at, to));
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
        if song.route != self.song.route {
            sink.route(&song.route);
            // Other synths play these channels now: send them everything.
            self.sent = [[None; 4]; NUM_CHANNELS];
        }
        for (ch, prog) in song.channel_programs().iter().enumerate() {
            if let Some(p) = prog {
                sink.program_change(ch as u8, *p);
            }
        }
        let old_song = std::mem::replace(&mut self.song, song);
        self.cursor = self.song.event_index_at(self.tick);
        self.reset_unautomated(sink);
        self.chase(sink);
        self.next_beat = self.song.beat_at_or_after(self.tick);
        self.next_section = self.song.section_from(self.tick);
        let old_mix = self.set_mix(mix, sink);
        (old_song, old_mix)
    }

    /// Apply a mixer change live: sends only changed CCs and silences notes
    /// on tracks that became inaudible. Returns the old mix.
    pub fn set_mix(&mut self, mix: Arc<ResolvedMix>, sink: &mut impl MidiSink) -> Arc<ResolvedMix> {
        let old = std::mem::replace(&mut self.mix, mix);
        self.send_mix(sink);
        let mix = self.mix.clone();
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
        old
    }

    /// Re-send programs and mixer CCs, e.g. after another sequencer used the synth.
    pub fn resync(&mut self, sink: &mut impl MidiSink) {
        sink.route(&self.song.route);
        for (ch, prog) in self.song.channel_programs().iter().enumerate() {
            if let Some(p) = prog {
                sink.program_change(ch as u8, *p);
            }
        }
        self.sent = [[None; 4]; NUM_CHANNELS];
        let mix = self.mix.clone();
        self.set_mix(mix, sink);
        self.reset_unautomated(sink);
        self.chase(sink);
    }

    /// Set every automation lane to its value at the current tick (after a
    /// jump, events in between never fired).
    fn chase(&mut self, sink: &mut impl MidiSink) {
        let song = self.song.clone();
        for lane in &song.lanes {
            self.send_lane(lane.channel, lane.controller, lane.value_at(self.tick), sink);
        }
        for lane in &self.song.master_lanes {
            sink.master(lane.owner, lane.param, lane.value_at(self.tick), true);
        }
    }

    /// Expression and modulation back to rest on used channels without a lane
    /// for them, and the master's and buses' effects without a lane back to rest.
    fn reset_unautomated(&mut self, sink: &mut impl MidiSink) {
        for owner in 0..=self.song.bus_count() as u8 {
            for param in MasterParam::ALL {
                if !self.song.has_effect_lane(owner, param) {
                    sink.master(owner, param, param.rest(), true);
                }
            }
        }
        for (ch, prog) in self.song.channel_programs().iter().enumerate() {
            if prog.is_none() {
                continue;
            }
            for (cc, rest) in [EXPRESSION, MODULATION] {
                if !self.song.is_automated(ch, cc) {
                    sink.control_change(ch as u8, cc, rest);
                }
            }
        }
    }

    pub fn play(&mut self) {
        self.play_with_count_in(0);
    }

    /// Play after `bars` bars of count-in beats, at the tempo and time
    /// signature where playback starts (none for 0).
    pub fn play_with_count_in(&mut self, bars: u32) {
        self.playing = true;
        self.next_beat = self.song.beat_at_or_after(self.tick);
        self.next_section = self.song.section_from(self.tick);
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
        self.pending = None;
        self.release_all(sink);
    }

    pub fn seek(&mut self, tick: f64, sink: &mut impl MidiSink) {
        self.pending = None;
        self.release_all(sink);
        self.go(tick.max(0.0), sink);
    }

    /// Carry on from `tick`.
    fn go(&mut self, tick: f64, sink: &mut impl MidiSink) {
        self.tick = tick;
        self.cursor = self.song.event_index_at(tick);
        self.next_beat = self.song.beat_at_or_after(tick);
        self.next_section = self.song.section_from(tick);
        self.chase(sink);
    }

    /// Advance by `frames` at `sample_rate`, firing every event that falls
    /// inside the elapsed tick range. Callers should keep `frames` small
    /// (e.g. 64) so tempo changes and event timing stay tight.
    pub fn advance(&mut self, frames: usize, sample_rate: f64, sink: &mut impl MidiSink) {
        if !self.playing || frames == 0 {
            return;
        }
        let ticks_per_frame = self.ticks_per_second() / sample_rate;
        let mut remaining = frames as f64 * ticks_per_frame;
        if self.count_in.left > 0.0 {
            remaining = self.advance_count_in(remaining, sink);
            if remaining <= 0.0 {
                return;
            }
        }

        // Bounded loop: each iteration either finishes or consumes a wrap or jump.
        for _ in 0..64 {
            let target = self.tick + remaining;

            let loop_end = self.song.loop_region.filter(|r| self.tick < r.end_tick as f64);

            // The next jump: a requested one (even at the loop's very end), or
            // (with no loop region) a section's end.
            let section = if loop_end.is_none() { self.song.section_jump_after(self.tick) } else { None };
            let jump = match (self.pending, section) {
                (Some(p), Some(s)) => Some(if p.0 <= s.0 { p } else { s }),
                (p, s) => p.or(s),
            };
            if let Some((at, to)) = jump.filter(|&(at, _)| at <= target && loop_end.is_none_or(|r| at <= r.end_tick as f64)) {
                if self.pending.is_some_and(|p| p.0 <= at) {
                    self.pending = None;
                }
                self.beats_until(at, sink);
                self.fire_until(at, sink);
                self.release_all(sink);
                remaining = target - at;
                self.go(to, sink);
                continue;
            }

            if let Some(region) = loop_end {
                let end = region.end_tick as f64;
                if target >= end {
                    self.beats_until(end, sink);
                    self.fire_until(end, sink);
                    self.release_all(sink);
                    remaining = target - end;
                    self.go(region.start_tick as f64, sink);
                    continue;
                }
            } else if self.song.end_tick > 0 && target >= self.song.end_tick as f64 {
                self.beats_until(self.song.end_tick as f64, sink);
                self.fire_until(self.song.end_tick as f64, sink);
                self.stop(sink);
                self.go(0.0, sink);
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

    /// Report the song's sections and beats before `end`.
    fn beats_until(&mut self, end: f64, sink: &mut impl MidiSink) {
        while self.song.sections.get(self.next_section).is_some_and(|s| (s.start as f64) < end) {
            sink.section(self.next_section);
            self.next_section += 1;
        }
        // Bounded: beats are at least a tick apart, and a block spans few.
        for _ in 0..256 {
            let (tick, accent) = self.next_beat;
            if tick >= end {
                return;
            }
            let (bar, beat) = self.song.bar_and_beat(tick);
            sink.song_beat(bar, beat);
            if self.song.clicks {
                sink.beat(Beat { accent, count_in: false });
            }
            self.next_beat = self.song.beat_at_or_after(tick + 0.5);
        }
    }

    fn fire_until(&mut self, end: f64, sink: &mut impl MidiSink) {
        while let Some(&ev) = self.song.events.get(self.cursor) {
            if ev.tick as f64 >= end {
                break;
            }
            let a = Active { track: ev.track, channel: ev.channel, key: ev.key };
            match ev.kind {
                EventKind::NoteOn { velocity } => {
                    if self.mix.is_audible(ev.track) {
                        sink.note_on(ev.channel, ev.key, self.velocity(ev.track, ev.channel, velocity));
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
                EventKind::Control { value } => self.send_lane(ev.channel, ev.key, value, sink),
                EventKind::Master { value } => sink.master(ev.channel, MasterParam::from_index(ev.key), f32::from(value) / MASTER_STEPS, false),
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

/// A lane changed one of the mixer's controllers: forget what the mixer
/// last sent there, so it sends its value again if the lane goes away.
fn forget_mixer_cc(sent: &mut [[Option<u8>; 4]; NUM_CHANNELS], channel: u8, controller: u8) {
    if let Some(slot) = MIXER_CCS.iter().position(|&c| c == controller) {
        sent[channel as usize % NUM_CHANNELS][slot] = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::*;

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
        fn master(&mut self, owner: u8, p: MasterParam, v: f32, jump: bool) {
            let whose = if owner == 0 { String::new() } else { format!("bus {owner} ") };
            self.0.push(format!("{whose}master {p:?} {v:.3}{}", if jump { " jump" } else { "" }));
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
        TrackIn { channel, program: 0, mix: MIX, notes, controls: vec![], bus: 0 }
    }

    fn model(tracks: Vec<TrackIn>, loop_region: Option<LoopRegion>, end_tick: u64) -> PlaybackModel {
        PlaybackModel { ppq: 960, tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }], meter_map: vec![], loop_region, end_tick, master_volume: 1.0, tracks, no_clicks: false, master_controls: vec![], echo: None, buses: vec![], sections: vec![], parameter_values: vec![], mappings: vec![] }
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
        let mixer = MixerModel { master_volume: 0.5, tracks: vec![TrackMix { solo: true, ..MIX }, MIX], buses: vec![] };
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
        // Programs, master filters, expression and modulation back to rest, then the mixer.
        assert_eq!(
            log.0,
            vec![
                "pc 0 0", "pc 1 0", "master Lowpass 1.000 jump", "master Highpass 0.000 jump", "master Echo 0.000 jump", "cc 0 11 127", "cc 0 1 0", "cc 1 11 127", "cc 1 1 0",
                "cc 0 7 127", "cc 0 10 64", "cc 0 91 0", "cc 0 93 0", "cc 1 7 127", "cc 1 10 64", "cc 1 91 0", "cc 1 93 0"
            ]
        );
        log.0.clear();
        let mixer = MixerModel { master_volume: 1.0, tracks: vec![MIX, TrackMix { volume: 0.5, ..MIX }], buses: vec![] };
        seq.set_mix(Arc::new(song.resolve_mix(&mixer)), &mut log);
        assert_eq!(log.0, vec!["cc 1 7 64"]);
        log.0.clear();
        let mixer = MixerModel { master_volume: 1.0, tracks: vec![TrackMix { reverb: 0.5, chorus: 1.0, ..MIX }, TrackMix { volume: 0.5, ..MIX }], buses: vec![] };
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
        assert_eq!(log.0, vec!["pc 0 33", "cc 0 7 127", "cc 0 10 64", "cc 0 91 0", "cc 0 93 0", "master Lowpass 1.000 jump", "master Highpass 0.000 jump", "master Echo 0.000 jump", "cc 0 11 127", "cc 0 1 0"]);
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
    fn a_song_without_clicks_sends_no_beats() {
        let mut m = model(vec![], Some(LoopRegion { start_tick: 0, end_tick: 1920 }), 0);
        m.no_clicks = true;
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &m, &mut log);
        seq.play();
        assert!(beats(&mut seq, &mut log, 4000).is_empty());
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

    // ── Automation ────────────────────────────────────────────────────────

    fn ctrl(tick: u64, controller: u8, value: u8) -> ControlIn {
        ControlIn { tick, controller, value }
    }

    fn ccs(log: &Log) -> Vec<&str> {
        log.0.iter().map(|s| s.as_str()).filter(|s| s.starts_with("cc") || s.starts_with("on")).collect()
    }

    /// A pan lane: hard left at 0, hard right from tick 100; a note at 100.
    fn panned(loop_region: Option<LoopRegion>) -> PlaybackModel {
        let mut t = track(0, vec![NoteIn { tick: 100, duration: 10, pitch: 60, velocity: 100 }]);
        t.controls = vec![ctrl(0, 10, 0), ctrl(100, 10, 127)];
        model(vec![t], loop_region, 1000)
    }

    #[test]
    fn controls_fire_in_order_with_notes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &panned(None), &mut log);
        log.0.clear();
        seq.play();
        seq.advance(120, SR, &mut log);
        // The value at 0 (sent again, harmlessly), then at 100 the pan moves before the note starts.
        assert_eq!(ccs(&log), vec!["cc 0 10 0", "cc 0 10 127", "on 0 60 100"]);
    }

    #[test]
    fn jumps_catch_the_lanes_up() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &panned(None), &mut log);
        assert!(log.0.contains(&"cc 0 10 0".to_string()), "set on load: {:?}", log.0);
        log.0.clear();
        seq.seek(150.0, &mut log);
        assert_eq!(ccs(&log), vec!["cc 0 10 127"]);
        log.0.clear();
        seq.seek(50.0, &mut log);
        assert_eq!(ccs(&log), vec!["cc 0 10 0"]);
    }

    #[test]
    fn loop_wraps_catch_the_lanes_up() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &panned(Some(LoopRegion { start_tick: 50, end_tick: 200 })), &mut log);
        seq.seek(150.0, &mut log);
        log.0.clear();
        seq.play();
        seq.advance(60, SR, &mut log);
        assert_eq!(ccs(&log), vec!["cc 0 10 0"], "back to the value at the loop start");
    }

    #[test]
    fn the_mixer_leaves_automated_controllers_to_their_lanes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let song = load(&mut seq, &panned(None), &mut log);
        assert!(!log.0.contains(&"cc 0 10 64".to_string()), "no mixer pan: {:?}", log.0);
        log.0.clear();
        let mixer = MixerModel { master_volume: 1.0, tracks: vec![TrackMix { pan: 1.0, volume: 0.5, ..MIX }], buses: vec![] };
        seq.set_mix(Arc::new(song.resolve_mix(&mixer)), &mut log);
        assert_eq!(log.0, vec!["cc 0 7 64"], "volume yes, pan no");

        // The lane goes: the slider's pan comes back.
        log.0.clear();
        let mut plain = panned(None);
        plain.tracks[0].controls.clear();
        plain.tracks[0].mix.pan = 1.0;
        load(&mut seq, &plain, &mut log);
        assert!(log.0.contains(&"cc 0 10 127".to_string()), "mixer pan re-sent: {:?}", log.0);
    }

    #[test]
    fn expression_rests_unless_a_lane_drives_it_and_drums_take_no_lanes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let mut keys = track(0, vec![]);
        keys.controls = vec![ctrl(0, 11, 40)];
        let mut drums = track(9, vec![]);
        drums.controls = vec![ctrl(0, 10, 0)];
        load(&mut seq, &model(vec![keys, drums], None, 1000), &mut log);
        assert!(log.0.contains(&"cc 0 11 40".to_string()));
        assert!(!log.0.contains(&"cc 0 11 127".to_string()));
        assert!(log.0.contains(&"cc 9 11 127".to_string()));
        assert!(!log.0.contains(&"cc 9 10 0".to_string()), "drum channel lanes ignored");
    }

    #[test]
    fn unknown_controllers_are_ignored() {
        let mut m = panned(None);
        m.tracks[0].controls.push(ctrl(0, 7, 0));
        m.tracks[0].controls.push(ctrl(0, 120, 0));
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.lanes.len(), 1);
        assert_eq!(song.lanes[0].controller, 10);
    }

    fn masters(log: &Log) -> Vec<&str> {
        log.0.iter().map(|s| s.as_str()).filter(|s| s.starts_with("master")).collect()
    }

    fn master_point(tick: u64, param: MasterParam, value: f32) -> MasterControlIn {
        MasterControlIn { tick, param, value }
    }

    #[test]
    fn master_lanes_compile_checked_and_from_tick_zero() {
        let mut m = model(vec![track(0, vec![note(0, 480, 60)])], None, 3840);
        m.master_controls = vec![
            master_point(960, MasterParam::Lowpass, 0.5),
            master_point(1920, MasterParam::Lowpass, f32::NAN),
            master_point(1920, MasterParam::Lowpass, 3.0),
            master_point(480, MasterParam::Unknown, 0.2),
        ];
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.master_lanes.len(), 1, "no high-pass lane, nothing for the unknown filter");
        let lane = &song.master_lanes[0];
        assert_eq!(lane.param, MasterParam::Lowpass);
        assert_eq!(lane.points, vec![(0, 32768), (960, 32768), (1920, 65535)], "seeded at 0, NaN dropped, 3 clamped to 1");
        assert!((lane.value_at(1000.0) - 0.5).abs() < 1e-4);
        assert!(song.has_master_lane(MasterParam::Lowpass) && !song.has_master_lane(MasterParam::Highpass));
    }

    #[test]
    fn master_lanes_play_rest_and_chase() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let mut m = model(vec![track(0, vec![note(0, 480, 60)])], None, 3840);
        m.master_controls = vec![master_point(0, MasterParam::Lowpass, 0.2), master_point(960, MasterParam::Lowpass, 0.8)];
        load(&mut seq, &m, &mut log);
        let loaded = masters(&log);
        assert!(loaded.contains(&"master Highpass 0.000 jump"), "the high-pass has no lane: back to rest");
        assert!(loaded.contains(&"master Lowpass 0.200 jump"), "the low-pass jumps to its lane");
        log.0.clear();
        seq.play();
        seq.advance(961, SR, &mut log);
        assert_eq!(masters(&log), vec!["master Lowpass 0.200", "master Lowpass 0.800"], "events at their ticks, gliding");
        log.0.clear();
        seq.seek(100.0, &mut log);
        assert_eq!(masters(&log), vec!["master Lowpass 0.200 jump"], "a seek jumps to the lane's value");
        // A song without master lanes puts both filters back at rest.
        log.0.clear();
        load(&mut seq, &model(vec![track(0, vec![])], None, 3840), &mut log);
        let rested = masters(&log);
        assert!(rested.contains(&"master Lowpass 1.000 jump") && rested.contains(&"master Highpass 0.000 jump"), "{rested:?}");
    }

    fn sectioned(tracks: Vec<TrackIn>, loop_region: Option<LoopRegion>, end_tick: u64, sections: Vec<SectionSpan>) -> PlaybackModel {
        PlaybackModel { sections, ..model(tracks, loop_region, end_tick) }
    }

    const fn span(start: u64, end: u64, next: Option<u64>) -> SectionSpan {
        SectionSpan { start, end, next }
    }

    #[test]
    fn a_looping_section_repeats_until_told_otherwise() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let m = sectioned(vec![track(0, vec![note(0, 100, 60), note(960, 100, 62)])], None, 1920, vec![span(0, 960, Some(0)), span(960, 1920, None)]);
        load(&mut seq, &m, &mut log);
        seq.play();
        seq.advance(2000, SR, &mut log);
        assert!(seq.is_playing(), "a loop never reaches the song's end");
        assert!((seq.tick() - 80.0).abs() < 1e-9, "twice round and 80 ticks in: {}", seq.tick());
        assert!(!log.notes().contains(&"on 0 62 100"), "the next section never plays");
    }

    #[test]
    fn a_section_can_go_to_another() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let m = sectioned(vec![track(0, vec![note(960, 100, 62), note(1920, 100, 64)])], None, 2880, vec![span(0, 960, Some(1920)), span(960, 1920, None), span(1920, 2880, None)]);
        load(&mut seq, &m, &mut log);
        seq.play();
        seq.advance(1000, SR, &mut log);
        assert!((seq.tick() - 1960.0).abs() < 1e-9);
        assert_eq!(log.notes(), vec!["on 0 64 100"], "the skipped section is silent");
    }

    #[test]
    fn the_loop_region_wins_over_section_ends() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let m = sectioned(vec![], Some(LoopRegion { start_tick: 0, end_tick: 1920 }), 1920, vec![span(0, 960, Some(0)), span(960, 1920, None)]);
        load(&mut seq, &m, &mut log);
        seq.play();
        seq.advance(1000, SR, &mut log);
        assert!((seq.tick() - 1000.0).abs() < 1e-9, "played on through the section's end");
    }

    #[test]
    fn jumps_wait_for_the_next_beat_or_bar() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![], None, 20_000), &mut log);
        seq.play();
        seq.advance(100, SR, &mut log);
        seq.jump(7680.0, JumpWhen::Beat, &mut log);
        assert_eq!(seq.pending_jump(), Some((960.0, 7680.0)));
        seq.jump(7680.0, JumpWhen::Bar, &mut log);
        assert_eq!(seq.pending_jump(), Some((3840.0, 7680.0)), "a new request replaces the old");
        seq.advance(3700, SR, &mut log);
        assert!((seq.tick() - 3800.0).abs() < 1e-9, "nothing yet");
        seq.advance(100, SR, &mut log);
        assert!((seq.tick() - 7740.0).abs() < 1e-9, "jumped at the bar line: {}", seq.tick());
        assert_eq!(seq.pending_jump(), None);
    }

    #[test]
    fn a_jump_at_the_section_end_overrides_its_loop() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        let m = sectioned(vec![], None, 2880, vec![span(0, 960, Some(0)), span(960, 1920, None), span(1920, 2880, None)]);
        load(&mut seq, &m, &mut log);
        seq.play();
        seq.advance(10, SR, &mut log);
        seq.jump(1920.0, JumpWhen::SectionEnd, &mut log);
        assert_eq!(seq.pending_jump(), Some((960.0, 1920.0)));
        seq.advance(1000, SR, &mut log);
        assert!((seq.tick() - 1970.0).abs() < 1e-9, "went to the third section, not round again: {}", seq.tick());
    }

    /// In the last bar of a loop the next bar is the loop's end: the jump happens there.
    #[test]
    fn a_jump_in_a_loops_last_bar_happens_at_its_end() {
        let region = LoopRegion { start_tick: 0, end_tick: 3840 };
        let mut s = Sequencer::new();
        let mut log = Log::default();
        let (song, mix) = CompiledSong::compile(&model(vec![], Some(region), 3840 * 4));
        s.set_song(Arc::new(song), Arc::new(mix), &mut log);
        s.play();
        s.advance(100, 48_000.0, &mut log);
        for when in [JumpWhen::Bar, JumpWhen::SectionEnd] {
            s.jump(7680.0, when, &mut log);
            assert_eq!(s.pending_jump(), Some((3840.0, 7680.0)));
        }
        for _ in 0..1600 {
            s.advance(64, 48_000.0, &mut log);
        }
        assert_eq!(s.pending_jump(), None);
        assert!(s.tick() > 7680.0, "{}", s.tick());
    }

    #[test]
    fn jumping_now_or_while_stopped_is_a_seek() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![], None, 20_000), &mut log);
        seq.jump(3840.0, JumpWhen::Bar, &mut log);
        assert_eq!(seq.tick(), 3840.0);
        seq.play();
        seq.advance(10, SR, &mut log);
        seq.jump(960.0, JumpWhen::Now, &mut log);
        assert_eq!(seq.tick(), 960.0);
        assert_eq!(seq.pending_jump(), None);
    }

    #[test]
    fn seeking_or_stopping_drops_a_waiting_jump() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        load(&mut seq, &model(vec![], None, 20_000), &mut log);
        seq.play();
        seq.jump(7680.0, JumpWhen::Bar, &mut log);
        seq.seek(100.0, &mut log);
        assert_eq!(seq.pending_jump(), None);
        seq.jump(7680.0, JumpWhen::Bar, &mut log);
        seq.stop(&mut log);
        assert_eq!(seq.pending_jump(), None);
    }

    #[test]
    fn sections_from_the_page_are_checked() {
        let m = sectioned(vec![], None, 4000, vec![span(960, 1920, Some(5)), span(0, 960, Some(960)), span(500, 1500, None), span(3000, 3000, None)]);
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.sections, vec![span(0, 960, Some(960)), span(960, 1920, None)], "sorted; overlapping, empty and stray targets dropped");
    }

    fn curve(points: &[(f32, f32)]) -> Vec<CurvePoint> {
        points.iter().map(|&(x, y)| CurvePoint { x, y }).collect()
    }

    fn params(values: &[f32]) -> [f32; MAX_PARAMETERS] {
        let mut out = [0.0; MAX_PARAMETERS];
        out[..values.len()].copy_from_slice(values);
        out
    }

    #[test]
    fn mappings_are_checked_and_curves_interpolate() {
        let mut m = model(vec![track(0, vec![])], None, 960);
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::TrackVolume { track: 0 }, curve: curve(&[(1.0, 1.0), (0.0, 0.0), (0.5, 9.0), (0.5, 0.2)]) },
            MappingIn { parameter: 0, target: ParamTarget::TrackVolume { track: 7 }, curve: curve(&[(0.0, 1.0)]) },
            MappingIn { parameter: MAX_PARAMETERS, target: ParamTarget::MasterVolume, curve: curve(&[(0.0, 1.0)]) },
            MappingIn { parameter: 1, target: ParamTarget::MasterVolume, curve: vec![] },
            MappingIn { parameter: 1, target: ParamTarget::MasterVolume, curve: curve(&[(f32::NAN, 0.5)]) },
        ];
        let (song, _) = CompiledSong::compile(&m);
        // A missing track, an unknown parameter and an empty curve are dropped;
        // points are clamped, sorted, and the later one at the same x wins.
        assert_eq!(song.mappings.len(), 2);
        assert_eq!(song.mappings[0].curve, vec![(0.0, 0.0), (0.5, 0.2), (1.0, 1.0)]);
        assert!((song.track_gain(0, &params(&[0.25])) - 0.1).abs() < 1e-6);
        assert!((song.track_gain(0, &params(&[0.75])) - 0.6).abs() < 1e-6);
        assert_eq!(song.track_gain(1, &params(&[0.25])), 1.0, "no mapping: as mixed");
        assert_eq!(song.master_gain(&params(&[0.0, 0.9])), 0.5);
    }

    #[test]
    fn parameters_scale_track_and_master_volume() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        // Two tracks on one channel (like drums), then one on its own.
        let mut m = model(vec![track(9, vec![note(0, 100, 36)]), track(9, vec![note(0, 100, 38)]), track(1, vec![])], None, 960);
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::TrackVolume { track: 0 }, curve: curve(&[(0.0, 0.0), (1.0, 1.0)]) },
            MappingIn { parameter: 0, target: ParamTarget::TrackVolume { track: 2 }, curve: curve(&[(0.0, 1.0), (1.0, 0.0)]) },
            MappingIn { parameter: 1, target: ParamTarget::MasterVolume, curve: curve(&[(0.0, 0.5), (1.0, 1.0)]) },
        ];
        load(&mut seq, &m, &mut log);
        log.0.clear();
        seq.set_parameters(&params(&[0.5, 0.0]), &mut log);
        // Track 0 at half: track 1 sets the shared channel's level, track 0 is quieter by velocity.
        assert!(log.0.contains(&"cc 1 7 64".to_string()), "{:?}", log.0);
        assert!(!log.0.iter().any(|e| e.starts_with("cc 9 7")), "channel 9 stays at full: {:?}", log.0);
        assert_eq!(seq.master(), 0.5);
        seq.play();
        log.0.clear();
        seq.advance(10, 1920.0, &mut log);
        assert!(log.0.contains(&"on 9 36 50".to_string()), "{:?}", log.0);
        assert!(log.0.contains(&"on 9 38 100".to_string()), "{:?}", log.0);
        // Unchanged values send nothing.
        log.0.clear();
        seq.set_parameters(&params(&[0.5, 0.0]), &mut log);
        assert!(!log.0.iter().any(|e| e.starts_with("cc")), "{:?}", log.0);
    }

    /// The editor's JSON for parameters reads as it should.
    #[test]
    fn parameters_read_from_the_editor() {
        let json = r#"{"ppq":960,"tempoMap":[{"tick":0,"bpm":120}],"loopRegion":null,"endTick":960,"masterVolume":1,"tracks":[],
            "parameterValues":[0.5],
            "mappings":[{"parameter":0,"target":{"kind":"trackVolume","track":3},"curve":[{"x":0,"y":0},{"x":1,"y":1}]},
                        {"parameter":0,"target":{"kind":"masterVolume"},"curve":[{"x":0,"y":1}]},
                        {"parameter":0,"target":{"kind":"trackReverb","track":1},"curve":[{"x":0,"y":1}]},
                        {"parameter":0,"target":{"kind":"trackChorus","track":2},"curve":[{"x":0,"y":1}]},
                        {"parameter":0,"target":{"kind":"masterLowpass"},"curve":[{"x":0,"y":1}]},
                        {"parameter":0,"target":{"kind":"masterHighpass"},"curve":[{"x":0,"y":1}]}]}"#;
        let m: PlaybackModel = serde_json::from_str(json).unwrap();
        assert_eq!(m.parameter_values, vec![0.5]);
        assert_eq!(m.mappings[0].target, ParamTarget::TrackVolume { track: 3 });
        assert_eq!(m.mappings[1].target, ParamTarget::MasterVolume);
        assert_eq!(
            m.mappings[2..].iter().map(|x| x.target).collect::<Vec<_>>(),
            vec![ParamTarget::TrackReverb { track: 1 }, ParamTarget::TrackChorus { track: 2 }, ParamTarget::MasterLowpass, ParamTarget::MasterHighpass]
        );
    }

    #[test]
    fn parameters_scale_sends_from_the_mixer_and_lanes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        // Track 0: reverb from the mixer. Track 1: chorus from a lane (100, then 60 at tick 100).
        let mut t0 = track(0, vec![]);
        t0.mix.reverb = 1.0;
        let mut t1 = track(1, vec![]);
        t1.controls = vec![ctrl(0, 93, 100), ctrl(100, 93, 60)];
        let mut m = model(vec![t0, t1], None, 960);
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::TrackReverb { track: 0 }, curve: curve(&[(0.0, 0.0), (1.0, 1.0)]) },
            MappingIn { parameter: 0, target: ParamTarget::TrackChorus { track: 1 }, curve: curve(&[(0.0, 1.0), (1.0, 0.5)]) },
        ];
        load(&mut seq, &m, &mut log);
        log.0.clear();
        seq.set_parameters(&params(&[1.0]), &mut log);
        assert!(log.0.contains(&"cc 0 91 127".to_string()), "{:?}", log.0);
        assert!(log.0.contains(&"cc 1 93 50".to_string()), "the lane's 100, halved: {:?}", log.0);
        seq.play();
        log.0.clear();
        seq.advance(200, 1920.0, &mut log);
        assert!(log.0.contains(&"cc 1 93 30".to_string()), "the lane's next point, halved: {:?}", log.0);
        log.0.clear();
        seq.set_parameters(&params(&[0.0]), &mut log);
        assert!(log.0.contains(&"cc 0 91 0".to_string()), "{:?}", log.0);
        assert!(log.0.contains(&"cc 1 93 60".to_string()), "the lane as written: {:?}", log.0);
    }

    #[test]
    fn filter_parameters_take_the_most_closed_curve() {
        let mut m = model(vec![], None, 960);
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::MasterLowpass, curve: curve(&[(0.0, 1.0), (1.0, 0.2)]) },
            MappingIn { parameter: 1, target: ParamTarget::MasterLowpass, curve: curve(&[(0.0, 0.6)]) },
            MappingIn { parameter: 1, target: ParamTarget::MasterHighpass, curve: curve(&[(0.0, 0.1), (1.0, 0.5)]) },
        ];
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.filter_position(MasterParam::Lowpass, &params(&[0.0, 0.0])), Some(0.6));
        assert!((song.filter_position(MasterParam::Lowpass, &params(&[1.0, 0.0])).unwrap() - 0.2).abs() < 1e-6);
        assert_eq!(song.filter_position(MasterParam::Highpass, &params(&[0.0, 1.0])), Some(0.5));
        let (plain, _) = CompiledSong::compile(&model(vec![], None, 960));
        assert_eq!(plain.filter_position(MasterParam::Lowpass, &params(&[1.0])), None);
        assert_eq!(plain.echo, EchoSettings::default(), "no echo settings: the default");
    }

    #[test]
    fn buses_route_channels_and_own_their_lanes() {
        let mut drums = track(9, vec![]);
        drums.bus = 2;
        let mut more_drums = track(9, vec![]);
        more_drums.bus = 1;
        let mut keys = track(0, vec![]);
        keys.bus = 1;
        let mut stray = track(1, vec![]);
        stray.bus = 9;
        let mut m = model(vec![drums, more_drums, keys, stray], None, 960);
        m.buses = vec![
            BusIn { volume: 0.5, controls: vec![master_point(0, MasterParam::Highpass, 0.3)], echo: Some(EchoSettings { quarters: 1.0, feedback: 0.2 }) },
            BusIn { volume: f32::NAN, controls: vec![], echo: None },
            BusIn { volume: 1.0, controls: vec![], echo: None },
            BusIn { volume: 1.0, controls: vec![], echo: None },
        ];
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::BusVolume { bus: 1 }, curve: curve(&[(0.0, 0.25)]) },
            MappingIn { parameter: 0, target: ParamTarget::BusVolume { bus: 4 }, curve: curve(&[(0.0, 0.25)]) },
            MappingIn { parameter: 0, target: ParamTarget::BusEcho { bus: 2 }, curve: curve(&[(0.0, 0.7)]) },
        ];
        let (song, mix) = CompiledSong::compile(&m);
        assert_eq!(song.bus_count(), MAX_BUSES, "at most MAX_BUSES");
        assert_eq!(song.route[9], 2, "drums share the first drum track's bus");
        assert_eq!(song.route[0], 1);
        assert_eq!(song.route[1], 0, "a bus the song hasn't: none");
        assert_eq!(mix.buses, [0.5, 0.0, 1.0]);
        assert!(song.has_effect_lane(1, MasterParam::Highpass) && !song.has_master_lane(MasterParam::Highpass));
        assert_eq!(song.echo_for(1), EchoSettings { quarters: 1.0, feedback: 0.2 });
        assert_eq!(song.echo_for(0), EchoSettings::default());
        assert_eq!(song.mappings.len(), 2, "no mapping for a bus past MAX_BUSES");
        assert_eq!(song.bus_gain(1, &params(&[0.0])), 0.25);
        assert_eq!(song.effect_position(2, MasterParam::Echo, &params(&[0.0])), Some(0.7));
        assert_eq!(song.effect_position(0, MasterParam::Echo, &params(&[0.0])), None);
    }

    #[test]
    fn bus_lanes_reach_the_sink_with_their_owner() {
        let mut m = model(vec![track(0, vec![])], None, 960);
        m.buses = vec![BusIn { volume: 1.0, controls: vec![master_point(0, MasterParam::Lowpass, 0.5)], echo: None }];
        let (song, mix) = CompiledSong::compile(&m);
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        seq.set_song(Arc::new(song), Arc::new(mix), &mut log);
        let masters: Vec<&str> = log.0.iter().map(|s| s.as_str()).filter(|s| s.contains("master")).collect();
        assert!(masters.contains(&"bus 1 master Lowpass 0.500 jump"), "{masters:?}");
        assert!(masters.contains(&"bus 1 master Echo 0.000 jump"), "the bus's other effects rest");
    }

    #[test]
    fn echo_takes_the_most_sent_and_checked_settings() {
        let mut m = model(vec![], None, 960);
        m.mappings = vec![
            MappingIn { parameter: 0, target: ParamTarget::MasterEcho, curve: curve(&[(0.0, 0.0), (1.0, 0.8)]) },
            MappingIn { parameter: 1, target: ParamTarget::MasterEcho, curve: curve(&[(0.0, 0.3)]) },
        ];
        m.echo = Some(EchoSettings { quarters: 99.0, feedback: f32::NAN });
        let (song, _) = CompiledSong::compile(&m);
        assert_eq!(song.filter_position(MasterParam::Echo, &params(&[0.0, 0.0])), Some(0.3));
        assert!((song.filter_position(MasterParam::Echo, &params(&[1.0, 0.0])).unwrap() - 0.8).abs() < 1e-6);
        assert_eq!(song.echo, EchoSettings { quarters: EchoSettings::MAX_QUARTERS, feedback: EchoSettings::default().feedback });
    }
}

