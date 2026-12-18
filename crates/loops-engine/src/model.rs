//! Playback model: what the UI sends to the engine, the compiled event list
//! the sequencer plays, and the mixer state that can change live without
//! recompiling the song.

use serde::{Deserialize, Serialize};

/// The synth has 16 MIDI channels; channel 10 (index 9) is percussion.
pub const NUM_CHANNELS: usize = 16;
/// Most buses a song can have. Each is a synth of its own on every deck,
/// playing the tracks routed to it through its own filters and echo.
pub const MAX_BUSES: usize = 3;

/// Events store their track index as a u16; tracks past this are ignored.
pub const MAX_TRACKS: usize = u16::MAX as usize + 1;

/// A tempo change at an absolute tick.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TempoPoint {
    pub tick: u64,
    pub bpm: f64,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoopRegion {
    pub start_tick: u64,
    pub end_tick: u64,
}

/// A time signature from `tick` on (the UI puts them on bar lines).
/// Numbers are checked when compiled: a bad one is skipped, not trusted.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MeterPoint {
    pub tick: u64,
    pub num: u32,
    pub den: u32,
}

/// Beats per bar allowed in a time signature.
pub const MAX_BEATS_PER_BAR: u32 = 32;

/// A note in absolute song ticks (clips/patterns are already flattened by the UI).
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteIn {
    pub tick: u64,
    pub duration: u64,
    pub pitch: u8,
    pub velocity: u8,
}

/// A controller change from an automation lane, in absolute song ticks.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ControlIn {
    pub tick: u64,
    pub controller: u8,
    pub value: u8,
}

/// Controllers an automation lane may send: modulation, pan, expression,
/// reverb and chorus. Anything else from the UI is ignored.
pub const AUTOMATABLE: [u8; 5] = [1, 10, 11, 91, 93];

/// The drum channel is shared by every drum track, so it takes no automation
/// (the UI scales drum velocities instead).
pub const DRUM_CHANNEL: u8 = 9;

/// A master effect an automation lane can drive: a filter, or the echo's send.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MasterParam {
    Lowpass,
    Highpass,
    /// How much of the mix goes into the echo.
    Echo,
    /// Anything else from the UI: ignored.
    #[serde(other)]
    Unknown,
}

impl MasterParam {
    /// The effects, in the order their lanes are kept.
    pub const ALL: [MasterParam; 3] = [MasterParam::Lowpass, MasterParam::Highpass, MasterParam::Echo];

    /// Where the effect does nothing: the low-pass fully open, the high-pass fully closed, nothing sent to the echo.
    pub fn rest(self) -> f32 {
        match self {
            MasterParam::Lowpass => 1.0,
            MasterParam::Highpass | MasterParam::Echo | MasterParam::Unknown => 0.0,
        }
    }

    /// Stored in an event's `key`.
    pub fn index(self) -> u8 {
        match self {
            MasterParam::Lowpass => 0,
            MasterParam::Highpass => 1,
            MasterParam::Echo => 2,
            MasterParam::Unknown => u8::MAX,
        }
    }

    pub fn from_index(i: u8) -> MasterParam {
        match i {
            0 => MasterParam::Lowpass,
            1 => MasterParam::Highpass,
            2 => MasterParam::Echo,
            _ => MasterParam::Unknown,
        }
    }
}

/// A master effect change from an automation lane, in absolute song ticks.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MasterControlIn {
    pub tick: u64,
    pub param: MasterParam,
    /// 0–1, as on the lane.
    pub value: f32,
}

/// The song's echo: how long each repeat waits, in quarter notes (so it
/// follows the tempo), and how much of each repeat comes back (0–0.9).
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EchoSettings {
    pub quarters: f32,
    pub feedback: f32,
}

impl EchoSettings {
    pub const MIN_QUARTERS: f32 = 0.125;
    pub const MAX_QUARTERS: f32 = 4.0;
    pub const MAX_FEEDBACK: f32 = 0.9;
}

impl Default for EchoSettings {
    /// A dotted eighth, a few repeats.
    fn default() -> Self {
        EchoSettings { quarters: 0.75, feedback: 0.4 }
    }
}

/// Checked: in range, and the default for anything not a number.
fn checked_echo(echo: Option<EchoSettings>) -> EchoSettings {
    let d = EchoSettings::default();
    let Some(e) = echo else { return d };
    EchoSettings {
        quarters: if e.quarters.is_finite() { e.quarters.clamp(EchoSettings::MIN_QUARTERS, EchoSettings::MAX_QUARTERS) } else { d.quarters },
        feedback: if e.feedback.is_finite() { e.feedback.clamp(0.0, EchoSettings::MAX_FEEDBACK) } else { d.feedback },
    }
}

/// Master lane values are kept at 16 bits: fine enough that a slow filter
/// sweep never steps audibly.
pub const MASTER_STEPS: f32 = 65_535.0;

/// Per-track mixer values; may change live.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackMix {
    /// 0.0 - 1.0
    pub volume: f32,
    /// -1.0 (left) - 1.0 (right)
    pub pan: f32,
    pub mute: bool,
    pub solo: bool,
    /// Reverb send, 0.0 - 1.0 (CC91).
    #[serde(default = "default_reverb")]
    pub reverb: f32,
    /// Chorus send, 0.0 - 1.0 (CC93).
    #[serde(default)]
    pub chorus: f32,
}

/// The synth's own default reverb send (40/127), so older models sound the same.
pub const DEFAULT_REVERB: f32 = 40.0 / 127.0;

fn default_reverb() -> f32 {
    DEFAULT_REVERB
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackIn {
    /// MIDI channel 0-15 (9 = drums).
    pub channel: u8,
    pub program: u8,
    #[serde(flatten)]
    pub mix: TrackMix,
    pub notes: Vec<NoteIn>,
    /// Automation, as controller changes.
    #[serde(default)]
    pub controls: Vec<ControlIn>,
    /// The bus it plays on, from 1 (by its place in the model's `buses`); 0
    /// or missing: none, straight to the master. Tracks sharing a channel
    /// (drums) share the first one's.
    #[serde(default)]
    pub bus: u8,
}

/// A bus: its volume (0–1), its filter and echo lanes, and its echo's timing.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BusIn {
    pub volume: f32,
    #[serde(default)]
    pub controls: Vec<MasterControlIn>,
    #[serde(default)]
    pub echo: Option<EchoSettings>,
}

/// A section of the song, from `start` to `end` (the next section or the
/// song's end), and where playback goes at its end: `next` is the tick to
/// jump to (its own start to loop it), or none to carry on.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionSpan {
    pub start: u64,
    pub end: u64,
    #[serde(default)]
    pub next: Option<u64>,
}

/// Most sections a song can have.
pub const MAX_SECTIONS: usize = 1000;

/// Most parameters a project can have, mappings in a song, and points in a curve.
pub const MAX_PARAMETERS: usize = 64;
pub const MAX_MAPPINGS: usize = 1024;
pub const MAX_CURVE_POINTS: usize = 32;

/// What a parameter moves. Volume and send targets scale the level the
/// mixer or a lane sets (1 = as set, 0 = none); filter targets set the
/// filter's position (0–1, as in a filter lane), and the more closed of the
/// two wins; the echo target sets its send, and the more of the two wins. Tempo runs from half (0) through as set (0.5) to double (1), even
/// steps being even ratios.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ParamTarget {
    TrackVolume { track: u16 },
    TrackReverb { track: u16 },
    TrackChorus { track: u16 },
    MasterVolume,
    MasterLowpass,
    MasterHighpass,
    MasterEcho,
    Tempo,
    /// A bus's, by its number (from 1).
    BusVolume { bus: u8 },
    BusLowpass { bus: u8 },
    BusHighpass { bus: u8 },
    BusEcho { bus: u8 },
}

impl ParamTarget {
    /// The track it belongs to, if any.
    pub fn track(self) -> Option<u16> {
        match self {
            ParamTarget::TrackVolume { track } | ParamTarget::TrackReverb { track } | ParamTarget::TrackChorus { track } => Some(track),
            _ => None,
        }
    }

    /// The bus it belongs to, if any.
    pub fn bus(self) -> Option<u8> {
        match self {
            ParamTarget::BusVolume { bus } | ParamTarget::BusLowpass { bus } | ParamTarget::BusHighpass { bus } | ParamTarget::BusEcho { bus } => Some(bus),
            _ => None,
        }
    }

    /// Sort order: by track (then the buses, then the master), then kind.
    fn key(self) -> (u32, u8) {
        match self {
            ParamTarget::TrackVolume { track } => (track as u32, 0),
            ParamTarget::TrackReverb { track } => (track as u32, 1),
            ParamTarget::TrackChorus { track } => (track as u32, 2),
            ParamTarget::MasterVolume => (u32::MAX, 0),
            ParamTarget::MasterLowpass => (u32::MAX, 1),
            ParamTarget::MasterHighpass => (u32::MAX, 2),
            ParamTarget::Tempo => (u32::MAX, 3),
            ParamTarget::MasterEcho => (u32::MAX, 4),
            ParamTarget::BusVolume { bus } => (BUS_KEY + bus as u32, 0),
            ParamTarget::BusLowpass { bus } => (BUS_KEY + bus as u32, 1),
            ParamTarget::BusHighpass { bus } => (BUS_KEY + bus as u32, 2),
            ParamTarget::BusEcho { bus } => (BUS_KEY + bus as u32, 3),
        }
    }
}

/// Where buses sort among targets: after every track, before the master.
const BUS_KEY: u32 = u32::MAX - 1 - MAX_BUSES as u32;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

/// One parameter (by index) driving one target along a curve from the
/// parameter's value (x, 0–1) to the target's (y, 0–1).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MappingIn {
    pub parameter: usize,
    pub target: ParamTarget,
    pub curve: Vec<CurvePoint>,
}

/// A checked mapping: points sorted by x, x and y in 0–1, at least one point.
#[derive(Debug, Clone, PartialEq)]
pub struct Mapping {
    pub parameter: usize,
    pub target: ParamTarget,
    pub curve: Vec<(f32, f32)>,
}

impl Mapping {
    /// The curve at `x`: straight lines between points, flat beyond the ends.
    pub fn at(&self, x: f32) -> f32 {
        let c = &self.curve;
        let i = c.partition_point(|p| p.0 <= x);
        if i == 0 {
            return c[0].1;
        }
        if i == c.len() {
            return c[i - 1].1;
        }
        let (a, b) = (c[i - 1], c[i]);
        a.1 + (b.1 - a.1) * (x - a.0) / (b.0 - a.0)
    }
}

/// When a requested jump happens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum JumpWhen {
    /// Straight away.
    Now,
    /// At the next beat.
    Beat,
    /// At the next bar line.
    Bar,
    /// When the section playing ends (the song's end outside sections).
    SectionEnd,
}

/// The wire format sent by the UI (`set_playback_model`).
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackModel {
    pub ppq: u32,
    pub tempo_map: Vec<TempoPoint>,
    /// Time signatures, for the metronome; empty means 4/4 throughout.
    #[serde(default)]
    pub meter_map: Vec<MeterPoint>,
    pub loop_region: Option<LoopRegion>,
    /// Where playback stops when no loop region is active.
    pub end_tick: u64,
    pub master_volume: f32,
    pub tracks: Vec<TrackIn>,
    /// Leave the metronome out even when it's on (instrument previews). Missing: false.
    #[serde(default)]
    pub no_clicks: bool,
    /// Master effect automation. Missing: none (every effect at rest).
    #[serde(default)]
    pub master_controls: Vec<MasterControlIn>,
    /// The echo's timing. Missing: the default.
    #[serde(default)]
    pub echo: Option<EchoSettings>,
    /// The song's buses, at most `MAX_BUSES` (tracks name them from 1). Missing: none.
    #[serde(default)]
    pub buses: Vec<BusIn>,
    /// The song's sections and what happens at their ends. Missing: none.
    #[serde(default)]
    pub sections: Vec<SectionSpan>,
    /// Each parameter's value (0–1), by index. Missing: none.
    #[serde(default)]
    pub parameter_values: Vec<f32>,
    /// What the parameters move in this song. Missing: nothing.
    #[serde(default)]
    pub mappings: Vec<MappingIn>,
}

/// Mixer-only update (`set_mixer`), index-aligned with the last model's tracks.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerModel {
    pub master_volume: f32,
    pub tracks: Vec<TrackMix>,
    /// Each bus's volume, in order. Missing: as the model had them.
    #[serde(default)]
    pub buses: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    NoteOff,
    /// An automation change; the event's `key` holds the controller.
    Control { value: u8 },
    /// A master or bus effect change; the event's `key` holds the
    /// [`MasterParam`] index and its `channel` whose (0 the master, else the bus).
    Master { value: u16 },
    NoteOn { velocity: u8 },
}

impl EventKind {
    /// Order at equal ticks: offs, then controls, then ons, so repeated notes
    /// retrigger cleanly and a note starts at the value set on its tick.
    fn order(self) -> u8 {
        match self {
            EventKind::NoteOff => 0,
            EventKind::Control { .. } | EventKind::Master { .. } => 1,
            EventKind::NoteOn { .. } => 2,
        }
    }
}

/// One automation lane, for finding its value at any tick (after a seek or
/// a loop wrap): sorted (tick, value), the first at tick 0.
#[derive(Debug, Clone, PartialEq)]
pub struct ControlLane {
    pub channel: u8,
    pub controller: u8,
    pub points: Vec<(u64, u8)>,
}

impl ControlLane {
    /// The lane's value at `tick`.
    pub fn value_at(&self, tick: f64) -> u8 {
        let i = self.points.partition_point(|&(t, _)| (t as f64) <= tick).saturating_sub(1);
        self.points.get(i).map_or(0, |&(_, v)| v)
    }
}

/// One effect lane: sorted (tick, value in [`MASTER_STEPS`]), the first at tick 0.
#[derive(Debug, Clone, PartialEq)]
pub struct MasterLane {
    /// Whose: 0 the master, else the bus by its number.
    pub owner: u8,
    pub param: MasterParam,
    pub points: Vec<(u64, u16)>,
}

impl MasterLane {
    /// The lane's value (0–1) at `tick`.
    pub fn value_at(&self, tick: f64) -> f32 {
        let i = self.points.partition_point(|&(t, _)| (t as f64) <= tick).saturating_sub(1);
        self.points.get(i).map_or(self.param.rest(), |&(_, v)| f32::from(v) / MASTER_STEPS)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Event {
    pub tick: u64,
    pub track: u16,
    pub channel: u8,
    pub key: u8,
    pub kind: EventKind,
}

/// Engine-side, ready-to-play form of a [`PlaybackModel`].
#[derive(Debug, Clone)]
pub struct CompiledSong {
    pub ppq: f64,
    /// Sorted by tick, first point at tick 0.
    pub tempo_map: Vec<TempoPoint>,
    /// Valid time signatures, sorted by tick, first at tick 0.
    pub meter_map: Vec<MeterPoint>,
    /// Sorted by tick; at the same tick, note-offs, then controls, then note-ons.
    pub events: Vec<Event>,
    /// Automation lanes, one per (channel, controller).
    pub lanes: Vec<ControlLane>,
    /// Master effect lanes, one per effect that has one.
    pub master_lanes: Vec<MasterLane>,
    pub echo: EchoSettings,
    /// Each bus's echo timing, in order: as many as the song has buses.
    pub bus_echo: Vec<EchoSettings>,
    /// The bus each channel plays on (0: none).
    pub route: [u8; NUM_CHANNELS],
    /// (channel, program) per track.
    pub tracks: Vec<(u8, u8)>,
    pub loop_region: Option<LoopRegion>,
    pub end_tick: u64,
    /// Sorted, not overlapping, each at least a tick long.
    pub sections: Vec<SectionSpan>,
    /// Each parameter's value when the song was sent (0–1), at most `MAX_PARAMETERS`.
    pub parameter_values: Vec<f32>,
    /// Sorted by track (the master's last), then target kind.
    pub mappings: Vec<Mapping>,
    /// Whether its beats sound the metronome (when that's on).
    pub clicks: bool,
}

/// Mixer values resolved to what the synth needs. Built off the audio thread.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedMix {
    pub master: f32,
    /// Per track: whether its notes should sound.
    pub audible: Vec<bool>,
    /// Per track: velocity multiplier, used to balance tracks that share a
    /// channel (several drum tracks on channel 10).
    pub velocity_scale: Vec<f32>,
    /// Per track: its fader and sends (0–1), for scaling by parameters.
    pub track_volume: Vec<f32>,
    pub track_reverb: Vec<f32>,
    pub track_chorus: Vec<f32>,
    /// Per channel CC7 / CC10 values; `None` for unused channels.
    pub channel_volume: [Option<u8>; NUM_CHANNELS],
    pub channel_pan: [Option<u8>; NUM_CHANNELS],
    /// Per channel CC91 (reverb) / CC93 (chorus) sends.
    pub channel_reverb: [Option<u8>; NUM_CHANNELS],
    pub channel_chorus: [Option<u8>; NUM_CHANNELS],
    /// Each bus's volume (bus 1 first); 1 for buses the song hasn't.
    pub buses: [f32; MAX_BUSES],
}

const FOUR_FOUR: MeterPoint = MeterPoint { tick: 0, num: 4, den: 4 };

/// Ticks in one beat of a `den` time signature (a quarter note for 4).
fn beat_ticks(ppq: f64, den: u32) -> f64 {
    ppq * 4.0 / den as f64
}

/// Keep the time signatures that make sense (beats per bar 1-32; a beat of
/// a whole note to a 32nd, at least a tick long), sorted, starting at tick 0.
fn compile_meters(meters: &[MeterPoint], ppq: u32) -> Vec<MeterPoint> {
    let mut out: Vec<MeterPoint> = meters
        .iter()
        .copied()
        .filter(|m| (1..=MAX_BEATS_PER_BAR).contains(&m.num) && matches!(m.den, 1 | 2 | 4 | 8 | 16 | 32) && beat_ticks(ppq as f64, m.den) >= 1.0)
        .collect();
    out.sort_by_key(|m| m.tick);
    // Later changes at the same tick win.
    out.reverse();
    out.dedup_by_key(|m| m.tick);
    out.reverse();
    match out.first() {
        Some(first) if first.tick == 0 => {}
        Some(first) => {
            let first = MeterPoint { tick: 0, ..*first };
            out.insert(0, first);
        }
        None => out.push(FOUR_FOUR),
    }
    out
}

impl ResolvedMix {
    pub fn empty() -> Self {
        ResolvedMix {
            master: 0.8,
            audible: Vec::new(),
            velocity_scale: Vec::new(),
            track_volume: Vec::new(),
            track_reverb: Vec::new(),
            track_chorus: Vec::new(),
            channel_volume: [None; NUM_CHANNELS],
            channel_pan: [None; NUM_CHANNELS],
            channel_reverb: [None; NUM_CHANNELS],
            channel_chorus: [None; NUM_CHANNELS],
            buses: [1.0; MAX_BUSES],
        }
    }

    /// The four mixer CCs for a channel: (controller, value).
    pub fn channel_ccs(&self, ch: usize) -> [(u8, Option<u8>); 4] {
        [(7, self.channel_volume[ch]), (10, self.channel_pan[ch]), (91, self.channel_reverb[ch]), (93, self.channel_chorus[ch])]
    }

    /// `tracks` is (channel, mix) per track.
    pub fn resolve(master: f32, tracks: &[(u8, TrackMix)]) -> Self {
        let any_solo = tracks.iter().any(|(_, m)| m.solo);
        let audible: Vec<bool> = tracks.iter().map(|(_, m)| !m.mute && (!any_solo || m.solo)).collect();

        let mut channel_volume = [None; NUM_CHANNELS];
        let mut channel_pan = [None; NUM_CHANNELS];
        let mut channel_reverb = [None; NUM_CHANNELS];
        let mut channel_chorus = [None; NUM_CHANNELS];
        let to7 = |v: f32| (v.clamp(0.0, 1.0) * 127.0).round() as u8;
        let mut velocity_scale = vec![1.0; tracks.len()];

        for ch in 0..NUM_CHANNELS as u8 {
            let members: Vec<usize> = (0..tracks.len()).filter(|&i| tracks[i].0 == ch).collect();
            if members.is_empty() {
                continue;
            }
            // Loudest member sets the channel volume; quieter members on the
            // same channel are scaled down by velocity.
            let max_vol = members
                .iter()
                .map(|&i| tracks[i].1.volume.clamp(0.0, 1.0))
                .fold(0.0f32, f32::max);
            for &i in &members {
                let v = tracks[i].1.volume.clamp(0.0, 1.0);
                velocity_scale[i] = if max_vol > 0.0 { v / max_vol } else { 0.0 };
            }
            let pan = members.iter().map(|&i| tracks[i].1.pan.clamp(-1.0, 1.0)).sum::<f32>() / members.len() as f32;
            channel_volume[ch as usize] = Some((max_vol * 127.0).round() as u8);
            channel_pan[ch as usize] = Some((((pan + 1.0) / 2.0) * 127.0).round() as u8);
            // Tracks sharing a channel (drums) share its sends: the largest wins.
            let reverb = members.iter().map(|&i| tracks[i].1.reverb).fold(0.0f32, f32::max);
            let chorus = members.iter().map(|&i| tracks[i].1.chorus).fold(0.0f32, f32::max);
            channel_reverb[ch as usize] = Some(to7(reverb));
            channel_chorus[ch as usize] = Some(to7(chorus));
        }

        let track_volume = tracks.iter().map(|(_, m)| m.volume.clamp(0.0, 1.0)).collect();
        let track_reverb = tracks.iter().map(|(_, m)| m.reverb.clamp(0.0, 1.0)).collect();
        let track_chorus = tracks.iter().map(|(_, m)| m.chorus.clamp(0.0, 1.0)).collect();
        ResolvedMix { master: master.clamp(0.0, 1.0), audible, velocity_scale, track_volume, track_reverb, track_chorus, channel_volume, channel_pan, channel_reverb, channel_chorus, buses: [1.0; MAX_BUSES] }
    }

    pub fn scaled_velocity(&self, track: u16, velocity: u8) -> u8 {
        let s = self.velocity_scale.get(track as usize).copied().unwrap_or(1.0);
        ((velocity as f32 * s).round() as u8).clamp(1, 127)
    }

    pub fn is_audible(&self, track: u16) -> bool {
        self.audible.get(track as usize).copied().unwrap_or(false)
    }
}

/// Turn a track's controls into lanes and events. A (channel, controller)
/// already taken by an earlier track (more than 15 tracks share channels)
/// keeps the first track's lane.
fn add_lanes(lanes: &mut Vec<ControlLane>, events: &mut Vec<Event>, track: u16, channel: u8, controls: &[ControlIn]) {
    for &cc in &AUTOMATABLE {
        if lanes.iter().any(|l| l.channel == channel && l.controller == cc) {
            continue;
        }
        let mut points: Vec<(u64, u8)> = controls.iter().filter(|c| c.controller == cc).map(|c| (c.tick, c.value.min(127))).collect();
        if points.is_empty() {
            continue;
        }
        points.sort_by_key(|&(t, _)| t);
        // Later changes at the same tick win.
        points.reverse();
        points.dedup_by_key(|&mut (t, _)| t);
        points.reverse();
        if points[0].0 != 0 {
            points.insert(0, (0, points[0].1));
        }
        for &(tick, value) in &points {
            events.push(Event { tick, track, channel, key: cc, kind: EventKind::Control { value } });
        }
        lanes.push(ControlLane { channel, controller: cc, points });
    }
}

/// Turn effect changes into lanes and events for `owner` (0 the master, else
/// a bus), values checked: non-finite ones are dropped, the rest clamped to 0–1.
fn add_master_lanes(lanes: &mut Vec<MasterLane>, events: &mut Vec<Event>, owner: u8, controls: &[MasterControlIn]) {
    for param in MasterParam::ALL {
        let mut points: Vec<(u64, u16)> = controls
            .iter()
            .filter(|c| c.param == param && c.value.is_finite())
            .map(|c| (c.tick, (c.value.clamp(0.0, 1.0) * MASTER_STEPS).round() as u16))
            .collect();
        if points.is_empty() {
            continue;
        }
        points.sort_by_key(|&(t, _)| t);
        // Later changes at the same tick win.
        points.reverse();
        points.dedup_by_key(|&mut (t, _)| t);
        points.reverse();
        if points[0].0 != 0 {
            points.insert(0, (0, points[0].1));
        }
        for &(tick, value) in &points {
            events.push(Event { tick, track: 0, channel: owner, key: param.index(), kind: EventKind::Master { value } });
        }
        lanes.push(MasterLane { owner, param, points });
    }
}

impl CompiledSong {
    pub fn empty() -> Self {
        CompiledSong {
            ppq: 960.0,
            tempo_map: vec![TempoPoint { tick: 0, bpm: 120.0 }],
            meter_map: vec![FOUR_FOUR],
            events: Vec::new(),
            lanes: Vec::new(),
            master_lanes: Vec::new(),
            echo: EchoSettings::default(),
            bus_echo: Vec::new(),
            route: [0; NUM_CHANNELS],
            tracks: Vec::new(),
            loop_region: None,
            end_tick: 0,
            sections: Vec::new(),
            parameter_values: Vec::new(),
            mappings: Vec::new(),
            clicks: true,
        }
    }

    pub fn compile(model: &PlaybackModel) -> (Self, ResolvedMix) {
        let mut events = Vec::new();
        let mut tracks = Vec::new();
        let mut lanes: Vec<ControlLane> = Vec::new();

        // The model comes from the web page: don't let its numbers wrap.
        let buses = model.buses.len().min(MAX_BUSES);
        let mut route = [0u8; NUM_CHANNELS];
        let mut routed = [false; NUM_CHANNELS];
        for (ti, track) in model.tracks.iter().enumerate().take(MAX_TRACKS) {
            let channel = track.channel.min(15);
            tracks.push((channel, track.program.min(127)));
            // A shared channel (drums) plays on the first of its tracks' buses.
            if !routed[channel as usize] {
                routed[channel as usize] = true;
                route[channel as usize] = if (track.bus as usize) <= buses { track.bus } else { 0 };
            }
            for n in &track.notes {
                if n.duration == 0 || n.velocity == 0 || n.pitch > 127 {
                    continue;
                }
                let base = Event { tick: n.tick, track: ti as u16, channel, key: n.pitch, kind: EventKind::NoteOff };
                events.push(Event { kind: EventKind::NoteOn { velocity: n.velocity.min(127) }, ..base });
                events.push(Event { tick: n.tick.saturating_add(n.duration), ..base });
            }
            if channel != DRUM_CHANNEL {
                add_lanes(&mut lanes, &mut events, ti as u16, channel, &track.controls);
            }
        }

        let mut master_lanes = Vec::new();
        add_master_lanes(&mut master_lanes, &mut events, 0, &model.master_controls);
        for (i, bus) in model.buses.iter().take(MAX_BUSES).enumerate() {
            add_master_lanes(&mut master_lanes, &mut events, i as u8 + 1, &bus.controls);
        }
        events.sort_by_key(|e| (e.tick, e.kind.order()));

        let mut tempo_map: Vec<TempoPoint> = model
            .tempo_map
            .iter()
            .copied()
            .filter(|t| t.bpm.is_finite() && t.bpm > 0.0)
            .collect();
        tempo_map.sort_by_key(|t| t.tick);
        if tempo_map.first().is_none_or(|t| t.tick != 0) {
            let bpm = tempo_map.first().map_or(120.0, |t| t.bpm);
            tempo_map.insert(0, TempoPoint { tick: 0, bpm });
        }

        let ppq = model.ppq.max(1);
        let song = CompiledSong {
            ppq: ppq as f64,
            meter_map: compile_meters(&model.meter_map, ppq),
            tempo_map,
            events,
            lanes,
            master_lanes,
            echo: checked_echo(model.echo),
            bus_echo: model.buses.iter().take(MAX_BUSES).map(|b| checked_echo(b.echo)).collect(),
            route,
            loop_region: model.loop_region.filter(|r| r.end_tick > r.start_tick),
            end_tick: model.end_tick,
            sections: compile_sections(&model.sections),
            parameter_values: model.parameter_values.iter().take(MAX_PARAMETERS).map(|v| unit(*v)).collect(),
            mappings: compile_mappings(&model.mappings, tracks.len(), buses),
            tracks,
            clicks: !model.no_clicks,
        };
        let mix = song.resolve_mix(&MixerModel {
            master_volume: model.master_volume,
            tracks: model.tracks.iter().map(|t| t.mix).collect(),
            buses: model.buses.iter().map(|b| b.volume).collect(),
        });
        (song, mix)
    }

    /// Each curve driving `target`, at these parameter values.
    fn curves<'a>(&'a self, target: ParamTarget, values: &'a [f32; MAX_PARAMETERS]) -> impl Iterator<Item = f32> + 'a {
        let key = target.key();
        let from = self.mappings.partition_point(|m| m.target.key() < key);
        self.mappings[from..].iter().take_while(move |m| m.target.key() == key).map(move |m| m.at(values[m.parameter]))
    }

    /// The product of the curves driving `track`'s volume (1 with none).
    pub fn track_gain(&self, track: u16, values: &[f32; MAX_PARAMETERS]) -> f32 {
        self.curves(ParamTarget::TrackVolume { track }, values).product()
    }

    /// The products of the curves driving `track`'s reverb and chorus sends.
    pub fn send_gains(&self, track: u16, values: &[f32; MAX_PARAMETERS]) -> (f32, f32) {
        (self.curves(ParamTarget::TrackReverb { track }, values).product(), self.curves(ParamTarget::TrackChorus { track }, values).product())
    }

    /// The product of the curves driving a bus's volume (1 with none).
    pub fn bus_gain(&self, bus: u8, values: &[f32; MAX_PARAMETERS]) -> f32 {
        self.curves(ParamTarget::BusVolume { bus }, values).product()
    }

    /// How many buses the song has.
    pub fn bus_count(&self) -> usize {
        self.bus_echo.len()
    }

    /// The echo timing of `owner` (0 the master, else the bus).
    pub fn echo_for(&self, owner: u8) -> EchoSettings {
        if owner == 0 { self.echo } else { self.bus_echo.get(owner as usize - 1).copied().unwrap_or_default() }
    }

    /// The product of the curves driving master volume.
    pub fn master_gain(&self, values: &[f32; MAX_PARAMETERS]) -> f32 {
        self.curves(ParamTarget::MasterVolume, values).product()
    }

    /// How much faster than set the parameters make the song: 1 with none,
    /// and never past half or double, however many drive it.
    pub fn tempo_scale(&self, values: &[f32; MAX_PARAMETERS]) -> f64 {
        let octaves: f64 = self.curves(ParamTarget::Tempo, values).map(|y| f64::from(y) * 2.0 - 1.0).sum();
        2f64.powf(octaves.clamp(-1.0, 1.0))
    }

    /// Where the parameters put a master effect: the most closed of a filter's
    /// curves (lowest low-pass, highest high-pass), the most sent to the echo,
    /// or none if nothing drives it.
    pub fn filter_position(&self, param: MasterParam, values: &[f32; MAX_PARAMETERS]) -> Option<f32> {
        self.effect_position(0, param, values)
    }

    /// The same for `owner`'s effects: 0 the master's, else the bus's.
    pub fn effect_position(&self, owner: u8, param: MasterParam, values: &[f32; MAX_PARAMETERS]) -> Option<f32> {
        let bus = owner;
        let target = |master: ParamTarget, on_bus: ParamTarget| if owner == 0 { master } else { on_bus };
        match param {
            MasterParam::Lowpass => self.curves(target(ParamTarget::MasterLowpass, ParamTarget::BusLowpass { bus }), values).reduce(f32::min),
            MasterParam::Highpass => self.curves(target(ParamTarget::MasterHighpass, ParamTarget::BusHighpass { bus }), values).reduce(f32::max),
            MasterParam::Echo => self.curves(target(ParamTarget::MasterEcho, ParamTarget::BusEcho { bus }), values).reduce(f32::max),
            MasterParam::Unknown => None,
        }
    }

    /// Resolve a mixer update against this song's track/channel layout.
    pub fn resolve_mix(&self, mixer: &MixerModel) -> ResolvedMix {
        let pairs: Vec<(u8, TrackMix)> = self
            .tracks
            .iter()
            .enumerate()
            .map(|(i, &(ch, _))| {
                let mix = mixer.tracks.get(i).copied().unwrap_or(TrackMix { volume: 0.0, pan: 0.0, mute: true, solo: false, reverb: 0.0, chorus: 0.0 });
                (ch, mix)
            })
            .collect();
        let mut mix = ResolvedMix::resolve(mixer.master_volume, &pairs);
        for (slot, v) in mix.buses.iter_mut().zip(&mixer.buses) {
            *slot = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        }
        mix
    }

    /// Tempo in effect at `tick`.
    pub fn bpm_at(&self, tick: f64) -> f64 {
        let idx = self
            .tempo_map
            .partition_point(|t| (t.tick as f64) <= tick)
            .saturating_sub(1);
        self.tempo_map[idx].bpm
    }

    /// Seconds from the start to `tick`, at the song's own tempo.
    pub fn seconds_at(&self, tick: f64) -> f64 {
        let mut seconds = 0.0;
        for (i, t) in self.tempo_map.iter().enumerate() {
            let from = t.tick as f64;
            if from >= tick {
                break;
            }
            let to = self.tempo_map.get(i + 1).map_or(tick, |n| (n.tick as f64).min(tick));
            seconds += (to - from) / self.ppq * 60.0 / t.bpm;
        }
        seconds
    }

    /// The first tempo change after `tick`.
    pub fn tempo_change_after(&self, tick: f64) -> Option<f64> {
        self.tempo_map.get(self.tempo_map.partition_point(|t| (t.tick as f64) <= tick)).map(|t| t.tick as f64)
    }

    /// The time signature in effect at `tick`: (beats per bar, beat unit).
    pub fn meter_at(&self, tick: f64) -> (u32, u32) {
        let m = self.meter_segment(tick);
        (m.num, m.den)
    }

    /// Ticks in one beat of the time signature at `tick`.
    pub fn beat_ticks_at(&self, tick: f64) -> f64 {
        beat_ticks(self.ppq, self.meter_segment(tick).den)
    }

    fn meter_segment(&self, tick: f64) -> MeterPoint {
        let idx = self.meter_map.partition_point(|m| (m.tick as f64) <= tick).saturating_sub(1);
        self.meter_map.get(idx).copied().unwrap_or(FOUR_FOUR)
    }

    /// The first beat at or after `tick`: its tick and whether it starts a bar.
    pub fn beat_at_or_after(&self, tick: f64) -> (f64, bool) {
        let tick = tick.max(0.0);
        let idx = self.meter_map.partition_point(|m| (m.tick as f64) <= tick).saturating_sub(1);
        let m = self.meter_map.get(idx).copied().unwrap_or(FOUR_FOUR);
        let len = beat_ticks(self.ppq, m.den);
        // A hair of slack so a beat exactly at `tick` isn't missed to rounding.
        let k = ((tick - m.tick as f64) / len - 1e-9).ceil().max(0.0);
        let beat = m.tick as f64 + k * len;
        match self.meter_map.get(idx + 1) {
            // The next time signature starts first: its first beat starts a bar.
            Some(next) if (next.tick as f64) <= beat => (next.tick as f64, true),
            _ => (beat, (k as u64).is_multiple_of(m.num as u64)),
        }
    }

    /// The first bar line at or after `tick`.
    pub fn bar_at_or_after(&self, tick: f64) -> f64 {
        let mut at = tick;
        // Bounded: a bar has at most MAX_BEATS_PER_BAR beats.
        for _ in 0..=MAX_BEATS_PER_BAR {
            let (beat, bar) = self.beat_at_or_after(at);
            if bar {
                return beat;
            }
            at = beat + 0.5;
        }
        at
    }

    /// The bar and beat at `tick`, both counted from 1.
    pub fn bar_and_beat(&self, tick: f64) -> (u32, u32) {
        let mut bars = 0.0;
        for (i, m) in self.meter_map.iter().enumerate() {
            let beat = beat_ticks(self.ppq, m.den);
            let bar = beat * f64::from(m.num);
            let next = self.meter_map.get(i + 1).map_or(f64::INFINITY, |n| n.tick as f64);
            if tick < next {
                // A hair over, so a tick on the line never counts as just before it.
                let into = (tick - m.tick as f64).max(0.0) + 1e-6;
                return ((bars + (into / bar).floor()) as u32 + 1, ((into % bar) / beat) as u32 + 1);
            }
            bars += ((next - m.tick as f64) / bar - 1e-6).ceil();
        }
        (1, 1)
    }

    /// The section playing at `tick`, if any.
    pub fn section_at(&self, tick: f64) -> Option<&SectionSpan> {
        let idx = self.sections.partition_point(|s| (s.start as f64) <= tick).checked_sub(1)?;
        self.sections.get(idx).filter(|s| tick < s.end as f64)
    }

    /// The section at `tick`, or the first after it, by index.
    pub fn section_from(&self, tick: f64) -> usize {
        self.sections.partition_point(|s| s.end as f64 <= tick)
    }

    /// The first section end after `tick` that jumps somewhere, as (end, target).
    pub fn section_jump_after(&self, tick: f64) -> Option<(f64, f64)> {
        let from = self.sections.partition_point(|s| (s.end as f64) <= tick);
        self.sections[from..].iter().find_map(|s| s.next.map(|to| (s.end as f64, to as f64)))
    }

    /// Index of the first event at or after `tick`.
    pub fn event_index_at(&self, tick: f64) -> usize {
        self.events.partition_point(|e| (e.tick as f64) < tick)
    }

    /// True when a lane drives this master filter.
    pub fn has_master_lane(&self, param: MasterParam) -> bool {
        self.has_effect_lane(0, param)
    }

    /// True when a lane drives this effect of `owner` (0 the master, else the bus).
    pub fn has_effect_lane(&self, owner: u8, param: MasterParam) -> bool {
        self.master_lanes.iter().any(|l| l.owner == owner && l.param == param)
    }

    /// True when an automation lane drives this controller on this channel.
    pub fn is_automated(&self, channel: usize, controller: u8) -> bool {
        self.lanes.iter().any(|l| l.channel as usize == channel && l.controller == controller)
    }

    /// Program for each used channel (first track on a channel wins).
    pub fn channel_programs(&self) -> [Option<u8>; NUM_CHANNELS] {
        let mut out = [None; NUM_CHANNELS];
        for &(ch, prog) in &self.tracks {
            let slot = &mut out[ch as usize];
            if slot.is_none() {
                *slot = Some(prog);
            }
        }
        out
    }
}

/// A number from the page as 0–1 (anything else is 0).
fn unit(v: f32) -> f32 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 }
}

/// Keep mappings of a known parameter to a track that exists, with their
/// points in 0–1 and sorted (a later point at the same x wins); sort them for
/// `track_gain` and `master_gain`.
fn compile_mappings(mappings: &[MappingIn], tracks: usize, buses: usize) -> Vec<Mapping> {
    let mut out: Vec<Mapping> = mappings
        .iter()
        .filter(|m| m.parameter < MAX_PARAMETERS)
        .filter(|m| m.target.track().is_none_or(|t| (t as usize) < tracks))
        .filter(|m| m.target.bus().is_none_or(|b| (1..=buses).contains(&(b as usize))))
        .filter_map(|m| {
            let mut curve: Vec<(f32, f32)> = m.curve.iter().take(MAX_CURVE_POINTS).map(|p| (unit(p.x), unit(p.y))).collect();
            curve.sort_by(|a, b| a.0.total_cmp(&b.0));
            curve.reverse();
            curve.dedup_by(|a, b| a.0 == b.0);
            curve.reverse();
            (!curve.is_empty()).then_some(Mapping { parameter: m.parameter, target: m.target, curve })
        })
        .take(MAX_MAPPINGS)
        .collect();
    out.sort_by_key(|m| m.target.key());
    out
}

/// Sections as the sequencer needs them: valid spans only, sorted, not
/// overlapping, and jumps only to ticks inside the song's sections.
fn compile_sections(spans: &[SectionSpan]) -> Vec<SectionSpan> {
    let mut out: Vec<SectionSpan> = spans.iter().copied().filter(|s| s.end > s.start).take(MAX_SECTIONS).collect();
    out.sort_by_key(|s| s.start);
    out.dedup_by(|b, a| b.start < a.end);
    let starts: Vec<u64> = out.iter().map(|s| s.start).collect();
    for s in &mut out {
        s.next = s.next.filter(|to| starts.contains(to));
    }
    out
}

