// Piano roll view state and note commands, shared by the roll, keyboard
// shortcuts and the native menu.

import { create } from "zustand";
import { coarsePointer, isCompact } from "../compact";
import { makeUnique, setPatternLength } from "../model/clips";
import {
  copyNotes,
  copyNotesToClipboard,
  deleteNotes,
  duplicateNotes,
  humanizeVelocities,
  moveNotes,
  pasteNotes,
  quantizeNotes,
  rollGridTicks,
  setVelocities,
  clampVelocity,
  type NoteClipboard,
  type RollGrid,
} from "../model/notes";
import type { ArpPattern, ChordNote } from "../model/chords";
import { transposeInScale } from "../model/groove";
import { keyAt } from "../model/keys";
import { keyFromLoop, patternInKey, rehomePattern } from "../model/loopKeys";
import { keyName, type Key } from "../model/scales";
import { addChordPart, chordPartNotes, chordPartToNotes, copyChordParts, deleteChordParts, duplicateChordParts, loopKeyAt, pasteChordParts, updateChordPart, type ChordClipboard } from "../model/chordParts";
import { newId, type ChordPart, type Clip, type Pattern, type Project, type Track } from "../model/types";
import { useProject } from "./project";
import { auditionDisplayTick, stopAudition, useTransport } from "./transport";
import { selectClips, setFocus, useView } from "./view";
import { msg, t } from "../i18n";

export const MIN_ROLL_PX_PER_QUARTER = 12;
export const MAX_ROLL_PX_PER_QUARTER = 600;
/** Left clear after the loop's end when fitting it. */
const FIT_MARGIN_PX = 24;
export const MIN_ROW = 6;
export const MAX_ROW = 28;
/** Tall enough for the sounds' names. */
const MIN_DRUM_ROW = 16;
const MAX_DRUM_ROW = 48;

interface RollState {
  /** Clip open in the editor (its pattern is what gets edited). */
  clipId: string | null;
  grid: RollGrid;
  pxPerQuarter: number;
  rowHeight: number;
  /** The drum steps' row height. */
  drumRowHeight: number;
  selectedNoteIds: string[];
  /**
   * What a press on empty space does: pan scrolls the roll (as in the
   * arrangement), select draws a selection box, draw adds a note.
   */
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
  /** Draw other tracks' notes faintly behind this loop's. */
  showOtherTracks: boolean;
  /** Shade the rows by the key: notes in it lighter, its root tinted, the rest darker. */
  highlightKey: boolean;
  /** The velocity lane under the notes is open (it starts collapsed). */
  showVelocity: boolean;
  /** Instrument tracks: the notes, or the chord part (chords and their rhythm). */
  chordView: "notes" | "chords";
  /** Chords selected in the Chords view. */
  selectedChordIds: string[];
}

export interface ChordSettings {
  mode: "chord" | "arp";
  octave: number;
  inversion: number;
  /** The key's seventh chords rather than its triads. */
  sevenths: boolean;
  /** The chord, as a scale degree (0 = I): its notes come from the key. */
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

/**
 * The Velocity tool's steps, soft to loud: each sets every note it applies to
 * to one velocity, so they all play as hard as each other.
 */
export const VELOCITY_PRESETS = [
  { label: msg("Soft"), value: 48 },
  { label: msg("Regular"), value: 80 },
  { label: msg("Loud"), value: 112 },
] as const;

/** How far either way Humanize moves a velocity. */
export const HUMANIZE_VELOCITY = 10;

export const CHORD_LENGTHS = { beat: msg("1 beat"), "2beats": msg("2 beats"), bar: msg("1 bar"), "2bars": msg("2 bars"), "4bars": msg("4 bars") } as const;
export type ChordLength = keyof typeof CHORD_LENGTHS;

export const useRoll = create<RollState>()(() => ({
  clipId: null,
  grid: "1/16",
  pxPerQuarter: 96,
  rowHeight: coarsePointer ? 18 : 12, // taller rows for fingers
  drumRowHeight: coarsePointer ? 30 : 22,
  selectedNoteIds: [],
  noteLength: 240,
  velocity: 100,
  insertTick: 0,
  height: 340,
  card: null,
  chord: { mode: "chord", octave: 4, inversion: 0, sevenths: false, degree: 0, shift: 0, quality: null, length: "bar", pattern: "up", rate: "1/16", range: 1 },
  showOtherTracks: false,
  highlightKey: true,
  showVelocity: false,
  chordView: "notes",
  selectedChordIds: [],
}));

export type RollCard = "chord" | "velocity";
/** Opens a tool card, or closes it if it's already open. */
/** The Chords view keeps the Chord tool open: it's how chords are added there. */
const cardLocked = (card: RollCard | null) => card === "chord" && chordViewActive();
export const toggleCard = (card: RollCard) => set((s) => ({ card: s.card === card && !cardLocked(card) ? null : card }));
export const closeCard = () => {
  if (!cardLocked(get().card)) set({ card: null });
};
export const setChord = (c: Partial<ChordSettings>) => set((s) => ({ chord: { ...s.chord, ...c } }));
export const toggleOtherTracks = () => set((s) => ({ showOtherTracks: !s.showOtherTracks }));
export const toggleHighlightKey = () => set((s) => ({ highlightKey: !s.highlightKey }));
export const toggleVelocity = () => set((s) => ({ showVelocity: !s.showVelocity }));

const set = useRoll.setState;
const get = useRoll.getState;

/** Point the editor at `clipId`'s loop (no change to what's showing or focused). */
function switchClip(clipId: string) {
  if (get().clipId === clipId) return;
  if (useTransport.getState().auditionClipId) stopAudition();
  // A loop that's only chords opens in the Chords view; one that's only notes, in Notes.
  const p = useProject.getState().project;
  const clip = p.clips.find((c) => c.id === clipId);
  const pat = p.patterns[clip?.patternId ?? ""];
  const chordView = !pat ? get().chordView : pat.chords?.length && !pat.notes.length ? "chords" : pat.notes.length && !pat.chords?.length ? "notes" : get().chordView;
  // Drum loops are edited in the step grid: they have Velocity, but no Chord tool.
  const isDrum = !!p.tracks.find((t) => t.id === clip?.trackId)?.isDrum;
  set((s) => ({
    clipId,
    selectedNoteIds: [],
    selectedChordIds: [],
    insertTick: 0,
    chordView,
    card: isDrum ? (s.card === "chord" ? null : s.card) : chordView === "chords" ? "chord" : s.chordView === "chords" && s.card === "chord" ? null : s.card,
  }));
}

export function openRoll(clipId: string) {
  switchClip(clipId);
  selectClips([clipId]);
  useView.setState({ page: "loop" });
  setFocus("roll");
}

/**
 * Desktop: while the editor is showing, selecting one clip in the sequence
 * shows that clip's loop in it (keyboard focus stays in the sequence). On a
 * phone the editor covers the sequence, so there's nothing to follow.
 * Called from startApp(); returns a function that stops it.
 */
export function initEditorFollowsSelection(): () => void {
  return useView.subscribe((s, prev) => {
    if (s.selectedClipIds === prev.selectedClipIds || s.selectedClipIds.length !== 1) return;
    const [id] = s.selectedClipIds;
    if (isCompact() || !loopShown() || !useProject.getState().project.clips.some((c) => c.id === id)) return;
    switchClip(id);
  });
}

/** Forget the open loop (it was deleted, or another song was opened) and show the sequence. */
export function closeRoll() {
  set({ clipId: null, selectedNoteIds: [] });
  showSequence();
}

/** The view switch's Sequence: hide the editor, keeping the loop open to come back to. */
export function showSequence() {
  if (useTransport.getState().auditionClipId) stopAudition();
  useView.setState({ page: "sequence" });
  setFocus("timeline");
}

/** The view switch's Loop: show the open loop's editor (if a loop is open). */
export function showLoop() {
  if (!get().clipId) return;
  useView.setState({ page: "loop" });
  setFocus("roll");
}

/** The editor is showing a loop. */
export const loopShown = () => useView.getState().page === "loop" && get().clipId !== null;

export const selectNotes = (ids: string[]) => set({ selectedNoteIds: ids });
export const selectChords = (ids: string[]) => set({ selectedChordIds: ids });
/** Switch between the notes and the chord part; the Chords view opens the Chord tool beside it. */
export const setChordView = (chordView: RollState["chordView"]) =>
  set((s) => ({ chordView, selectedNoteIds: [], selectedChordIds: [], card: chordView === "chords" ? "chord" : s.card === "chord" ? null : s.card }));
/** The Chords view is showing (instrument tracks only). */
export const chordViewActive = () => {
  const target = rollTarget();
  return !!target && !target.track.isDrum && get().chordView === "chords";
};
export const setGrid = (grid: RollGrid) => set({ grid });
export const setRollHeight = (height: number) => set({ height: Math.max(160, Math.min(window.innerHeight - 160, height)) });

export function zoomRollX(factor: number) {
  set((s) => ({ pxPerQuarter: Math.min(MAX_ROLL_PX_PER_QUARTER, Math.max(MIN_ROLL_PX_PER_QUARTER, s.pxPerQuarter * factor)) }));
}
export function setRollZoom(pxPerQuarter: number) {
  set({ pxPerQuarter: Math.min(MAX_ROLL_PX_PER_QUARTER, Math.max(MIN_ROLL_PX_PER_QUARTER, pxPerQuarter)) });
}
/** Fit a loop of `lengthTicks` to `width` pixels. */
export const fitRollZoom = (width: number, lengthTicks: number, ppq: number) => setRollZoom((width - FIT_MARGIN_PX) / Math.max(lengthTicks / ppq, 1));
export function zoomRollY(delta: number) {
  set((s) => ({ rowHeight: Math.min(MAX_ROW, Math.max(MIN_ROW, s.rowHeight + delta)) }));
}

export function zoomDrumRows(delta: number) {
  set((s) => ({ drumRowHeight: Math.min(MAX_DRUM_ROW, Math.max(MIN_DRUM_ROW, s.drumRowHeight + delta)) }));
}

export interface RollTarget {
  project: Project;
  clip: Clip;
  pattern: Pattern;
  track: Track;
}

/** The key a melodic clip's loop is shown and edited in: the key where the clip starts (null on drums or with no key). */
const editKey = (project: Project, clip: Clip, track: Track) => (track.isDrum ? null : keyAt(project, clip.startTick));

const viewCache = new WeakMap<Project, Map<string, RollTarget>>();

/**
 * The clip being edited, with its pattern and track, or null if it's gone.
 * The loop's notes are as they sound in this clip's key (model/loopKeys.ts),
 * and so is `project`'s copy of it, so everything the editor draws and hit-tests agrees.
 */
export function rollTarget(project = useProject.getState().project, clipId = get().clipId): RollTarget | null {
  const clip = clipId ? project.clips.find((c) => c.id === clipId) : undefined;
  const stored = clip && project.patterns[clip.patternId];
  const track = clip && project.tracks.find((target) => target.id === clip.trackId);
  if (!clip || !stored || !track) return null;
  const key = editKey(project, clip, track);
  const pattern = key && stored.key ? patternInKey(stored, key) : stored;
  if (pattern === stored) return { project, clip, pattern, track };
  // Same object for the same project, so memos and effects downstream stay put.
  let byClip = viewCache.get(project);
  if (!byClip) viewCache.set(project, (byClip = new Map()));
  const cached = byClip.get(clip.id);
  if (cached) return cached;
  const view: RollTarget = { project: { ...project, patterns: { ...project.patterns, [pattern.id]: pattern } }, clip, pattern, track };
  byClip.set(clip.id, view);
  return view;
}

/**
 * Make an edit to the open loop: first writing its notes in the key shown
 * (no change to how it sounds), so pitches from the editor mean what they show.
 * One undo step. False if no loop is open.
 */
export function editLoop(label: string, fn: (d: Project, patternId: string) => void, opts?: { coalesceKey?: string }): boolean {
  const target = rollTarget();
  if (!target) return false;
  const key = editKey(target.project, target.clip, target.track);
  useProject.getState().edit(
    label,
    (d) => {
      if (key) rehomePattern(d, target.pattern.id, key);
      fn(d, target.pattern.id);
    },
    opts,
  );
  return true;
}

/**
 * Find Key's choice: make `key` the song's key where the open clip plays,
 * labelling the loop's notes as in it (they sound the same). One undo step.
 */
export function applyFoundKey(key: Key): boolean {
  const target = rollTarget();
  if (!target || target.track.isDrum) return false;
  return editLoop(t("Set key to {key}", { key: keyName(key) }), (d, pid) => keyFromLoop(d, pid, target.clip.startTick, key));
}

/** Where the audition, or the song playhead inside this clip, is in pattern ticks. */
export function playheadInPattern(target: RollTarget): number | null {
  const tr = useTransport.getState();
  if (tr.auditionClipId === target.clip.id) return auditionDisplayTick();
  if (!tr.playing) return null;
  const tick = tr.displayTick;
  const { clip, pattern } = target;
  if (tick < clip.startTick || tick >= clip.startTick + clip.lengthTicks || pattern.lengthTicks <= 0) return null;
  return (tick - clip.startTick + clip.offsetTicks) % pattern.lengthTicks;
}

export const gridTicksNow = () => rollGridTicks(useProject.getState().project.ppq, get().grid);

/** Selected note ids that still exist in the edited pattern. */
export function selectedNotes(): string[] {
  const target = rollTarget();
  if (!target) return [];
  const ids = new Set(target.pattern.notes.map((n) => n.id));
  return get().selectedNoteIds.filter((id) => ids.has(id));
}

let clipboard: NoteClipboard | null = null;
/** Chords copied in the Chords view (kept apart from notes: each pastes into its own view). */
let chordClipboard: ChordClipboard | null = null;

const editPattern = (label: string, fn: (d: Project, patternId: string) => void, coalesceKey?: string) =>
  editLoop(label, fn, coalesceKey ? { coalesceKey } : undefined);

const freshIds = (n: number) => Array.from({ length: n }, () => newId("note"));

/** Selected notes, or every note in the loop when none are selected. */
function targetNotes(): string[] {
  const sel = selectedNotes();
  return sel.length ? sel : (rollTarget()?.pattern.notes.map((n) => n.id) ?? []);
}


/** The notes Align velocity acts on: one drum sound's hits, else `targetNotes()`. */
function velocityTargets(pitch?: number): string[] {
  if (pitch === undefined) return targetNotes();
  return (rollTarget()?.pattern.notes ?? []).filter((n) => n.pitch === pitch).map((n) => n.id);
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
    const target = rollTarget();
    if (!target) return;
    const id = newId("chord");
    editPattern(label, (d, pid) => addChordPart(d, pid, { id, ...chord, startTick: at, lengthTicks }));
    const next = at + Math.round(lengthTicks);
    set({ selectedChordIds: [], insertTick: next >= target.pattern.lengthTicks ? 0 : next });
  },
  selected(): string[] {
    const target = rollTarget();
    const ids = new Set((target?.pattern.chords ?? []).map((c) => c.id));
    return get().selectedChordIds.filter((id) => ids.has(id));
  },
  deleteSelected() {
    const ids = chordEdits.selected();
    if (!ids.length) return false;
    editPattern(ids.length > 1 ? t("Delete chords") : t("Delete chord"), (d, pid) => deleteChordParts(d, pid, ids));
    set({ selectedChordIds: [] });
    return true;
  },
  duplicateSelected() {
    const ids = chordEdits.selected();
    if (!ids.length) return;
    const created = ids.map(() => newId("chord"));
    editPattern(ids.length > 1 ? t("Duplicate chords") : t("Duplicate chord"), (d, pid) => duplicateChordParts(d, pid, ids, created));
    set({ selectedChordIds: created });
  },
  selectAll() {
    set({ selectedChordIds: (rollTarget()?.pattern.chords ?? []).map((c) => c.id) });
  },
  copy() {
    const target = rollTarget();
    const data = target && copyChordParts(target.pattern, chordEdits.selected());
    if (!data) return false;
    chordClipboard = data;
    return true;
  },
  cut() {
    const ids = chordEdits.selected();
    if (!chordEdits.copy()) return false;
    editPattern(ids.length > 1 ? t("Cut chords") : t("Cut chord"), (d, pid) => deleteChordParts(d, pid, ids));
    set({ selectedChordIds: [] });
    return true;
  },
  hasClipboard: () => chordClipboard !== null,
  /** Paste at the insert marker; the pasted chords end up selected. */
  paste() {
    const data = chordClipboard;
    if (!data || !rollTarget()) return false;
    const ids = data.chords.map(() => newId("chord"));
    let created: string[] = [];
    editPattern(ids.length > 1 ? t("Paste chords") : t("Paste chord"), (d, pid) => void (created = pasteChordParts(d, pid, data, get().insertTick, ids)));
    set({ selectedChordIds: created });
    return true;
  },
  /** Change the selected chords (degree, type, voicing) from the Chord tool. */
  updateSelected(patch: Partial<ChordPartFields>) {
    const ids = chordEdits.selected();
    if (!ids.length) return;
    editPattern(t("Change chord"), (d, pid) => ids.forEach((id) => updateChordPart(d, pid, id, patch)), `chord:${ids.join(",")}`);
  },
  /** Write the chord part out as ordinary notes (for editing note by note). */
  toNotes() {
    const target = rollTarget();
    if (!target?.pattern.chords?.length) return;
    // Written out in the key where this clip plays.
    const keyFor = loopKeyAt(target.project, target.clip.startTick);
    const n = chordPartNotes(target.pattern, keyFor).length;
    editPattern(t("Chords to notes"), (d, pid) => chordPartToNotes(d, pid, freshIds(n), keyFor));
    set({ selectedChordIds: [], chordView: "notes" });
  },
};

export const noteEdits = {
  deleteSelected() {
    if (chordViewActive()) return chordEdits.deleteSelected();
    const ids = selectedNotes();
    if (!ids.length) return false;
    editPattern(ids.length > 1 ? t("Delete notes") : t("Delete note"), (d, pid) => deleteNotes(d, pid, ids));
    selectNotes([]);
    return true;
  },

  selectAll() {
    if (chordViewActive()) return chordEdits.selectAll();
    const target = rollTarget();
    if (target) selectNotes(target.pattern.notes.map((n) => n.id));
  },

  copy() {
    if (chordViewActive()) return chordEdits.copy();
    const target = rollTarget();
    const data = target && copyNotesToClipboard(target.project, target.pattern.id, selectedNotes());
    if (!data) return false;
    clipboard = data;
    return true;
  },

  cut() {
    if (chordViewActive()) return chordEdits.cut();
    if (!noteEdits.copy()) return false;
    editPattern(t("Cut notes"), (d, pid) => deleteNotes(d, pid, selectedNotes()));
    selectNotes([]);
    return true;
  },

  hasClipboard: () => (chordViewActive() ? chordEdits.hasClipboard() : clipboard !== null),

  paste() {
    if (chordViewActive()) return chordEdits.paste();
    const data = clipboard;
    if (!data || !rollTarget()) return false;
    const created = freshIds(data.notes.length);
    editPattern(t("Paste notes"), (d, pid) => void pasteNotes(d, pid, data, get().insertTick, created));
    selectNotes(created);
    return true;
  },

  duplicate() {
    if (chordViewActive()) return chordEdits.duplicateSelected();
    const ids = selectedNotes();
    if (!ids.length) return;
    const created = freshIds(ids.length);
    editPattern(t("Duplicate notes"), (d, pid) => void duplicateNotes(d, pid, ids, gridTicksNow(), created));
    selectNotes(created);
  },

  /** Q: snap starts to the grid (with `lengths`, lengths too), e.g. for imported notes. Acts on all notes if none are selected. */
  quantize(lengths = false) {
    if (!rollTarget()) return;
    editPattern(lengths ? t("Quantize starts and lengths") : t("Quantize"), (d, pid) => quantizeNotes(d, pid, targetNotes(), gridTicksNow(), { lengths }));
  },

  /** ⌥↑ / ⌥↓: move selected notes by steps of the key's scale. False if there's no key or selection. */
  scaleStep(steps: number) {
    const target = rollTarget();
    const ids = selectedNotes();
    const key = target && keyAt(target.project, target.clip.startTick);
    if (!target || !key || !ids.length || target.track.isDrum) return false;
    editPattern(t("Transpose in key"), (d, pid) => transposeInScale(d, pid, ids, steps, key), `scale:${ids.join(",")}`);
    return true;
  },

  /** Arrow keys: semitones / grid steps. Repeated presses merge into one undo step. */
  nudge(dTick: number, dPitch: number) {
    const ids = selectedNotes();
    if (!ids.length) return;
    editPattern(dPitch ? t("Transpose") : t("Nudge"), (d, pid) => moveNotes(d, pid, ids, dTick, dPitch), `nudge:${ids.join(",")}`);
  },

  copyTo(ids: string[], dTick: number, dPitch: number) {
    const created = freshIds(ids.length);
    editPattern(t("Copy notes"), (d, pid) => void copyNotes(d, pid, ids, dTick, dPitch, created));
    selectNotes(created);
  },

  /**
   * Align velocity: play one drum sound's hits (`pitch`), or the selected
   * notes (or every note in the loop, when none are selected), as hard as
   * each other. Dragging the slider merges into one undo step; new notes and
   * steps follow the value set.
   */
  alignVelocity(velocity: number, opts?: { coalesce?: boolean; pitch?: number }) {
    const value = clampVelocity(velocity);
    set({ velocity: value });
    const ids = velocityTargets(opts?.pitch);
    if (!ids.length) return;
    const values = Object.fromEntries(ids.map((id) => [id, value]));
    editPattern(t("Align velocity"), (d, pid) => setVelocities(d, pid, values), opts?.coalesce ? `velocity:${ids.join(",")}` : undefined);
  },

  /**
   * Humanize: vary the same notes' velocities a little, so an aligned part
   * doesn't sound mechanical. Each press varies them again, from where they are.
   */
  humanizeVelocity(opts?: { pitch?: number }) {
    const ids = velocityTargets(opts?.pitch);
    if (!ids.length) return;
    editPattern(t("Humanize velocity"), (d, pid) => humanizeVelocities(d, pid, ids, HUMANIZE_VELOCITY));
  },

  setLength(lengthTicks: number) {
    editPattern(t("Change loop length"), (d, pid) => setPatternLength(d, pid, lengthTicks));
  },

  makeUnique() {
    const target = rollTarget();
    if (!target) return;
    useProject.getState().edit(t("Make unique"), (d) => makeUnique(d, [target.clip.id]));
  },

  /**
   * Add chord or arpeggio notes at the insert marker (or `atTick`, where one
   * was dropped), select them, and move the marker past them (back to the
   * start once it reaches the end of the loop).
   */
  insertChord(notes: ChordNote[], lengthTicks: number, label: string, atTick?: number) {
    const target = rollTarget();
    if (!notes.length || !target) return;
    const created = freshIds(notes.length);
    const at = atTick ?? get().insertTick;
    editPattern(label, (d, pid) => void pasteNotes(d, pid, { notes }, at, created));
    const next = at + Math.round(lengthTicks);
    set({ selectedNoteIds: created, insertTick: next >= target.pattern.lengthTicks ? 0 : next });
  },

};
