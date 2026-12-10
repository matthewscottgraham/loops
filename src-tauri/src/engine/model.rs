//! Playback model: what the UI sends to the engine, and the compiled,
//! flattened event list the sequencer actually plays.

use serde::Deserialize;

/// A tempo change at an absolute tick.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TempoPoint {
    pub tick: u64,
    pub bpm: f64,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoopRegion {
    pub start_tick: u64,
    pub end_tick: u64,
}

/// A note in absolute song ticks (clips/patterns are already flattened by the UI).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteIn {
    pub tick: u64,
    pub duration: u64,
    pub pitch: u8,
    pub velocity: u8,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackIn {
    /// MIDI channel 0-15 (9 = drums).
    pub channel: u8,
    pub program: u8,
    /// 0.0 - 1.0
    pub volume: f32,
    /// -1.0 (left) - 1.0 (right)
    pub pan: f32,
    pub mute: bool,
    pub solo: bool,
    pub notes: Vec<NoteIn>,
}

/// The wire format sent by the UI (`set_playback_model`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackModel {
    pub ppq: u32,
    pub tempo_map: Vec<TempoPoint>,
    pub loop_region: Option<LoopRegion>,
    /// Where playback stops when no loop region is active.
    pub end_tick: u64,
    pub master_volume: f32,
    pub tracks: Vec<TrackIn>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    NoteOff,
    NoteOn { velocity: u8 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Event {
    pub tick: u64,
    pub channel: u8,
    pub key: u8,
    pub kind: EventKind,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChannelSetup {
    pub channel: u8,
    pub program: u8,
    pub volume_cc: u8,
    pub pan_cc: u8,
}

/// Engine-side, ready-to-play form of a [`PlaybackModel`].
#[derive(Debug, Clone)]
pub struct CompiledSong {
    pub ppq: f64,
    /// Sorted by tick, first point at tick 0.
    pub tempo_map: Vec<TempoPoint>,
    /// Sorted by tick; note-offs come before note-ons at the same tick.
    pub events: Vec<Event>,
    pub channels: Vec<ChannelSetup>,
    pub loop_region: Option<LoopRegion>,
    pub end_tick: u64,
    pub master_volume: f32,
}

impl CompiledSong {
    pub fn empty() -> Self {
        CompiledSong {
            ppq: 960.0,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            events: Vec::new(),
            channels: Vec::new(),
            loop_region: None,
            end_tick: 0,
            master_volume: 0.8,
        }
    }

    pub fn compile(model: &PlaybackModel) -> Self {
        let any_solo = model.tracks.iter().any(|t| t.solo);
        let mut events = Vec::new();
        let mut channels = Vec::new();

        for track in &model.tracks {
            let channel = track.channel.min(15);
            channels.push(ChannelSetup {
                channel,
                program: track.program.min(127),
                volume_cc: (track.volume.clamp(0.0, 1.0) * 127.0).round() as u8,
                pan_cc: (((track.pan.clamp(-1.0, 1.0) + 1.0) / 2.0) * 127.0).round() as u8,
            });

            let audible = !track.mute && (!any_solo || track.solo);
            if !audible {
                continue;
            }
            for n in &track.notes {
                if n.duration == 0 || n.velocity == 0 || n.pitch > 127 {
                    continue;
                }
                events.push(Event {
                    tick: n.tick,
                    channel,
                    key: n.pitch,
                    kind: EventKind::NoteOn { velocity: n.velocity.min(127) },
                });
                events.push(Event {
                    tick: n.tick + n.duration,
                    channel,
                    key: n.pitch,
                    kind: EventKind::NoteOff,
                });
            }
        }

        // Offs before ons at equal ticks so repeated notes retrigger cleanly.
        events.sort_by_key(|e| (e.tick, matches!(e.kind, EventKind::NoteOn { .. })));

        let mut tempo_map: Vec<TempoPoint> = model
            .tempo_map
            .iter()
            .copied()
            .filter(|t| t.bpm.is_finite() && t.bpm > 0.0)
            .collect();
        tempo_map.sort_by_key(|t| t.tick);
        if tempo_map.first().map_or(true, |t| t.tick != 0) {
            let bpm = tempo_map.first().map_or(120.0, |t| t.bpm);
            tempo_map.insert(0, TempoPoint { tick: 0, bpm });
        }

        let loop_region = model
            .loop_region
            .filter(|r| r.end_tick > r.start_tick);

        CompiledSong {
            ppq: model.ppq.max(1) as f64,
            tempo_map,
            events,
            channels,
            loop_region,
            end_tick: model.end_tick,
            master_volume: model.master_volume.clamp(0.0, 1.0),
        }
    }

    /// Tempo in effect at `tick`.
    pub fn bpm_at(&self, tick: f64) -> f64 {
        let idx = self
            .tempo_map
            .partition_point(|t| (t.tick as f64) <= tick)
            .saturating_sub(1);
        self.tempo_map[idx].bpm
    }

    /// Index of the first event at or after `tick`.
    pub fn event_index_at(&self, tick: f64) -> usize {
        self.events.partition_point(|e| (e.tick as f64) < tick)
    }
}
