// Chords and arpeggios for the piano roll's Chord tool.

import { MIN_NOTE_TICKS } from "./notes";
import { NOTE_NAMES, SCALES, type Key } from "./scales";
import type { Note } from "./types";
import { msg } from "../i18n";

export interface ChordType {
  id: string;
  name: string;
  /** Suffix after the root, as in "Cm7". */
  symbol: string;
  /** Semitones above the root. */
  intervals: number[];
}

export const CHORD_TYPES: ChordType[] = [
  { id: "maj", name: "Major", symbol: "", intervals: [0, 4, 7] },
  { id: "min", name: "Minor", symbol: "m", intervals: [0, 3, 7] },
  { id: "dim", name: "Diminished", symbol: "°", intervals: [0, 3, 6] },
  { id: "aug", name: "Augmented", symbol: "+", intervals: [0, 4, 8] },
  { id: "sus2", name: "Sus 2", symbol: "sus2", intervals: [0, 2, 7] },
  { id: "sus4", name: "Sus 4", symbol: "sus4", intervals: [0, 5, 7] },
  { id: "5", name: "Power (5th)", symbol: "5", intervals: [0, 7] },
  { id: "6", name: "Major 6th", symbol: "6", intervals: [0, 4, 7, 9] },
  { id: "m6", name: "Minor 6th", symbol: "m6", intervals: [0, 3, 7, 9] },
  { id: "7", name: "Dominant 7th", symbol: "7", intervals: [0, 4, 7, 10] },
  { id: "maj7", name: "Major 7th", symbol: "maj7", intervals: [0, 4, 7, 11] },
  { id: "m7", name: "Minor 7th", symbol: "m7", intervals: [0, 3, 7, 10] },
  { id: "mMaj7", name: "Minor-major 7th", symbol: "m(maj7)", intervals: [0, 3, 7, 11] },
  { id: "m7b5", name: "Half-diminished", symbol: "ø7", intervals: [0, 3, 6, 10] },
  { id: "dim7", name: "Diminished 7th", symbol: "°7", intervals: [0, 3, 6, 9] },
  { id: "augMaj7", name: "Augmented major 7th", symbol: "+maj7", intervals: [0, 4, 8, 11] },
  { id: "add9", name: "Add 9", symbol: "add9", intervals: [0, 4, 7, 14] },
  { id: "9", name: "Dominant 9th", symbol: "9", intervals: [0, 4, 7, 10, 14] },
  { id: "maj9", name: "Major 9th", symbol: "maj9", intervals: [0, 4, 7, 11, 14] },
  { id: "m9", name: "Minor 9th", symbol: "m9", intervals: [0, 3, 7, 10, 14] },
];

export const chordType = (id: string) => CHORD_TYPES.find((c) => c.id === id) ?? CHORD_TYPES[0];

export const chordName = (root: number, typeId: string) => `${NOTE_NAMES[((root % 12) + 12) % 12]}${chordType(typeId).symbol}`;

/**
 * Pitches of a chord, lowest first. `octave` is the root's octave (4 = middle C's);
 * each inversion moves the lowest note up an octave.
 */
export function chordPitches(root: number, typeId: string, octave: number, inversion = 0): number[] {
  const base = (octave + 1) * 12 + (((root % 12) + 12) % 12);
  const pitches = chordType(typeId).intervals.map((i) => base + i);
  for (let i = 0; i < inversion % pitches.length; i++) pitches.push(pitches.shift()! + 12);
  return pitches.filter((p) => p >= 0 && p <= 127);
}

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];

/** What follows a Roman numeral for each chord type (minor chords show as a lower-case numeral). */
const ROMAN_SUFFIX: Record<string, string> = {
  maj: "", min: "", dim: "°", aug: "+", sus2: "sus2", sus4: "sus4", "5": "5", "6": "6", m6: "6",
  "7": "7", maj7: "maj7", m7: "7", mMaj7: "(maj7)", m7b5: "ø7", dim7: "°7", augMaj7: "+maj7",
  add9: "add9", "9": "9", maj9: "maj9", m9: "9",
};

/** "vi", "♭VII", "V7": a chord type on a scale degree (0 = I), written as a Roman numeral. */
export function romanName(degree: number, typeId: string, shift = 0): string {
  const iv = chordType(typeId).intervals;
  const minor = iv.includes(3) && !iv.includes(4);
  const numeral = ROMAN[((degree % 7) + 7) % 7];
  const accidental = shift < 0 ? "♭" : shift > 0 ? "♯" : "";
  return `${accidental}${minor ? numeral.toLowerCase() : numeral}${ROMAN_SUFFIX[typeId] ?? chordType(typeId).symbol}`;
}

export interface DiatonicChord {
  degree: number;
  /** Roman numeral, lower case for minor-ish chords, e.g. "ii", "vii°", "V7". */
  label: string;
  root: number;
  typeId: string;
}

/** The chord built on each degree of a seven-note scale, by stacking thirds. Empty for other scales. */
export function diatonicChords(key: Key, sevenths: boolean): DiatonicChord[] {
  const steps = SCALES[key.scale]?.steps;
  if (!steps || steps.length !== 7) return [];
  const at = (i: number) => steps[i % 7] + 12 * Math.floor(i / 7);
  return steps.map((step, degree) => {
    const intervals = [0, 2, 4, ...(sevenths ? [6] : [])].map((k) => at(degree + k) - step);
    const type = CHORD_TYPES.find((c) => c.intervals.length === intervals.length && c.intervals.every((v, i) => v === intervals[i]));
    const typeId = type?.id ?? "maj";
    return { degree, label: romanName(degree, typeId), root: (key.root + step) % 12, typeId };
  });
}

// ── Chords by scale degree ─────────────────────────────────────────────────
// The chord part stores chords as degrees of the key (I, IV, vi…), so the
// notes come from the key where each chord plays: change the key at a bar
// and the chords there follow.

/** A chord written as a scale degree rather than as notes. */
export interface DegreeChord {
  /** 0 (I) to 6 (VII). */
  degree: number;
  /** A root off the scale: −1 flat (♭VII), +1 sharp. Usually 0. */
  shift: number;
  /** Null: the key's own chord on the degree (major for a root off the scale). Otherwise this chord type on that root. */
  quality: string | null;
  /** With no quality: the key's seventh chord rather than its triad. */
  seventh: boolean;
}

/** Degree chords need a seven-note scale: no key reads as C major; pentatonic and blues keys as their major or minor. */
export function heptatonicKey(key: Key | null): Key {
  if (!key) return { root: 0, scale: "major" };
  const steps = SCALES[key.scale]?.steps;
  if (steps?.length === 7) return key;
  return { root: key.root, scale: steps?.includes(3) && !steps.includes(4) ? "minor" : "major" };
}

/** The root and chord type a degree chord is in `key`. */
export function resolveDegree(key: Key | null, c: DegreeChord): { root: number; typeId: string } {
  const k = heptatonicKey(key);
  const d = ((Math.round(c.degree) % 7) + 7) % 7;
  const diatonic = diatonicChords(k, c.seventh)[d];
  const root = (((diatonic.root + c.shift) % 12) + 12) % 12;
  // A root off the scale (♭VII, ♭VI) is borrowed: a major chord unless a type is chosen.
  const borrowed = c.seventh ? "7" : "maj";
  return { root, typeId: c.quality ?? (c.shift ? borrowed : diatonic.typeId) };
}

/** "vi", "V7", "♭VII": how a degree chord reads in `key`. */
export function degreeLabel(key: Key | null, c: DegreeChord): string {
  return romanName(c.degree, resolveDegree(key, c).typeId, c.shift);
}

/**
 * A chord given by its notes, as a degree of `key`: the key's own chord when
 * it is one, a flattened (or else sharpened) degree for a root off the scale.
 */
export function toDegreeChord(key: Key | null, root: number, typeId: string): DegreeChord {
  const k = heptatonicKey(key);
  const steps = SCALES[k.scale].steps;
  const pc = (((root - k.root) % 12) + 12) % 12;
  let degree = steps.indexOf(pc);
  let shift = 0;
  if (degree < 0) {
    degree = steps.indexOf((pc + 1) % 12);
    shift = -1;
  }
  if (degree < 0) {
    degree = steps.indexOf((pc + 11) % 12);
    shift = 1;
  }
  if (degree < 0) return { degree: 0, shift: 0, quality: typeId, seventh: false };
  for (const seventh of [false, true]) {
    if (resolveDegree(k, { degree, shift, quality: null, seventh }).typeId === typeId) return { degree, shift, quality: null, seventh };
  }
  return { degree, shift, quality: typeId, seventh: false };
}

export const ARP_PATTERNS = { up: msg("Up"), down: msg("Down"), upDown: msg("Up and down"), downUp: msg("Down and up") } as const;
export type ArpPattern = keyof typeof ARP_PATTERNS;

/** Note order for one cycle of an arpeggio over `range` octaves. */
export function arpSequence(pitches: number[], pattern: ArpPattern, range = 1): number[] {
  const up: number[] = [];
  for (let o = 0; o < Math.max(1, range); o++) for (const p of pitches) up.push(p + 12 * o);
  const notes = up.filter((p) => p <= 127);
  const down = [...notes].reverse();
  // Turnarounds don't repeat the top or bottom note.
  switch (pattern) {
    case "up":
      return notes;
    case "down":
      return down;
    case "upDown":
      return notes.length > 2 ? [...notes, ...down.slice(1, -1)] : notes;
    case "downUp":
      return down.length > 2 ? [...down, ...notes.slice(1, -1)] : down;
  }
}

export type ChordNote = Omit<Note, "id">;

/** All chord notes at once, starting at 0. */
export function blockChord(pitches: number[], lengthTicks: number, velocity: number): ChordNote[] {
  const durationTicks = Math.max(MIN_NOTE_TICKS, Math.round(lengthTicks));
  return pitches.map((pitch) => ({ pitch, startTick: 0, durationTicks, velocity }));
}

/** One note per `stepTicks`, cycling through the sequence, filling `lengthTicks`. */
export function arpeggio(sequence: number[], stepTicks: number, lengthTicks: number, velocity: number, gate = 1): ChordNote[] {
  if (!sequence.length || stepTicks <= 0) return [];
  const count = Math.max(1, Math.floor(lengthTicks / stepTicks + 1e-6));
  const durationTicks = Math.max(MIN_NOTE_TICKS, Math.round(stepTicks * gate));
  return Array.from({ length: count }, (_, i) => ({
    pitch: sequence[i % sequence.length],
    startTick: Math.round(i * stepTicks),
    durationTicks,
    velocity,
  }));
}
