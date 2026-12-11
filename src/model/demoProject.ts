// The demo song shown on first launch: 8 bars built from 4 patterns,
// including linked clip instances and a clip that repeats its pattern.

import { DEFAULT_REVERB, PPQ, newId, type Clip, type Note, type Pattern, type Project, type Track } from "./types";

const BAR = PPQ * 4;

/** Note at `bar` + `beat` (both 0-based, beat may be fractional), lasting `beats`. */
const n = (bar: number, beat: number, beats: number, pitch: number, velocity = 100): Note => ({
  id: newId("n"),
  startTick: Math.round(bar * BAR + beat * PPQ),
  durationTicks: Math.round(beats * PPQ),
  pitch,
  velocity,
});

const four = [0, 1, 2, 3];
const roots = [45, 41, 48, 43]; // Am F C G
const chords = [
  [57, 60, 64],
  [57, 60, 65],
  [55, 60, 64],
  [55, 59, 62],
];

const drumNotes: Note[] = [
  n(0, 0, 0.25, 36, 115),
  n(0, 2, 0.25, 36, 105),
  n(0, 2.5, 0.25, 36, 90),
  n(0, 1, 0.25, 38, 110),
  n(0, 3, 0.25, 38, 110),
  ...[...Array(8).keys()].map((i) => n(0, i / 2, 0.25, 42, i % 2 ? 65 : 90)),
];

const bassNotes: Note[] = four.flatMap((b) => {
  const r = roots[b];
  return [n(b, 0, 0.9, r, 110), n(b, 1.5, 0.4, r, 90), n(b, 2, 0.9, r, 105), n(b, 3, 0.4, r + 12, 85), n(b, 3.5, 0.4, r + 7, 85)];
});

const keyNotes: Note[] = four.flatMap((b) =>
  chords[b].flatMap((p) => [n(b, 0, 1.4, p, 80), n(b, 1.5, 0.4, p, 70), n(b, 2.5, 1.4, p, 75)]),
);

const leadNotes: Note[] = [
  n(0, 0, 1, 76), n(0, 1, 0.5, 72), n(0, 1.5, 0.5, 74), n(0, 2, 1.5, 76), n(0, 3.5, 0.5, 69),
  n(1, 0, 1.5, 72), n(1, 1.5, 0.5, 69), n(1, 2, 2, 77),
  n(2, 0, 1, 79), n(2, 1, 0.5, 76), n(2, 1.5, 0.5, 72), n(2, 2, 1.5, 76), n(2, 3.5, 0.5, 74),
  n(3, 0, 1.5, 74), n(3, 1.5, 0.5, 71), n(3, 2, 2, 67),
];

export function createDemoProject(): Project {
  const track = (name: string, color: string, program: number, isDrum: boolean, volume: number, pan: number): Track => ({
    id: newId("trk"), name, color, program, isDrum, volume, pan, mute: false, solo: false, reverb: DEFAULT_REVERB, chorus: 0,
  });
  const drums = track("Drums", "#e2b33d", 0, true, 0.85, 0);
  const bass = track("Bass", "#4f97ef", 33, false, 0.85, 0);
  const keys = track("Keys", "#6fbf5f", 4, false, 0.6, -0.3);
  const lead = track("Lead", "#a979e6", 11, false, 0.7, 0.3);

  const pattern = (name: string, bars: number, notes: Note[]): Pattern => ({ id: newId("pat"), name, lengthTicks: bars * BAR, notes });
  const pDrums = pattern("Beat", 1, drumNotes);
  const pBass = pattern("Bass line", 4, bassNotes);
  const pKeys = pattern("Chords", 4, keyNotes);
  const pLead = pattern("Melody", 4, leadNotes);

  const clip = (t: Track, p: Pattern, startBar: number, bars: number): Clip => ({
    id: newId("clip"), trackId: t.id, patternId: p.id, startTick: startBar * BAR, lengthTicks: bars * BAR, offsetTicks: 0,
  });

  return {
    version: 1,
    ppq: PPQ,
    name: "Demo",
    tempoMap: [{ tick: 0, bpm: 110 }],
    meterMap: [{ bar: 0, num: 4, den: 4 }],
    master: { volume: 0.8 },
    tracks: [drums, bass, keys, lead],
    patterns: Object.fromEntries([pDrums, pBass, pKeys, pLead].map((p) => [p.id, p])),
    clips: [
      clip(drums, pDrums, 0, 8), // one 1-bar loop repeated
      clip(bass, pBass, 0, 4),
      clip(bass, pBass, 4, 4), // linked instance
      clip(keys, pKeys, 0, 8), // 4-bar loop repeated twice
      clip(lead, pLead, 4, 4),
    ],
    loopRegion: { startTick: 0, endTick: 8 * BAR, enabled: true },
    key: { root: 9, scale: "minor" },
    keyChanges: [],
    chordFavourites: [],
    sections: [
      { id: newId("sec"), tick: 0, name: "Intro" },
      { id: newId("sec"), tick: 4 * BAR, name: "Theme" },
    ],
  };
}
