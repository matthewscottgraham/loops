// Pitch tools for the piano roll: moving notes by steps of the key's scale.
// Pure functions over an Immer draft of the Project.

import { resolveNoteOverlaps } from "./notes";
import { inScale, type Key } from "./scales";
import type { Pattern, Project } from "./types";

const pattern = (p: Project, id: string): Pattern | undefined => p.patterns[id];
const pick = (pat: Pattern, ids: Iterable<string>) => {
  const s = new Set(ids);
  return pat.notes.filter((n) => s.has(n.id));
};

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
