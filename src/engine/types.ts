// Wire types shared with the Rust engine (src-tauri/src/engine/model.rs).

export interface TempoPoint {
  tick: number;
  bpm: number;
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

export interface PlaybackTrack extends TrackMix {
  channel: number;
  program: number;
  notes: PlaybackNote[];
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
  loopRegion: LoopRegion | null;
  endTick: number;
  masterVolume: number;
  tracks: PlaybackTrack[];
}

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
}
