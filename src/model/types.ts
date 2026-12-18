// Project data model (see DESIGN.md §3). All times are in ticks at PPQ 960.

import type { DegreeChord } from "./chords";
import type { Key } from "./scales";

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

/** A chord in a loop's chord part (the Chords view), in pattern ticks. */
/**
 * A chord in a loop's chord part, written as a scale degree (I, IV, vi…):
 * its notes come from the key where it plays (model/chords.ts DegreeChord).
 */
export interface ChordPart extends DegreeChord {
  id: Id;
  startTick: number;
  lengthTicks: number;
  inversion: number;
  /** Octave of the root (4 is middle C's). */
  octave: number;
}

/** How a loop's chords are played: hits (pattern ticks) and a style. */
export interface ChordRhythm {
  hits: { tick: number; velocity: number }[];
  style: "block" | "arp";
  arpPattern: "up" | "down" | "upDown" | "downUp";
  arpRange: number;
}

/** A loop. Clips that share a pattern are linked instances. */
export interface Pattern {
  id: Id;
  name: string;
  lengthTicks: number;
  notes: Note[];
  /**
   * The key the notes are written in, so each is also a scale degree: played
   * in another key, they move to the same degrees there (model/loopKeys.ts).
   * Absent: they play as written (drum loops, or no key yet).
   */
  key?: Key;
  /** The chord part (model/chordParts.ts); its notes are made at playback. */
  chords?: ChordPart[];
  chordRhythm?: ChordRhythm;
  /** Imported from another song of the project: "Update from source" pulls in its changes (model/songs.ts). */
  source?: LoopSource;
}

/** Where an imported loop came from, and what it was then. */
export interface LoopSource {
  songId: Id;
  patternId: Id;
  /** The source loop's fingerprint when copied or last updated (loopHash); a different one now means it changed. */
  hash: string;
}

export interface Clip {
  id: Id;
  trackId: Id;
  patternId: Id;
  startTick: number;
  /** At most what the pattern has after `offsetTicks`: clips don't repeat their loop. */
  lengthTicks: number;
  /** Where inside the pattern playback starts. */
  offsetTicks: number;
  /** Semitones this copy plays above (or below) its loop, ±MAX_TRANSPOSE; absent is 0. Ignored on drum tracks. */
  transpose?: number;
  /** A muted copy is left out of playback and export (an audition still plays it). */
  muted?: boolean;
}

/** Furthest a clip can be transposed, in semitones either way. */
export const MAX_TRANSPOSE = 24;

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
  /** Reverb send, 0-1 (MIDI CC91). */
  reverb: number;
  /** Chorus send, 0-1 (MIDI CC93). */
  chorus: number;
  /** Lanes that change values over the song (model/automation.ts). Absent when there are none. */
  automation?: Automation;
  /** The bus it plays on (one of the song's `buses`). Absent: none, straight to the master. Drum tracks share one. */
  busId?: Id;
}

/** What an automation lane changes: a track's mixer values, or the master's filters and echo send. */
export type AutoParam = "volume" | "pan" | "reverb" | "chorus" | "vibrato" | "lowpass" | "highpass" | "echo";

/** An owner's automation lanes, by parameter. */
export type Automation = Partial<Record<AutoParam, AutoPoint[]>>;

/** The master: the whole mix's volume, and lanes for its filters and echo. */
export interface Master {
  volume: number;
  /** Low-pass, high-pass and echo lanes. Absent when there are none (all off). */
  automation?: Automation;
  /** The echo's timing. Absent: the default (ECHO_DEFAULT). */
  echo?: EchoSettings;
}

/** How long each echo waits, in quarter notes (it follows the tempo), and how much of each comes back (0–0.9). */
export interface EchoSettings {
  quarters: number;
  feedback: number;
}

/** A bus: the tracks on it play through its own volume, filters and echo, then the master's. Each is a synth of its own. */
export interface Bus extends Master {
  id: Id;
  name: string;
}

/** Most buses a song can have (as the engine's model.rs). */
export const MAX_BUSES = 3;

export const ECHO_DEFAULT: EchoSettings = { quarters: 0.75, feedback: 0.4 };
/** What the engine accepts (as model.rs). */
export const ECHO_LIMITS = { minQuarters: 0.125, maxQuarters: 4, maxFeedback: 0.9 };

/** Has automation lanes: a track, or the master. */
export type LaneOwner = Track | Master;

/** Stands for the master where lanes are keyed by owner (view.lanes, the automation selection). */
export const MASTER_ID = "master";

/** A point on an automation lane: a value (0–1) at a song tick. */
export interface AutoPoint {
  tick: number;
  value: number;
  /** Hold this value until the next point instead of ramping to it. */
  step?: boolean;
  /**
   * Bend of the segment to the next point, −1 to 1 (missing: straight).
   * Positive starts slowly (ease in), negative starts quickly (ease out).
   */
  curve?: number;
}

/** New tracks' reverb send: about the synth's own default (CC91 = 40). */
export const DEFAULT_REVERB = 0.3;

/** A named part of the song (Intro, Verse…) from `tick` to the next section or the song's end. */
export interface Section {
  id: Id;
  /** Always on a bar line. */
  tick: number;
  name: string;
  /** What happens when it ends. Absent: the song carries on. */
  end?: SectionEnd;
}

/** A section's end: play it again (until told otherwise), or go to another section. */
export type SectionEnd = { kind: "loop" } | { kind: "goTo"; sectionId: Id };

/** A change of key at the start of a bar (the Key lane). */
export interface KeyChange {
  /** Always on a bar line, after the song's start. */
  tick: number;
  root: number;
  scale: string;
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
  master: Master;
  tracks: Track[];
  /** At most MAX_BUSES. Absent: none. */
  buses?: Bus[];
  patterns: Record<Id, Pattern>;
  clips: Clip[];
  loopRegion: LoopRegionState | null;
  /** The song's key from the start (later changes are in keyChanges). */
  key: { root: number; scale: string } | null;
  /** Sorted by tick. Missing in older files. */
  keyChanges?: KeyChange[];
  /** Sorted by tick. */
  sections: Section[];
  /** What the project's parameters move in this song. Absent: nothing. */
  paramMappings?: ParamMapping[];
  /** Played as a stinger: the tick that lands on the beat or bar asked for. Absent: its start. */
  hitTick?: number;
  /** Played as a stinger: keep this song's tempo rather than follow the music's. */
  keepsTempo?: boolean;
  /** How the project was left on screen: saved with it, but not undo steps. */
  view?: ProjectView;
  /** The drum sounds every drum loop's step grid shows (MIDI notes; model/drumKit.ts). Absent: the rock kit. */
  drumSounds?: number[];
}

/** One song of a project: its own tracks, loops, clips, tempo, key and undo history. */
export interface Song {
  id: Id;
  name: string;
  project: Project;
}

/**
 * What a .loops file holds (format 7 on): the songs, and which one was
 * being edited. The editing code works on one song at a time, as a `Project`.
 */
export interface LoopsDocument {
  songs: Song[];
  activeSongId: Id;
  /** Named 0–1 values a game sets, shared by every song. Absent: none. */
  parameters?: Parameter[];
  /** Named triggers a game fires, each running its actions. Absent: none. */
  signals?: Signal[];
}

/** A named trigger (Combat starts, Player died…) a game fires; it runs its actions in order. */
export interface Signal {
  id: Id;
  name: string;
  actions: SignalAction[];
}

/** When a jump happens: straight away, at the next beat or bar, or when the section playing ends. */
export type JumpTiming = "now" | "beat" | "bar" | "sectionEnd";

export type SignalAction =
  /** Play a song from its start, crossing over from the one playing in `fade` seconds (absent: a cut). */
  | { kind: "playSong"; songId: Id; when: JumpTiming; fade?: number }
  /** Go to a section, of this song or another, crossing over in `fade` seconds (absent: a cut). */
  | { kind: "goToSection"; songId: Id; sectionId: Id; when: JumpTiming; fade?: number }
  /** Play a song once over the music, its hit point landing at `when`, with the music at `duckTo` (0–1) of its level. */
  | { kind: "stinger"; songId: Id; when: JumpTiming; duckTo: number }
  /** Glide a parameter to a value over some seconds (absent: the short default). */
  | { kind: "setParameter"; parameterId: Id; value: number; seconds?: number }
  /** Stop, after fading out over `fade` seconds (absent: at once). */
  | { kind: "stop"; fade?: number };

/** A named control (Intensity, Danger…) a game sets from 0 to 1. */
export interface Parameter {
  id: Id;
  name: string;
  /** Where it starts, 0–1. */
  default: number;
}

/** What a parameter can move. Volume and sends: a share of the level as set (1 = as set). Filters: the filter's position, as in a filter lane. Tempo: half (0) through as set (0.5) to double (1). */
export type ParamTarget =
  | { kind: "trackVolume" | "trackReverb" | "trackChorus"; trackId: Id }
  | { kind: MasterParamKind }
  | { kind: BusParamKind; busId: Id };

export type TrackParamKind = "trackVolume" | "trackReverb" | "trackChorus";
export type MasterParamKind = "masterVolume" | "masterLowpass" | "masterHighpass" | "masterEcho" | "tempo";
export type BusParamKind = "busVolume" | "busLowpass" | "busHighpass" | "busEcho";

/** A parameter moving a target along a curve from its value (x) to the target's (y), both 0–1. */
export interface ParamMapping {
  id: Id;
  parameterId: Id;
  target: ParamTarget;
  curve: { x: number; y: number }[];
}

export interface ProjectView {
  /** Automation lanes shown under each track, by track id (the master's under MASTER_ID), in order. */
  lanes?: Record<Id, AutoParam[]>;
  /** Whether moving, copying and pasting clips takes the automation under them (missing: yes). */
  automationFollows?: boolean;
}

let counter = 0;
export function newId(prefix = "id"): Id {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}
