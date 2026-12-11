// Piano roll view state and note commands, shared by the roll, keyboard
// shortcuts and the native menu.

import { create } from "zustand";
import { coarsePointer } from "../compact";
import { makeUnique } from "../model/clips";
import {
  copyNotes,
  copyNotesToClipboard,
  deleteNotes,
  duplicateNotes,
  moveNotes,
  pasteNotes,
  quantizeNotes,
  rollGridTicks,
  setPatternLength,
  type NoteClipboard,
  type RollGrid,
} from "../model/notes";
import type { ArpPattern, ChordNote } from "../model/chords";
import type { Key } from "../model/scales";
import { humanizeNotes, strumNotes, transposeInScale } from "../model/groove";
import { keyAt, keyStartAt, setKeyAt } from "../model/keys";
import { addChordPart, chordPartNotes, chordPartToNotes, deleteChordParts, duplicateChordParts, loopKeyAt, updateChordPart } from "../model/chordParts";
import { bpmAt } from "../model/time";
import { newId, type ChordFavourite, type ChordPart, type Clip, type Pattern, type Project, type Track } from "../model/types";
import { useProject } from "./project";
import { auditionDisplayTick, stopAudition, useTransport } from "./transport";
import { selectClips, setFocus } from "./view";

export const MIN_ROLL_PX_PER_QUARTER = 12;
export const MAX_ROLL_PX_PER_QUARTER = 600;
export const MIN_ROW = 6;
export const MAX_ROW = 28;

export type RollTool = "pan" | "select" | "draw";
/** A finger pans by default, as in the arrangement; a mouse has the wheel for that. */
const DEFAULT_ROLL_TOOL: RollTool = coarsePointer ? "pan" : "select";

interface RollState {
  /** Clip open in the editor (its pattern is what gets edited). */
  clipId: string | null;
  grid: RollGrid;
  pxPerQuarter: number;
  rowHeight: number;
  selectedNoteIds: string[];
  /**
   * What a press on empty space does: pan scrolls the roll (as in the
   * arrangement), select draws a selection box, draw adds a note.
   */
  tool: RollTool;
  scaleSnap: boolean;
  /** Length and velocity for new notes: the last ones you set. */
  noteLength: number;
  velocity: number;
  /** Paste position, in pattern ticks (set by clicking the roll's ruler or grid). */
  insertTick: number;
  height: number;
  /** The tool card open beside the tool shelf, if any. */
  card: RollCard | null;
  /** Chord tool settings (kept between uses). */
  chord: ChordSettings;
  /** Quantize swing: the share of each pair of grid steps the first takes (0.5 = straight). */
  swing: number;
  groove: GrooveSettings;
  /** Draw other tracks' notes faintly behind this loop's. */
  showOtherTracks: boolean;
  /** Drum tracks: a step grid (one row per sound) or the full roll. */
  drumView: "steps" | "roll";
  /** Drum sounds added to the step grid by hand (MIDI notes). */
  extraDrumRows: number[];
  /** Instrument tracks: the notes, or the chord part (chords and their rhythm). */
  chordView: "notes" | "chords";
  /** Chords selected in the Chords view. */
  selectedChordIds: string[];
}

export interface GrooveSettings {
  /** Humanize: largest timing change, in milliseconds. */
  timingMs: number;
  /** Humanize: largest velocity change. */
  velocity: number;
  /** Strum: gap between notes, in milliseconds. */
  strumMs: number;
  strumDirection: "up" | "down";
}

export interface ChordSettings {
  mode: "chord" | "arp";
  root: number;
  typeId: string;
  octave: number;
  inversion: number;
  /** Use seventh chords for the key's degree buttons (and the Chords view's key chords). */
  sevenths: boolean;
  /** The Chords view's chord, as a scale degree (0 = I): its notes come from the key. */
  degree: number;
  /** −1 flat, +1 sharp: a degree off the scale (♭VII). */
  shift: number;
  /** Null: the key's own chord on the degree. */
  quality: string | null;
  /** Length of what's added, in beats of the current time signature (or bars when negative). */
  length: ChordLength;
  pattern: ArpPattern;
  rate: RollGrid;
  range: number;
}

export const CHORD_LENGTHS = { beat: "1 beat", "2beats": "2 beats", bar: "1 bar", "2bars": "2 bars", "4bars": "4 bars" } as const;
export type ChordLength = keyof typeof CHORD_LENGTHS;

export const useRoll = create<RollState>()(() => ({
  clipId: null,
  grid: "1/16",
  pxPerQuarter: 96,
  rowHeight: coarsePointer ? 18 : 12, // taller rows for fingers
  selectedNoteIds: [],
  tool: DEFAULT_ROLL_TOOL,
  scaleSnap: false,
  noteLength: 240,
  velocity: 100,
  insertTick: 0,
  height: 340,
  card: null,
  chord: { mode: "chord", root: 0, typeId: "maj", octave: 4, inversion: 0, sevenths: false, degree: 0, shift: 0, quality: null, length: "bar", pattern: "up", rate: "1/16", range: 1 },
  swing: 0.5,
  groove: { timingMs: 12, velocity: 12, strumMs: 25, strumDirection: "up" },
  showOtherTracks: true,
  drumView: "steps",
  extraDrumRows: [],
  chordView: "notes",
  selectedChordIds: [],
}));

export type RollCard = "chord" | "quantize" | "key" | "groove";
/** Opens a tool card, or closes it if it's already open. */
export const toggleCard = (card: RollCard) => set((s) => ({ card: s.card === card ? null : card }));
export const closeCard = () => set({ card: null });
export const setChord = (c: Partial<ChordSettings>) => set((s) => ({ chord: { ...s.chord, ...c } }));
export const setGroove = (g: Partial<GrooveSettings>) => set((s) => ({ groove: { ...s.groove, ...g } }));
export const setSwing = (swing: number) => set({ swing });
export const toggleOtherTracks = () => set((s) => ({ showOtherTracks: !s.showOtherTracks }));
export const setDrumView = (drumView: RollState["drumView"]) => set({ drumView, selectedNoteIds: [] });
export const addDrumRow = (pitch: number) => set((s) => ({ extraDrumRows: s.extraDrumRows.includes(pitch) ? s.extraDrumRows : [...s.extraDrumRows, pitch] }));

const set = useRoll.setState;
const get = useRoll.getState;

export function openRoll(clipId: string) {
  if (get().clipId !== clipId) {
    if (useTransport.getState().auditionClipId) stopAudition();
    // A loop that's only chords opens in the Chords view; one that's only notes, in Notes.
    const p = useProject.getState().project;
    const pat = p.patterns[p.clips.find((c) => c.id === clipId)?.patternId ?? ""];
    const chordView = !pat ? get().chordView : pat.chords?.length && !pat.notes.length ? "chords" : pat.notes.length && !pat.chords?.length ? "notes" : get().chordView;
    set((s) => ({
      clipId,
      selectedNoteIds: [],
      selectedChordIds: [],
      insertTick: 0,
      chordView,
      card: chordView === "chords" ? "chord" : s.chordView === "chords" && s.card === "chord" ? null : s.card,
    }));
  }
  selectClips([clipId]);
  setFocus("roll");
}

export function closeRoll() {
  if (useTransport.getState().auditionClipId) stopAudition();
  set({ clipId: null, selectedNoteIds: [] });
  setFocus("timeline");
}

export const selectNotes = (ids: string[]) => set({ selectedNoteIds: ids });
export const selectChords = (ids: string[]) => set({ selectedChordIds: ids });
/** Switch between the notes and the chord part; the Chords view opens the Chord tool beside it. */
export const setChordView = (chordView: RollState["chordView"]) =>
  set((s) => ({ chordView, selectedNoteIds: [], selectedChordIds: [], card: chordView === "chords" ? "chord" : s.card === "chord" ? null : s.card }));
/** The Chords view is showing (instrument tracks only). */
export const chordViewActive = () => {
  const t = rollTarget();
  return !!t && !t.track.isDrum && get().chordView === "chords";
};
export const setGrid = (grid: RollGrid) => set({ grid });
export const toggleDrawMode = () => set((s) => ({ tool: s.tool === "draw" ? DEFAULT_ROLL_TOOL : "draw" }));
export const setRollTool = (tool: RollTool) => set({ tool });
export const toggleScaleSnap = () => set((s) => ({ scaleSnap: !s.scaleSnap }));
export const setRollHeight = (height: number) => set({ height: Math.max(160, Math.min(window.innerHeight - 160, height)) });

export function zoomRollX(factor: number) {
  set((s) => ({ pxPerQuarter: Math.min(MAX_ROLL_PX_PER_QUARTER, Math.max(MIN_ROLL_PX_PER_QUARTER, s.pxPerQuarter * factor)) }));
}
export function setRollZoom(pxPerQuarter: number) {
  set({ pxPerQuarter: Math.min(MAX_ROLL_PX_PER_QUARTER, Math.max(MIN_ROLL_PX_PER_QUARTER, pxPerQuarter)) });
}
export function zoomRollY(delta: number) {
  set((s) => ({ rowHeight: Math.min(MAX_ROW, Math.max(MIN_ROW, s.rowHeight + delta)) }));
}

export interface RollTarget {
  project: Project;
  clip: Clip;
  pattern: Pattern;
  track: Track;
}

/** The clip being edited, with its pattern and track, or null if it's gone. */
export function rollTarget(project = useProject.getState().project, clipId = get().clipId): RollTarget | null {
  const clip = clipId ? project.clips.find((c) => c.id === clipId) : undefined;
  const pattern = clip && project.patterns[clip.patternId];
  const track = clip && project.tracks.find((t) => t.id === clip.trackId);
  return clip && pattern && track ? { project, clip, pattern, track } : null;
}

/** Where the audition, or the song playhead inside this clip, is in pattern ticks. */
export function playheadInPattern(t: RollTarget): number | null {
  const tr = useTransport.getState();
  if (tr.auditionClipId === t.clip.id) return auditionDisplayTick();
  if (!tr.playing) return null;
  const tick = tr.displayTick;
  const { clip, pattern } = t;
  if (tick < clip.startTick || tick >= clip.startTick + clip.lengthTicks || pattern.lengthTicks <= 0) return null;
  return (tick - clip.startTick + clip.offsetTicks) % pattern.lengthTicks;
}

export const gridTicksNow = () => rollGridTicks(useProject.getState().project.ppq, get().grid);

/** Selected note ids that still exist in the edited pattern. */
export function selectedNotes(): string[] {
  const t = rollTarget();
  if (!t) return [];
  const ids = new Set(t.pattern.notes.map((n) => n.id));
  return get().selectedNoteIds.filter((id) => ids.has(id));
}

let clipboard: NoteClipboard | null = null;

const editPattern = (label: string, fn: (d: Project, patternId: string) => void, coalesceKey?: string) => {
  const t = rollTarget();
  if (!t) return false;
  useProject.getState().edit(label, (d) => fn(d, t.pattern.id), coalesceKey ? { coalesceKey } : undefined);
  return true;
};

const freshIds = (n: number) => Array.from({ length: n }, () => newId("note"));

/** Selected notes, or every note in the loop when none are selected. */
function targetNotes(): string[] {
  const sel = selectedNotes();
  return sel.length ? sel : (rollTarget()?.pattern.notes.map((n) => n.id) ?? []);
}

/** Swing only makes sense on straight grids. */
export const sameChord = (a: ChordFavourite, b: ChordFavourite) => a.root === b.root && a.typeId === b.typeId && a.inversion === b.inversion;

export const swingApplies = (grid: RollGrid) => grid !== "off" && !grid.endsWith("T");

/** Milliseconds to ticks at the tempo where the clip starts. */
function msToTicks(t: RollTarget, ms: number): number {
  const bpm = bpmAt(t.project.tempoMap, t.clip.startTick);
  return Math.round((ms / 1000) * (bpm / 60) * t.project.ppq);
}

/** What a chord part is, apart from where it sits. */
export type ChordPartFields = Omit<ChordPart, "id" | "startTick" | "lengthTicks">;

/** The Chord tool's chord as a chord part. */
export const partFields = (c: ChordSettings): ChordPartFields => ({
  degree: c.degree,
  shift: c.shift,
  quality: c.quality,
  seventh: c.sevenths,
  inversion: c.inversion,
  octave: c.octave,
});

/** Chord part edits for the Chords view (model/chordParts.ts). */
export const chordEdits = {
  /**
   * Add a chord at `at` (pattern ticks) and move the insert marker past it.
   * Nothing stays selected, so the Chord tool is ready for the next chord
   * rather than changing this one.
   */
  add(chord: ChordPartFields, at: number, lengthTicks: number, label: string) {
    const t = rollTarget();
    if (!t) return;
    const id = newId("chord");
    editPattern(label, (d, pid) => addChordPart(d, pid, { id, ...chord, startTick: at, lengthTicks }));
    const next = at + Math.round(lengthTicks);
    set({ selectedChordIds: [], insertTick: next >= t.pattern.lengthTicks ? 0 : next });
  },
  selected(): string[] {
    const t = rollTarget();
    const ids = new Set((t?.pattern.chords ?? []).map((c) => c.id));
    return get().selectedChordIds.filter((id) => ids.has(id));
  },
  deleteSelected() {
    const ids = chordEdits.selected();
    if (!ids.length) return false;
    editPattern(ids.length > 1 ? "Delete chords" : "Delete chord", (d, pid) => deleteChordParts(d, pid, ids));
    set({ selectedChordIds: [] });
    return true;
  },
  duplicateSelected() {
    const ids = chordEdits.selected();
    if (!ids.length) return;
    const created = ids.map(() => newId("chord"));
    editPattern(ids.length > 1 ? "Duplicate chords" : "Duplicate chord", (d, pid) => duplicateChordParts(d, pid, ids, created));
    set({ selectedChordIds: created });
  },
  selectAll() {
    set({ selectedChordIds: (rollTarget()?.pattern.chords ?? []).map((c) => c.id) });
  },
  /** Change the selected chords (degree, type, voicing) from the Chord tool. */
  updateSelected(patch: Partial<ChordPartFields>) {
    const ids = chordEdits.selected();
    if (!ids.length) return;
    editPattern("Change chord", (d, pid) => ids.forEach((id) => updateChordPart(d, pid, id, patch)), `chord:${ids.join(",")}`);
  },
  /** Write the chord part out as ordinary notes (for editing note by note). */
  toNotes() {
    const t = rollTarget();
    if (!t?.pattern.chords?.length) return;
    // Written out in the key where this clip plays.
    const keyFor = loopKeyAt(t.project, t.clip.startTick);
    const n = chordPartNotes(t.pattern, keyFor).length;
    editPattern("Chords to notes", (d, pid) => chordPartToNotes(d, pid, freshIds(n), keyFor));
    set({ selectedChordIds: [], chordView: "notes" });
  },
};

export const noteEdits = {
  deleteSelected() {
    if (chordViewActive()) return chordEdits.deleteSelected();
    const ids = selectedNotes();
    if (!ids.length) return false;
    editPattern(ids.length > 1 ? "Delete notes" : "Delete note", (d, pid) => deleteNotes(d, pid, ids));
    selectNotes([]);
    return true;
  },

  selectAll() {
    if (chordViewActive()) return chordEdits.selectAll();
    const t = rollTarget();
    if (t) selectNotes(t.pattern.notes.map((n) => n.id));
  },

  copy() {
    const t = rollTarget();
    const data = t && copyNotesToClipboard(t.project, t.pattern.id, selectedNotes());
    if (!data) return false;
    clipboard = data;
    return true;
  },

  cut() {
    if (!noteEdits.copy()) return false;
    editPattern("Cut notes", (d, pid) => deleteNotes(d, pid, selectedNotes()));
    selectNotes([]);
    return true;
  },

  hasClipboard: () => clipboard !== null,

  paste() {
    const data = clipboard;
    if (!data || !rollTarget()) return false;
    const created = freshIds(data.notes.length);
    editPattern("Paste notes", (d, pid) => void pasteNotes(d, pid, data, get().insertTick, created));
    selectNotes(created);
    return true;
  },

  duplicate() {
    if (chordViewActive()) return chordEdits.duplicateSelected();
    const ids = selectedNotes();
    if (!ids.length) return;
    const created = freshIds(ids.length);
    editPattern("Duplicate notes", (d, pid) => void duplicateNotes(d, pid, ids, gridTicksNow(), created));
    selectNotes(created);
  },

  /** Q: snap starts to the grid (with swing, if set). With `lengths`, lengths too. Acts on all notes if none are selected. */
  quantize(lengths = false) {
    const t = rollTarget();
    if (!t) return;
    const grid = gridTicksNow();
    if (grid <= 1) return;
    const swing = swingApplies(get().grid) ? get().swing : 0.5;
    editPattern(lengths ? "Quantize starts and lengths" : "Quantize", (d, pid) => quantizeNotes(d, pid, targetNotes(), grid, { lengths, swing }));
  },

  /** Loosen timing and velocity by up to the Groove card's amounts. */
  humanize() {
    const t = rollTarget();
    if (!t) return;
    const { timingMs, velocity } = get().groove;
    const timingTicks = msToTicks(t, timingMs);
    editPattern("Humanize", (d, pid) => humanizeNotes(d, pid, targetNotes(), { timingTicks, velocity }));
  },

  /** Spread chords (notes starting together) by the Groove card's gap. */
  strum() {
    const t = rollTarget();
    if (!t) return;
    const { strumMs, strumDirection } = get().groove;
    editPattern(strumDirection === "up" ? "Strum up" : "Strum down", (d, pid) => strumNotes(d, pid, targetNotes(), msToTicks(t, strumMs), strumDirection));
  },

  /** ⌥↑ / ⌥↓: move selected notes by steps of the key's scale. False if there's no key or selection. */
  scaleStep(steps: number) {
    const t = rollTarget();
    const ids = selectedNotes();
    const key = t && keyAt(t.project, t.clip.startTick);
    if (!t || !key || !ids.length || t.track.isDrum) return false;
    editPattern("Transpose in key", (d, pid) => transposeInScale(d, pid, ids, steps, key), `scale:${ids.join(",")}`);
    return true;
  },

  /** Arrow keys: semitones / grid steps. Repeated presses merge into one undo step. */
  nudge(dTick: number, dPitch: number) {
    const ids = selectedNotes();
    if (!ids.length) return;
    editPattern(dPitch ? "Transpose" : "Nudge", (d, pid) => moveNotes(d, pid, ids, dTick, dPitch), `nudge:${ids.join(",")}`);
  },

  copyTo(ids: string[], dTick: number, dPitch: number) {
    const created = freshIds(ids.length);
    editPattern("Copy notes", (d, pid) => void copyNotes(d, pid, ids, dTick, dPitch, created));
    selectNotes(created);
  },

  setLength(lengthTicks: number) {
    editPattern("Change loop length", (d, pid) => setPatternLength(d, pid, lengthTicks));
  },

  makeUnique() {
    const t = rollTarget();
    if (!t) return;
    useProject.getState().edit("Make unique", (d) => makeUnique(d, [t.clip.id]));
  },

  /**
   * Add chord or arpeggio notes at the insert marker (or `atTick`, where one
   * was dropped), select them, and move the marker past them (back to the
   * start once it reaches the end of the loop).
   */
  insertChord(notes: ChordNote[], lengthTicks: number, label: string, atTick?: number) {
    const t = rollTarget();
    if (!notes.length || !t) return;
    const created = freshIds(notes.length);
    const at = atTick ?? get().insertTick;
    editPattern(label, (d, pid) => void pasteNotes(d, pid, { notes }, at, created));
    const next = at + Math.round(lengthTicks);
    set({ selectedNoteIds: created, insertTick: next >= t.pattern.lengthTicks ? 0 : next });
  },

  /** Pin a chord to the Chord tool for this song, or unpin it if it's pinned. */
  togglePinnedChord(f: ChordFavourite) {
    const pinned = (useProject.getState().project.chordFavourites ?? []).some((x) => sameChord(x, f));
    useProject.getState().edit(pinned ? "Unpin chord" : "Pin chord", (d) => {
      const list = d.chordFavourites ?? [];
      d.chordFavourites = pinned ? list.filter((x) => !sameChord(x, f)) : [...list, { root: f.root, typeId: f.typeId, inversion: f.inversion }];
    });
  },

  /** Change the key in effect where the edited clip starts (the song's key, or the key change before it). */
  setKey(key: Key | null) {
    const t = rollTarget();
    const at = t ? keyStartAt(t.project, t.clip.startTick) : 0;
    useProject.getState().edit("Change key", (d) => setKeyAt(d, at, key));
  },
};
