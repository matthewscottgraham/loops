// Find Key: the most likely keys for a loop's notes, in two steps.
//
// 1. Which notes: each note adds its length to its pitch class, and the 24
//    major and minor keys are scored by how well that matches how strongly
//    each degree belongs to the key (the Krumhansl–Kessler key profiles), as
//    a correlation from -1 to 1. This finds the key signature reliably.
// 2. Which tonic: a key and its relative (C major, A minor) share their
//    notes, and the profiles lean to the major. What tells them apart is
//    where the music lands, so the one whose root is the lowest note on more
//    bar downbeats wins (the first downbeat counts double).

import type { Key } from "./scales";
import type { Note } from "./types";

// How well each pitch class above the tonic fits the key (Krumhansl & Kessler, 1982).
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface KeyGuess {
  key: Key;
  /** Correlation with the key's profile, -1 to 1. */
  score: number;
}

export interface KeyResult {
  /** Best first; the first two are a key and its relative (same notes). */
  guesses: KeyGuess[];
  /** The notes clearly point to one key signature, and its tonic is clear. */
  clear: boolean;
}

/** Fewer distinct pitch classes than this says too little about a key. */
export const MIN_PITCH_CLASSES = 3;
/** The lead over the second guess that counts as clear. */
const CLEAR_MARGIN = 0.05;

function correlation(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** How long each pitch class sounds, C first. */
export function pitchProfile(notes: Note[]): number[] {
  const profile = new Array<number>(12).fill(0);
  for (const n of notes) if (n.durationTicks > 0) profile[((n.pitch % 12) + 12) % 12] += n.durationTicks;
  return profile;
}

const relative = (k: Key): Key => (k.scale === "major" ? { root: (k.root + 9) % 12, scale: "minor" } : { root: (k.root + 3) % 12, scale: "major" });
const same = (a: Key, b: Key) => a.root === b.root && a.scale === b.scale;

/**
 * How much the music lands on each pitch class: the lowest note starting on
 * each bar's downbeat (ticks a multiple of `barTicks`), the first counting
 * double. With no notes on downbeats, the first note.
 */
export function landings(notes: Note[], barTicks: number): number[] {
  const weight = new Array<number>(12).fill(0);
  const bass = new Map<number, number>();
  for (const n of notes) {
    if (n.durationTicks <= 0 || n.startTick % barTicks !== 0) continue;
    const low = bass.get(n.startTick);
    if (low === undefined || n.pitch < low) bass.set(n.startTick, n.pitch);
  }
  const bars = [...bass.keys()].sort((a, b) => a - b);
  if (!bars.length) {
    const first = notes.filter((n) => n.durationTicks > 0).sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch)[0];
    if (first) weight[first.pitch % 12] = 1;
    return weight;
  }
  bars.forEach((t, i) => (weight[bass.get(t)! % 12] += i === 0 ? 2 : 1));
  return weight;
}

/**
 * The likeliest keys for `notes`, best first (`count` of them, at least 2),
 * or null when they use too few pitch classes to say. `barTicks` is the
 * length of a bar, for the downbeats.
 */
export function findKey(notes: Note[], barTicks: number, count = 3): KeyResult | null {
  const profile = pitchProfile(notes);
  if (profile.filter((w) => w > 0).length < MIN_PITCH_CLASSES) return null;
  const all: KeyGuess[] = [];
  for (let root = 0; root < 12; root++) {
    // The profile seen from this root: index 0 is the root.
    const rotated = profile.map((_, i) => profile[(i + root) % 12]);
    all.push({ key: { root, scale: "major" }, score: correlation(rotated, MAJOR) });
    all.push({ key: { root, scale: "minor" }, score: correlation(rotated, MINOR) });
  }
  all.sort((a, b) => b.score - a.score);
  const scoreOf = (k: Key) => all.find((g) => same(g.key, k))!;
  // The key signature: the best key, paired with its relative.
  const top = all[0];
  const rel = scoreOf(relative(top.key));
  const land = landings(notes, barTicks);
  const [first, second] = land[rel.key.root] > land[top.key.root] ? [rel, top] : [top, rel];
  const rest = all.filter((g) => g !== first && g !== second);
  const tonicClear = land[first.key.root] > land[second.key.root];
  const signatureClear = Math.max(first.score, second.score) - rest[0].score >= CLEAR_MARGIN;
  return { guesses: [first, second, ...rest].slice(0, Math.max(2, count)), clear: tonicClear && signatureClear };
}
