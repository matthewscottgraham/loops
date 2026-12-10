// Project data model (see DESIGN.md §3). All times are in ticks at PPQ 960.

export const PPQ = 960;

export type Id = string;

export interface TempoChange {
  tick: number;
  bpm: number;
}

/** Time signature taking effect at the start of `bar` (0-based). */
export interface MeterChange {
  bar: number;
  num: number;
  den: number;
}

export interface Note {
  id: Id;
  pitch: number;
  /** Relative to the pattern start. */
  startTick: number;
  durationTicks: number;
  velocity: number;
}

/** A loop. Clips that share a pattern are linked instances. */
export interface Pattern {
  id: Id;
  name: string;
  lengthTicks: number;
  notes: Note[];
}

export interface Clip {
  id: Id;
  trackId: Id;
  patternId: Id;
  startTick: number;
  /** May exceed the pattern length: the pattern repeats to fill it. */
  lengthTicks: number;
  /** Where inside the pattern playback starts. */
  offsetTicks: number;
}

export interface Track {
  id: Id;
  name: string;
  color: string;
  /** GM program 0-127 (kit number on drum tracks). */
  program: number;
  isDrum: boolean;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
}

export interface LoopRegionState {
  startTick: number;
  endTick: number;
  enabled: boolean;
}

export interface Project {
  version: 1;
  ppq: number;
  name: string;
  tempoMap: TempoChange[];
  meterMap: MeterChange[];
  master: { volume: number };
  tracks: Track[];
  patterns: Record<Id, Pattern>;
  clips: Clip[];
  loopRegion: LoopRegionState | null;
  key: { root: number; scale: string } | null;
}

let counter = 0;
export function newId(prefix = "id"): Id {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}
