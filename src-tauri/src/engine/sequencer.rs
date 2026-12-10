//! Real-time-safe sequencer: advances a tick position by audio frames and
//! fires MIDI events into a [`MidiSink`]. No allocation in `advance`.

use std::sync::Arc;

use super::model::{CompiledSong, EventKind};

pub trait MidiSink {
    fn note_on(&mut self, channel: u8, key: u8, velocity: u8);
    fn note_off(&mut self, channel: u8, key: u8);
    fn control_change(&mut self, channel: u8, controller: u8, value: u8);
    fn program_change(&mut self, channel: u8, program: u8);
}

const MAX_ACTIVE: usize = 2048;

pub struct Sequencer {
    song: Arc<CompiledSong>,
    playing: bool,
    tick: f64,
    cursor: usize,
    /// (channel, key) pairs currently sounding; fixed capacity, never reallocated.
    active: Vec<(u8, u8)>,
}

impl Sequencer {
    pub fn new() -> Self {
        Sequencer {
            song: Arc::new(CompiledSong::empty()),
            playing: false,
            tick: 0.0,
            cursor: 0,
            active: Vec::with_capacity(MAX_ACTIVE),
        }
    }

    pub fn song(&self) -> &CompiledSong {
        &self.song
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn tick(&self) -> f64 {
        self.tick
    }

    /// Swap in a new song. Returns the old one so the caller can drop it
    /// off the audio thread.
    pub fn set_song(&mut self, song: Arc<CompiledSong>, sink: &mut impl MidiSink) -> Arc<CompiledSong> {
        self.release_all(sink);
        for ch in &song.channels {
            sink.program_change(ch.channel, ch.program);
            sink.control_change(ch.channel, 7, ch.volume_cc);
            sink.control_change(ch.channel, 10, ch.pan_cc);
        }
        let old = std::mem::replace(&mut self.song, song);
        self.cursor = self.song.event_index_at(self.tick);
        old
    }

    pub fn play(&mut self) {
        self.playing = true;
    }

    pub fn stop(&mut self, sink: &mut impl MidiSink) {
        self.playing = false;
        self.release_all(sink);
    }

    pub fn seek(&mut self, tick: f64, sink: &mut impl MidiSink) {
        self.release_all(sink);
        self.tick = tick.max(0.0);
        self.cursor = self.song.event_index_at(self.tick);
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

        // Bounded loop: each iteration either finishes or consumes a wrap.
        for _ in 0..64 {
            let target = self.tick + remaining;

            let loop_end = self
                .song
                .loop_region
                .filter(|r| self.tick < r.end_tick as f64);

            if let Some(region) = loop_end {
                let end = region.end_tick as f64;
                if target >= end {
                    self.fire_until(end, sink);
                    self.release_all(sink);
                    remaining = target - end;
                    self.tick = region.start_tick as f64;
                    self.cursor = self.song.event_index_at(self.tick);
                    continue;
                }
            } else if self.song.end_tick > 0 && target >= self.song.end_tick as f64 {
                self.fire_until(self.song.end_tick as f64, sink);
                self.stop(sink);
                self.tick = 0.0;
                self.cursor = 0;
                return;
            }

            self.fire_until(target, sink);
            self.tick = target;
            return;
        }
    }

    fn fire_until(&mut self, end: f64, sink: &mut impl MidiSink) {
        let song = &self.song;
        while let Some(ev) = song.events.get(self.cursor) {
            if ev.tick as f64 >= end {
                break;
            }
            match ev.kind {
                EventKind::NoteOn { velocity } => {
                    sink.note_on(ev.channel, ev.key, velocity);
                    if self.active.len() < MAX_ACTIVE {
                        self.active.push((ev.channel, ev.key));
                    }
                }
                EventKind::NoteOff => {
                    sink.note_off(ev.channel, ev.key);
                    if let Some(i) = self.active.iter().position(|&a| a == (ev.channel, ev.key)) {
                        self.active.swap_remove(i);
                    }
                }
            }
            self.cursor += 1;
        }
    }

    fn release_all(&mut self, sink: &mut impl MidiSink) {
        for &(ch, key) in &self.active {
            sink.note_off(ch, key);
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
        fn control_change(&mut self, _: u8, _: u8, _: u8) {}
        fn program_change(&mut self, _: u8, _: u8) {}
    }

    fn song(notes: Vec<NoteIn>, loop_region: Option<LoopRegion>, end_tick: u64) -> Arc<CompiledSong> {
        Arc::new(CompiledSong::compile(&PlaybackModel {
            ppq: 960,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            loop_region,
            end_tick,
            master_volume: 1.0,
            tracks: vec![TrackIn {
                channel: 0,
                program: 0,
                volume: 1.0,
                pan: 0.0,
                mute: false,
                solo: false,
                notes,
            }],
        }))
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
        seq.set_song(song(vec![note(0, 480, 60), note(480, 480, 62)], None, 0), &mut log);
        seq.play();
        seq.advance(1, SR, &mut log);
        assert_eq!(log.0, vec!["on 0 60 100"]);
        seq.advance(479, SR, &mut log);
        assert_eq!(log.0.len(), 1, "nothing due before tick 480");
        seq.advance(1, SR, &mut log);
        assert_eq!(log.0, vec!["on 0 60 100", "off 0 60", "on 0 62 100"]);
    }

    #[test]
    fn loop_region_wraps_and_releases_notes() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        // Note sustains past the loop end; must be released on wrap.
        let region = LoopRegion { start_tick: 0, end_tick: 960 };
        seq.set_song(song(vec![note(0, 2000, 60)], Some(region), 0), &mut log);
        seq.play();
        seq.advance(1000, SR, &mut log);
        assert_eq!(log.0, vec!["on 0 60 100", "off 0 60", "on 0 60 100"]);
        assert!((seq.tick() - 40.0).abs() < 1e-9);
    }

    #[test]
    fn stops_at_end_without_loop() {
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        seq.set_song(song(vec![note(0, 100, 60)], None, 500), &mut log);
        seq.play();
        seq.advance(600, SR, &mut log);
        assert!(!seq.is_playing());
        assert_eq!(seq.tick(), 0.0);
        assert_eq!(log.0, vec!["on 0 60 100", "off 0 60"]);
    }

    #[test]
    fn muted_and_unsoloed_tracks_are_silent() {
        let base = TrackIn {
            channel: 0,
            program: 0,
            volume: 1.0,
            pan: 0.0,
            mute: false,
            solo: false,
            notes: vec![note(0, 10, 60)],
        };
        let model = PlaybackModel {
            ppq: 960,
            tempo_map: vec![],
            loop_region: None,
            end_tick: 0,
            master_volume: 1.0,
            tracks: vec![
                TrackIn { channel: 0, solo: true, ..base.clone() },
                TrackIn { channel: 1, ..base.clone() },
                TrackIn { channel: 2, mute: true, solo: true, ..base },
            ],
        };
        let c = CompiledSong::compile(&model);
        let chans: Vec<u8> = c.events.iter().map(|e| e.channel).collect();
        assert_eq!(chans, vec![0, 0]);
        assert_eq!(c.tempo_map[0].tick, 0, "default tempo inserted");
    }

    #[test]
    fn tempo_map_changes_speed() {
        let model = PlaybackModel {
            ppq: 960,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }, TempoPoint { tick: 960, bpm: 60.0 }],
            loop_region: None,
            end_tick: 0,
            master_volume: 1.0,
            tracks: vec![],
        };
        let mut seq = Sequencer::new();
        let mut log = Log::default();
        seq.set_song(Arc::new(CompiledSong::compile(&model)), &mut log);
        seq.play();
        for _ in 0..960 {
            seq.advance(1, SR, &mut log);
        }
        assert!((seq.tick() - 960.0).abs() < 1e-6);
        seq.advance(10, SR, &mut log);
        assert!((seq.tick() - 965.0).abs() < 1e-6, "half speed after tempo change");
    }
}
