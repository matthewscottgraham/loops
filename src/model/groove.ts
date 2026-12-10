// Feel and pitch tools for the piano roll: humanize (swing is part of quantize),
// strum, and moving notes by steps of the key's scale. Pure functions over an
// Immer draft of the Project; times are pattern-relative ticks.

import { MIN_NOTE_TICKS, clampVelocity, resolveNoteOverlaps } from "./notes";
import { inScale, type Key } from "./scales";
import type { Note, Pattern, Project } from "./types";

const pattern = (p: Project, id: string): Pattern | undefined => p.patterns[id];
const pick = (pat: Pattern, ids: Iterable<string>) => {
  const s = new Set(ids);
  return pat.notes.filter((n) => s.has(n.id));
};

/** Random numbers in [0, 1); pass a seeded one in tests. */
export type Random = () => number;

/**
 * Loosen notes up: move each start by up to ±`timingTicks` and change each
 * velocity by up to ±`velocity`. Starts never go below 0.
 */
export function humanizeNotes(p: Project, patternId: string, ids: string[], opts: { timingTicks: number; velocity: number }, random: Random = Math.random) {
  const pat = pattern(p, patternId);
  if (!pat) return;
  const jitter = (amount: number) => (random() * 2 - 1) * amount;
  for (const n of pick(pat, ids)) {
    if (opts.timingTicks > 0) {
      const end = n.startTick + n.durationTicks;
      n.startTick = Math.max(0, Math.round(n.startTick + jitter(opts.timingTicks)));
      // Keep the end where it was (but at least the minimum length).
      n.durationTicks = Math.max(MIN_NOTE_TICKS, end - n.startTick);
    }
    if (opts.velocity > 0) n.velocity = clampVelocity(n.velocity + jitter(opts.velocity));
  }
  resolveNoteOverlaps(pat, ids);
}

/**
 * Strum chords: notes that start together are spread out by `stepTicks`
 * each, lowest first ("up") or highest first ("down"). Ends stay put.
 */
export function strumNotes(p: Project, patternId: string, ids: string[], stepTicks: number, direction: "up" | "down") {
  const pat = pattern(p, patternId);
  if (!pat || stepTicks <= 0) return;
  const chords = new Map<number, Note[]>();
  for (const n of pick(pat, ids)) chords.set(n.startTick, [...(chords.get(n.startTick) ?? []), n]);
  for (const notes of chords.values()) {
    notes.sort((a, b) => (direction === "up" ? a.pitch - b.pitch : b.pitch - a.pitch));
    notes.forEach((n, i) => {
      const end = n.startTick + n.durationTicks;
      n.startTick += i * stepTicks;
      n.durationTicks = Math.max(MIN_NOTE_TICKS, end - n.startTick);
    });
  }
  resolveNoteOverlaps(pat, ids);
}

/** The pitch `steps` scale degrees away (a note outside the scale first moves to its neighbour in that direction). */
export function scaleStep(pitch: number, steps: number, key: Key): number {
  const dir = steps < 0 ? -1 : 1;
  let q = pitch;
  let left = Math.abs(steps);
  while (left > 0) {
    q += dir;
    if (q < 0 || q > 127) return pitch;
    if (inScale(q, key)) left--;
  }
  return q;
}

/** Move notes up or down by degrees of the key's scale. Notes that would leave the MIDI range stay put. */
export function transposeInScale(p: Project, patternId: string, ids: string[], steps: number, key: Key) {
  const pat = pattern(p, patternId);
  if (!pat || steps === 0) return;
  for (const n of pick(pat, ids)) n.pitch = scaleStep(n.pitch, steps, key);
  resolveNoteOverlaps(pat, ids);
}
