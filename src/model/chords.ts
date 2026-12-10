// Chords and arpeggios for the piano roll's Chord tool.

import { MIN_NOTE_TICKS } from "./notes";
import { NOTE_NAMES, SCALES, type Key } from "./scales";
import type { Note } from "./types";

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
    const minorish = intervals[1] === 3;
    let label = minorish ? ROMAN[degree].toLowerCase() : ROMAN[degree];
    if (typeId === "dim") label += "°";
    else if (typeId === "aug") label += "+";
    else if (sevenths) label += { maj7: "maj7", "7": "7", m7: "7", m7b5: "ø7", dim7: "°7", mMaj7: "(maj7)", augMaj7: "maj7" }[typeId] ?? "";
    return { degree, label, root: (key.root + step) % 12, typeId };
  });
}

export const ARP_PATTERNS = { up: "Up", down: "Down", upDown: "Up and down", downUp: "Down and up" } as const;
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
