// Piano roll view state and note commands, shared by the roll, keyboard
// shortcuts and the native menu.

import { create } from "zustand";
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
import type { Key } from "../model/scales";
import { newId, type Clip, type Pattern, type Project, type Track } from "../model/types";
import { useProject } from "./project";
import { stopAudition, useTransport } from "./transport";
import { selectClips, setFocus } from "./view";

export const MIN_ROLL_PX_PER_QUARTER = 12;
export const MAX_ROLL_PX_PER_QUARTER = 600;
export const MIN_ROW = 6;
export const MAX_ROW = 28;

interface RollState {
  /** Clip open in the editor (its pattern is what gets edited). */
  clipId: string | null;
  grid: RollGrid;
  pxPerQuarter: number;
  rowHeight: number;
  selectedNoteIds: string[];
  /** Click on empty space draws a note (otherwise it starts a selection box). */
  drawMode: boolean;
  scaleSnap: boolean;
  /** Length and velocity for new notes: the last ones you set. */
  noteLength: number;
  velocity: number;
  /** Paste position, in pattern ticks (set by clicking the roll's ruler or grid). */
  insertTick: number;
  height: number;
}

export const useRoll = create<RollState>()(() => ({
  clipId: null,
  grid: "1/16",
  pxPerQuarter: 96,
  rowHeight: 12,
  selectedNoteIds: [],
  drawMode: false,
  scaleSnap: false,
  noteLength: 240,
  velocity: 100,
  insertTick: 0,
  height: 340,
}));

const set = useRoll.setState;
const get = useRoll.getState;

export function openRoll(clipId: string) {
  if (get().clipId !== clipId) {
    if (useTransport.getState().auditionClipId) stopAudition();
    set({ clipId, selectedNoteIds: [], insertTick: 0 });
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
export const setGrid = (grid: RollGrid) => set({ grid });
export const toggleDrawMode = () => set((s) => ({ drawMode: !s.drawMode }));
export const toggleScaleSnap = () => set((s) => ({ scaleSnap: !s.scaleSnap }));
export const setRollHeight = (height: number) => set({ height: Math.max(160, Math.min(window.innerHeight - 160, height)) });

export function zoomRollX(factor: number) {
  set((s) => ({ pxPerQuarter: Math.min(MAX_ROLL_PX_PER_QUARTER, Math.max(MIN_ROLL_PX_PER_QUARTER, s.pxPerQuarter * factor)) }));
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

export const noteEdits = {
  deleteSelected() {
    const ids = selectedNotes();
    if (!ids.length) return false;
    editPattern(ids.length > 1 ? "Delete notes" : "Delete note", (d, pid) => deleteNotes(d, pid, ids));
    selectNotes([]);
    return true;
  },

  selectAll() {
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

  paste() {
    const data = clipboard;
    if (!data || !rollTarget()) return false;
    const created = freshIds(data.notes.length);
    editPattern("Paste notes", (d, pid) => void pasteNotes(d, pid, data, get().insertTick, created));
    selectNotes(created);
    return true;
  },

  duplicate() {
    const ids = selectedNotes();
    if (!ids.length) return;
    const created = freshIds(ids.length);
    editPattern("Duplicate notes", (d, pid) => void duplicateNotes(d, pid, ids, gridTicksNow(), created));
    selectNotes(created);
  },

  /** Q: snap starts to the grid. With `lengths`, lengths too. Acts on all notes if none are selected. */
  quantize(lengths = false) {
    const t = rollTarget();
    if (!t) return;
    const sel = selectedNotes();
    const ids = sel.length ? sel : t.pattern.notes.map((n) => n.id);
    const grid = gridTicksNow();
    if (grid <= 1) return;
    editPattern(lengths ? "Quantize starts and lengths" : "Quantize", (d, pid) => quantizeNotes(d, pid, ids, grid, { lengths }));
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

  setKey(key: Key | null) {
    useProject.getState().edit("Change key", (d) => {
      d.key = key;
    });
  },
};
