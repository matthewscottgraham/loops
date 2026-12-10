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

export interface PlaybackTrack {
  channel: number;
  program: number;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  notes: PlaybackNote[];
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
  | { state: "ready"; sampleRate: number; device: string }
  | { state: "error"; message: string };

export interface TransportEvent {
  playing: boolean;
  tick: number;
}
