// Keys and scales for the piano roll's highlight and snap-to-scale.

export const NOTE_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

export const SCALES: Record<string, { name: string; steps: number[] }> = {
  major: { name: "Major", steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { name: "Minor", steps: [0, 2, 3, 5, 7, 8, 10] },
  harmonicMinor: { name: "Harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
  melodicMinor: { name: "Melodic minor", steps: [0, 2, 3, 5, 7, 9, 11] },
  dorian: { name: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { name: "Phrygian", steps: [0, 1, 3, 5, 7, 8, 10] },
  lydian: { name: "Lydian", steps: [0, 2, 4, 6, 7, 9, 11] },
  mixolydian: { name: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
  locrian: { name: "Locrian", steps: [0, 1, 3, 5, 6, 8, 10] },
  majorPentatonic: { name: "Major pentatonic", steps: [0, 2, 4, 7, 9] },
  minorPentatonic: { name: "Minor pentatonic", steps: [0, 3, 5, 7, 10] },
  blues: { name: "Blues", steps: [0, 3, 5, 6, 7, 10] },
};

export interface Key {
  root: number;
  scale: string;
}

/** MIDI 60 is C4. */
export const pitchName = (pitch: number) => `${NOTE_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;

export const isBlackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);

export function inScale(pitch: number, key: Key | null): boolean {
  if (!key) return true;
  const steps = SCALES[key.scale]?.steps;
  if (!steps) return true;
  return steps.includes((((pitch - key.root) % 12) + 12) % 12);
}

/** Nearest in-scale pitch; ties go in `prefer` direction (the drag direction). */
export function snapToScale(pitch: number, key: Key | null, prefer: 1 | -1 = 1): number {
  if (!key || inScale(pitch, key)) return pitch;
  for (let d = 1; d < 12; d++) {
    for (const s of [prefer, -prefer]) {
      const q = pitch + s * d;
      if (q >= 0 && q <= 127 && inScale(q, key)) return q;
    }
  }
  return pitch;
}

export const keyName = (key: Key) => `${NOTE_NAMES[key.root]} ${SCALES[key.scale]?.name.toLowerCase() ?? key.scale}`;
