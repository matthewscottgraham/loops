// Loops follow the song's key. A loop's notes are written in its own key
// (Pattern.key), so each note is also a scale degree of that key: when the
// loop plays in another key, each note moves to the same degree there (the
// 3rd stays the 3rd), as chord parts do (chordParts.ts). Notes off the scale
// keep their distance from the degree below them. Drum loops never move.
//
// A loop with no key plays its notes as written. It takes a key when it's
// edited in a key, when the song's key is set or changed, or when a song is
// opened: the key where it first plays, so it sounds the same until the key
// changes.

import { heptatonicKey } from "./chords";
import { keyAt, keyStartAt, setKeyAt } from "./keys";
import { SCALES, type Key } from "./scales";
import type { Note, Pattern, Project } from "./types";

const sameKey = (a: Key, b: Key) => a.root === b.root && a.scale === b.scale;
const clampPitch = (p: number) => Math.max(0, Math.min(127, p));

/** A note written in `from`, at the same scale degree of `to` (unchanged if either is missing). */
export function moveToKey(pitch: number, from: Key | null | undefined, to: Key | null | undefined): number {
  if (!from || !to || sameKey(from, to)) return pitch;
  // Degrees need a seven-note scale: pentatonic and blues keys read as their major or minor.
  const a = heptatonicKey(from);
  const b = heptatonicKey(to);
  const sa = SCALES[a.scale].steps;
  const sb = SCALES[b.scale].steps;
  const rel = pitch - a.root;
  const octave = Math.floor(rel / 12);
  const pc = rel - octave * 12;
  let degree = sa.length - 1;
  while (sa[degree] > pc) degree--;
  const alter = pc - sa[degree];
  // The new root nearest the old one, so a loop moves by at most a tritone.
  const rootShift = ((((b.root - a.root) % 12) + 18) % 12) - 6;
  return a.root + rootShift + octave * 12 + sb[degree] + alter;
}

/** A loop's own notes where they play: `keyFor` gives the key at a loop tick. */
export function notesInKey(p: Pattern, keyFor: (patternTick: number) => Key | null): Note[] {
  const home = p.key;
  if (!home) return p.notes;
  return p.notes.map((n) => {
    const pitch = clampPitch(moveToKey(n.pitch, home, keyFor(n.startTick)));
    return pitch === n.pitch ? n : { ...n, pitch };
  });
}

/** The loop with its notes written in `key` (same sound there); a loop with no key just takes it. */
export function patternInKey(p: Pattern, key: Key): Pattern {
  if (p.key && sameKey(p.key, key)) return p;
  return { ...p, key: { root: key.root, scale: key.scale }, notes: notesInKey(p, () => key) };
}

/** Rewrite a loop's notes in `key` (for editing there); nothing changes in how it plays. */
export function rehomePattern(p: Project, patternId: string, key: Key) {
  const pat = p.patterns[patternId];
  if (!pat || (pat.key && sameKey(pat.key, key))) return;
  const home = pat.key;
  if (home) for (const n of pat.notes) n.pitch = clampPitch(moveToKey(n.pitch, home, key));
  pat.key = { root: key.root, scale: key.scale };
}

/** Loops that play on a drum track (any of their clips). */
function drumPatterns(p: Project): Set<string> {
  const drums = new Set(p.tracks.filter((t) => t.isDrum).map((t) => t.id));
  return new Set(p.clips.filter((c) => drums.has(c.trackId)).map((c) => c.patternId));
}

/** Give each melodic loop without a key the key where it first plays (none if the song has no key there). */
export function adoptLoopKeys(p: Project) {
  const drums = drumPatterns(p);
  const first = new Map<string, number>();
  for (const c of p.clips) first.set(c.patternId, Math.min(first.get(c.patternId) ?? Infinity, c.startTick));
  for (const pat of Object.values(p.patterns)) {
    if (pat.key || drums.has(pat.id) || !pat.notes.length) continue;
    const key = keyAt(p, first.get(pat.id) ?? 0);
    if (key) pat.key = { root: key.root, scale: key.scale };
  }
}

/**
 * Set the key from `tick` (keys.ts setKeyAt). Loops without a key take the
 * one they were playing in first, so they follow the change rather than stay put.
 */
export function setSongKey(p: Project, tick: number, key: Key | null) {
  adoptLoopKeys(p);
  setKeyAt(p, tick, key);
  adoptLoopKeys(p);
}

/**
 * Find Key's answer, used: the loop's notes, as they sound where it plays at
 * `tick`, are in `key`. Label them so, and make `key` the song's key from
 * where the key at `tick` starts. The loop sounds the same there; other loops
 * in that stretch follow the new key, as with any key change.
 */
export function keyFromLoop(p: Project, patternId: string, tick: number, key: Key) {
  const pat = p.patterns[patternId];
  if (!pat) return;
  const here = keyAt(p, tick);
  if (here) rehomePattern(p, patternId, here);
  pat.key = { root: key.root, scale: key.scale };
  setSongKey(p, keyStartAt(p, tick), key);
}

