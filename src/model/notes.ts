// Note editing inside a pattern (the piano roll). Pure functions over an
// Immer draft of the Project; times are pattern-relative ticks.

import type { Note, Pattern, Project } from "./types";
import { newId } from "./types";

export const MIN_NOTE_TICKS = 10;

const noteEnd = (n: Note) => n.startTick + n.durationTicks;
const clampPitch = (p: number) => Math.min(127, Math.max(0, p));
export const clampVelocity = (v: number) => Math.min(127, Math.max(1, Math.round(v)));

function pattern(p: Project, patternId: string): Pattern {
  const pat = p.patterns[patternId];
  if (!pat) throw new Error(`No pattern ${patternId}`);
  return pat;
}

function sortNotes(pat: Pattern) {
  pat.notes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch);
}

/**
 * Same-pitch notes may not overlap. Notes in `keepIds` win: another note that
 * starts inside a kept note is removed, one that runs into it is shortened.
 */
export function resolveNoteOverlaps(pat: Pattern, keepIds: Iterable<string>) {
  const keep = new Set(keepIds);
  const kept = pat.notes.filter((n) => keep.has(n.id));
  const removed = new Set<string>();
  for (const k of kept) {
    for (const o of pat.notes) {
      if (keep.has(o.id) || removed.has(o.id) || o.pitch !== k.pitch) continue;
      if (o.startTick >= k.startTick && o.startTick < noteEnd(k)) removed.add(o.id);
      else if (o.startTick < k.startTick && noteEnd(o) > k.startTick) o.durationTicks = k.startTick - o.startTick;
    }
  }
  // Kept notes can also overlap each other (e.g. moved onto one another): later start wins.
  const byPitch = new Map<number, Note[]>();
  for (const k of kept) byPitch.set(k.pitch, [...(byPitch.get(k.pitch) ?? []), k]);
  for (const group of byPitch.values()) {
    group.sort((a, b) => a.startTick - b.startTick);
    for (let i = 0; i + 1 < group.length; i++) {
      const [a, b] = [group[i], group[i + 1]];
      if (b.startTick === a.startTick) removed.add(a.id);
      else if (noteEnd(a) > b.startTick) a.durationTicks = b.startTick - a.startTick;
    }
  }
  pat.notes = pat.notes.filter((n) => !removed.has(n.id) && n.durationTicks > 0);
  sortNotes(pat);
}

export function addNote(p: Project, patternId: string, note: Omit<Note, "id">, id = newId("note")): string {
  const pat = pattern(p, patternId);
  pat.notes.push({
    id,
    pitch: clampPitch(note.pitch),
    startTick: Math.max(0, Math.round(note.startTick)),
    durationTicks: Math.max(MIN_NOTE_TICKS, Math.round(note.durationTicks)),
    velocity: clampVelocity(note.velocity),
  });
  resolveNoteOverlaps(pat, [id]);
  return id;
}

export function deleteNotes(p: Project, patternId: string, ids: Iterable<string>) {
  const del = new Set(ids);
  const pat = pattern(p, patternId);
  pat.notes = pat.notes.filter((n) => !del.has(n.id));
}

/** Clamp a group move so no note leaves tick 0 or the MIDI pitch range. */
export function clampNoteMove(notes: Note[], dTick: number, dPitch: number) {
  if (!notes.length) return { dTick: 0, dPitch: 0 };
  const minStart = Math.min(...notes.map((n) => n.startTick));
  const minPitch = Math.min(...notes.map((n) => n.pitch));
  const maxPitch = Math.max(...notes.map((n) => n.pitch));
  return {
    dTick: Math.max(dTick, -minStart),
    dPitch: Math.min(127 - maxPitch, Math.max(-minPitch, dPitch)),
  };
}

const selected = (pat: Pattern, ids: Iterable<string>) => {
  const s = new Set(ids);
  return pat.notes.filter((n) => s.has(n.id));
};

export function moveNotes(p: Project, patternId: string, ids: string[], dTick: number, dPitch: number) {
  const pat = pattern(p, patternId);
  const notes = selected(pat, ids);
  const d = clampNoteMove(notes, dTick, dPitch);
  for (const n of notes) {
    n.startTick += d.dTick;
    n.pitch += d.dPitch;
  }
  resolveNoteOverlaps(pat, ids);
}

/** Copies of notes, shifted; returns the new ids (Alt-drag, duplicate, paste). */
export function copyNotes(p: Project, patternId: string, ids: string[], dTick: number, dPitch: number, newIds?: string[]): string[] {
  const pat = pattern(p, patternId);
  const notes = selected(pat, ids);
  const d = clampNoteMove(notes, dTick, dPitch);
  const created = notes.map((n, i) => {
    const id = newIds?.[i] ?? newId("note");
    pat.notes.push({ ...n, id, startTick: n.startTick + d.dTick, pitch: n.pitch + d.dPitch });
    return id;
  });
  resolveNoteOverlaps(pat, created);
  return created;
}

/** Copy placed straight after the selection, rounded up to `grid`. */
export function duplicateNotes(p: Project, patternId: string, ids: string[], grid: number, newIds?: string[]): string[] {
  const notes = selected(pattern(p, patternId), ids);
  if (!notes.length) return [];
  const start = Math.min(...notes.map((n) => n.startTick));
  const end = Math.max(...notes.map(noteEnd));
  const g = Math.max(1, grid);
  const span = Math.max(g, Math.ceil((end - start) / g) * g);
  return copyNotes(p, patternId, ids, span, 0, newIds);
}

/** Drag one edge of the selected notes by `dTick`; each keeps at least `minLength`. */
export function resizeNotes(p: Project, patternId: string, ids: string[], edge: "start" | "end", dTick: number, minLength = MIN_NOTE_TICKS) {
  const pat = pattern(p, patternId);
  for (const n of selected(pat, ids)) {
    if (edge === "end") {
      n.durationTicks = Math.max(minLength, n.durationTicks + dTick);
    } else {
      const end = noteEnd(n);
      const start = Math.min(end - minLength, Math.max(0, n.startTick + dTick));
      n.startTick = start;
      n.durationTicks = end - start;
    }
  }
  resolveNoteOverlaps(pat, ids);
}

export function setVelocities(p: Project, patternId: string, values: Record<string, number>) {
  for (const n of pattern(p, patternId).notes) {
    if (n.id in values) n.velocity = clampVelocity(values[n.id]);
  }
}

/**
 * Where a quantized start lands with swing: every second grid step is pushed
 * late. `swing` is the share of a pair of steps the first one takes: 0.5 is
 * straight, about 0.67 a triplet shuffle, 0.75 dotted.
 */
export function swungTick(tick: number, grid: number, swing: number): number {
  const step = Math.round(tick / grid);
  const s = Math.min(0.75, Math.max(0.5, swing));
  return step * grid + (step % 2 === 1 ? Math.round((2 * s - 1) * grid) : 0);
}

/**
 * Snap note starts (and optionally lengths) to `grid` ticks from the pattern
 * start. `swing` (0.5 = straight … 0.75) pushes every second grid step late.
 */
export function quantizeNotes(p: Project, patternId: string, ids: string[], grid: number, opts: { lengths?: boolean; swing?: number } = {}) {
  if (grid <= 1) return;
  const pat = pattern(p, patternId);
  const notes = selected(pat, ids);
  const swing = opts.swing ?? 0.5;
  for (const n of notes) {
    const end = noteEnd(n);
    n.startTick = swing > 0.5 ? swungTick(n.startTick, grid, swing) : Math.round(n.startTick / grid) * grid;
    n.durationTicks = opts.lengths ? Math.max(grid, Math.round(n.durationTicks / grid) * grid) : Math.max(MIN_NOTE_TICKS, end - n.startTick);
  }
  resolveNoteOverlaps(pat, ids);
}

/**
 * Change a loop's length. Clips that played exactly one pass of it follow,
 * growing only as far as the next clip on their track.
 */
export function setPatternLength(p: Project, patternId: string, lengthTicks: number) {
  const pat = pattern(p, patternId);
  const old = pat.lengthTicks;
  const len = Math.max(MIN_NOTE_TICKS, Math.round(lengthTicks));
  if (len === old) return;
  pat.lengthTicks = len;
  for (const c of p.clips) {
    if (c.patternId !== patternId || c.lengthTicks !== old || c.offsetTicks !== 0) continue;
    const next = p.clips
      .filter((o) => o.trackId === c.trackId && o.startTick >= c.startTick + old && o.id !== c.id)
      .reduce((m, o) => Math.min(m, o.startTick), Infinity);
    c.lengthTicks = Math.min(len, next - c.startTick);
  }
}

export interface NoteClipboard {
  /** Start relative to the earliest copied note. */
  notes: Omit<Note, "id">[];
}

export function copyNotesToClipboard(p: Project, patternId: string, ids: string[]): NoteClipboard | null {
  const notes = selected(pattern(p, patternId), ids);
  if (!notes.length) return null;
  const start = Math.min(...notes.map((n) => n.startTick));
  return { notes: notes.map(({ id: _id, ...n }) => ({ ...n, startTick: n.startTick - start })) };
}

export function pasteNotes(p: Project, patternId: string, data: NoteClipboard, tick: number, newIds?: string[]): string[] {
  const pat = pattern(p, patternId);
  const created = data.notes.map((n, i) => {
    const id = newIds?.[i] ?? newId("note");
    pat.notes.push({ ...n, id, startTick: Math.max(0, Math.round(tick)) + n.startTick });
    return id;
  });
  resolveNoteOverlaps(pat, created);
  return created;
}

/** Piano-roll grid sizes, as fractions of a whole note (T = triplet). Notes always snap to one. */
export const ROLL_GRIDS = ["1/4", "1/8", "1/16", "1/32", "1/4T", "1/8T", "1/16T"] as const;
export type RollGrid = (typeof ROLL_GRIDS)[number];

/** How a grid reads in menus: "1/8T" is "1/8 triplet". */
export const gridLabel = (g: RollGrid) => (g.endsWith("T") ? `${g.slice(0, -1)} triplet` : g);

export function rollGridTicks(ppq: number, grid: RollGrid): number {
  const triplet = grid.endsWith("T");
  const div = Number(grid.slice(2, triplet ? -1 : undefined));
  const ticks = (ppq * 4) / div;
  return triplet ? (ticks * 2) / 3 : ticks;
}

export const snapToGrid = (tick: number, grid: number) => (grid <= 1 ? Math.round(tick) : Math.round(tick / grid) * grid);
export const floorToGrid = (tick: number, grid: number) => (grid <= 1 ? Math.floor(tick) : Math.floor(tick / grid) * grid);
