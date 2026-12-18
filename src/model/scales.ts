// Keys and scales for the piano roll's highlight and snap-to-scale.

import { msg, t } from "../i18n";

/** The twelve pitch classes from C, in English; noteName() shows one in the chosen language (Do, Re, Mi… in Spanish). */
export const NOTE_NAMES = [msg("C|note"), msg("C♯|note"), msg("D|note"), msg("E♭|note"), msg("E|note"), msg("F|note"), msg("F♯|note"), msg("G|note"), msg("A♭|note"), msg("A|note"), msg("B♭|note"), msg("B|note")];

export const noteName = (pitchClass: number) => t(NOTE_NAMES[((pitchClass % 12) + 12) % 12]);

export const SCALES: Record<string, { name: string; steps: number[] }> = {
  major: { name: msg("Major"), steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { name: msg("Minor"), steps: [0, 2, 3, 5, 7, 8, 10] },
  harmonicMinor: { name: msg("Harmonic minor"), steps: [0, 2, 3, 5, 7, 8, 11] },
  melodicMinor: { name: msg("Melodic minor"), steps: [0, 2, 3, 5, 7, 9, 11] },
  dorian: { name: msg("Dorian"), steps: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { name: msg("Phrygian"), steps: [0, 1, 3, 5, 7, 8, 10] },
  lydian: { name: msg("Lydian"), steps: [0, 2, 4, 6, 7, 9, 11] },
  mixolydian: { name: msg("Mixolydian"), steps: [0, 2, 4, 5, 7, 9, 10] },
  locrian: { name: msg("Locrian"), steps: [0, 1, 3, 5, 6, 8, 10] },
  majorPentatonic: { name: msg("Major pentatonic"), steps: [0, 2, 4, 7, 9] },
  minorPentatonic: { name: msg("Minor pentatonic"), steps: [0, 3, 5, 7, 10] },
  blues: { name: msg("Blues"), steps: [0, 3, 5, 6, 7, 10] },
};

export interface Key {
  root: number;
  scale: string;
}

/** A new song's key, so the scale rows, snap and chords work from the first note. */
export const DEFAULT_KEY: Key = { root: 0, scale: "major" };

/** MIDI 60 is C4. */
export const pitchName = (pitch: number) => `${noteName(pitch)}${Math.floor(pitch / 12) - 1}`;

export const isBlackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);

export function inScale(pitch: number, key: Key | null): boolean {
  if (!key) return true;
  const steps = SCALES[key.scale]?.steps;
  if (!steps) return true;
  return steps.includes((((pitch - key.root) % 12) + 12) % 12);
}

/** "C major", or "Do mayor" in Spanish. */
export const keyName = (key: Key) => `${noteName(key.root)} ${SCALES[key.scale] ? t(SCALES[key.scale].name).toLowerCase() : key.scale}`;
