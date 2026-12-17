// Wire types shared with the Rust engine (crates/loops-engine/src/model.rs).

export interface TempoPoint {
  tick: number;
  bpm: number;
}

/** A time signature from `tick` on (for the metronome). */
export interface MeterPoint {
  tick: number;
  num: number;
  den: number;
}

export interface LoopRegion {
  startTick: number;
  endTick: number;
}

export interface PlaybackNote {
  tick: number;
  duration: number;
  pitch: number;
  velocity: number;
}

export interface TrackMix {
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  reverb: number;
  chorus: number;
}

/** A MIDI controller change from an automation lane. */
export interface PlaybackControl {
  tick: number;
  controller: number;
  value: number;
}

export interface PlaybackTrack extends TrackMix {
  channel: number;
  program: number;
  notes: PlaybackNote[];
  /** Automation, sorted by tick. Absent or empty when the track has none. */
  controls?: PlaybackControl[];
}

/** A master filter change from an automation lane: a 0–1 lane value. */
export interface MasterControl {
  tick: number;
  param: "lowpass" | "highpass";
  value: number;
}

/** Mixer-only update, index-aligned with the last PlaybackModel's tracks. */
export interface MixerModel {
  masterVolume: number;
  tracks: TrackMix[];
}

/** A SoundFont preset; bank 128 holds drum kits. */
export interface PresetInfo {
  bank: number;
  program: number;
  name: string;
}

export interface PlaybackModel {
  ppq: number;
  tempoMap: TempoPoint[];
  meterMap: MeterPoint[];
  loopRegion: LoopRegion | null;
  endTick: number;
  masterVolume: number;
  tracks: PlaybackTrack[];
  /** Leave the metronome out even when it's on (instrument previews). Absent: false. */
  noClicks?: boolean;
  /** Master filter automation, sorted by tick. Absent or empty: both filters off. */
  masterControls?: MasterControl[];
  /** Each parameter's value now (0–1), by index. Absent: none. */
  parameterValues?: number[];
  /** What the parameters move, by parameter index and track index. Absent: nothing. */
  mappings?: EngineMapping[];
  /** The song's sections, sorted, and where each goes at its end (`next`: a tick to jump to). Absent: none. */
  sections?: SectionSpan[];
}

export interface SectionSpan {
  start: number;
  end: number;
  next?: number;
}

export interface EngineMapping {
  parameter: number;
  target: { kind: "trackVolume" | "trackReverb" | "trackChorus"; track: number } | { kind: "masterVolume" | "masterLowpass" | "masterHighpass" | "tempo" };
  curve: { x: number; y: number }[];
}

/** When a jump happens: straight away, at the next beat or bar, or when the section playing ends. */
export type JumpWhen = "now" | "beat" | "bar" | "sectionEnd";

export type EngineStatus =
  | { state: "loading" }
  | { state: "ready"; sampleRate: number; device: string; soundfont: string }
  | { state: "error"; message: string };

export interface TransportEvent {
  playing: boolean;
  tick: number;
  /** Looping a single clip for the piano roll (the song is stopped meanwhile). */
  auditioning: boolean;
  auditionTick: number;
  /** Peak output level (linear) since the previous event. */
  peak: number;
  /** Count-in beats still to play, counting the one sounding now (0 when not counting in). */
  countIn: number;
  /** A requested jump waiting to happen: [at tick, to tick]. Absent or null: none. */
  pendingJump?: [number, number] | null;
  /** The number of the song playing (see setPlaybackModel); `tick` is in it. */
  song: number;
  /** The number of a song waiting to start: pendingJump then says when, and where in that song. */
  pendingSong?: number | null;
  /** The song's tempo at `tick`, with the parameters driving it. */
  bpm: number;
  /** Whether a stinger is waiting or playing. Absent or null: neither. */
  stinger?: "waiting" | "playing" | null;
}

/** Remembered between launches; changed live. */
export interface MetronomeSettings {
  /** Click on every beat while playing. */
  enabled: boolean;
  /** Click level, 0–1 (not affected by the master volume). */
  volume: number;
  /** Bars counted in before playback starts, 0–2 (clicks even when not enabled). */
  countInBars: number;
}
