// The song's key over time: `project.key` from the start, then key changes
// on bar lines (the Key lane in the arrangement). Everything that cares
// about the key (the piano roll's scale rows, snap-to-scale, the chord
// tool) asks for the key at a tick.

import type { Key } from "./scales";
import type { KeyChange, Project } from "./types";

/** The parts of a project that say its key. */
export type SongKeys = Pick<Project, "key" | "keyChanges">;

const sameKey = (a: Key | null, b: Key | null) => (a === null || b === null ? a === b : a.root === b.root && a.scale === b.scale);

/** The key in effect at `tick` (null: no key chosen yet). */
export function keyAt(p: SongKeys, tick: number): Key | null {
  let key: Key | null = p.key;
  for (const c of p.keyChanges ?? []) {
    if (c.tick > tick) break;
    key = { root: c.root, scale: c.scale };
  }
  return key;
}

/** Where the key in effect at `tick` starts (0 for the song's key). */
export function keyStartAt(p: Project, tick: number): number {
  let start = 0;
  for (const c of p.keyChanges ?? []) {
    if (c.tick > tick) break;
    start = c.tick;
  }
  return start;
}

/** Drop changes that repeat the key before them, and sort. */
export function tidyKeyChanges(p: Project) {
  const sorted = [...(p.keyChanges ?? [])].filter((c) => c.tick > 0).sort((a, b) => a.tick - b.tick);
  const out: KeyChange[] = [];
  let prev: Key | null = p.key;
  for (const c of sorted) {
    if (out.length && out[out.length - 1].tick === c.tick) out.pop();
    if (sameKey(prev, c)) continue;
    out.push(c);
    prev = c;
  }
  p.keyChanges = out;
}

/**
 * Set the key from `tick` on: at 0 this is the song's key; later, a key
 * change there. Null removes the change (at 0: no key).
 */
export function setKeyAt(p: Project, tick: number, key: Key | null) {
  const changes = (p.keyChanges ?? []).filter((c) => c.tick !== tick);
  if (tick <= 0) p.key = key;
  else if (key) changes.push({ tick, root: key.root, scale: key.scale });
  p.keyChanges = changes;
  tidyKeyChanges(p);
}

/**
 * Key changes after inserting `length` ticks of copied music at `at`, copied
 * from [from, at): changes inside are repeated and the music after keeps its key.
 */
export function duplicateKeyRange(p: Project, from: number, at: number, length: number) {
  const old: Project = { ...p, keyChanges: [...(p.keyChanges ?? [])] };
  const changes: KeyChange[] = [];
  for (const c of old.keyChanges!) if (c.tick < at) changes.push(c);
  const startKey = keyAt(old, from);
  if (startKey) changes.push({ tick: at, ...startKey });
  for (const c of old.keyChanges!) if (c.tick >= from && c.tick < at) changes.push({ ...c, tick: c.tick + length });
  const afterKey = keyAt(old, at);
  if (afterKey) changes.push({ tick: at + length, ...afterKey });
  for (const c of old.keyChanges!) if (c.tick >= at) changes.push({ ...c, tick: c.tick + length });
  p.keyChanges = dedupe(changes);
  tidyKeyChanges(p);
}

/** Key changes after removing [s, e) and closing the gap: the music after keeps its key. */
export function deleteKeyRange(p: Project, s: number, e: number) {
  const old: Project = { ...p, keyChanges: [...(p.keyChanges ?? [])] };
  const L = e - s;
  const changes: KeyChange[] = [];
  for (const c of old.keyChanges!) if (c.tick < s) changes.push(c);
  const afterKey = keyAt(old, e);
  if (afterKey && s > 0) changes.push({ tick: s, ...afterKey });
  if (s === 0 && afterKey) p.key = afterKey;
  for (const c of old.keyChanges!) if (c.tick > e) changes.push({ ...c, tick: c.tick - L });
  p.keyChanges = dedupe(changes);
  tidyKeyChanges(p);
}

/** Later entries at the same tick win. */
function dedupe(changes: KeyChange[]): KeyChange[] {
  const m = new Map<number, KeyChange>();
  for (const c of changes) m.set(c.tick, c);
  return [...m.values()];
}
