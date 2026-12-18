// The demo song shown on first launch: 8 bars built from 4 patterns,
// including linked clip instances (the beat, the bass, the keys).

import { adoptLoopKeys } from "./loopKeys";
import { DEFAULT_REVERB, PPQ, newId, type ChordPart, type ChordRhythm, type Clip, type Note, type Pattern, type Project, type Track } from "./types";
import { t } from "../i18n";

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

// The Keys loop is a chord part (the piano roll's Chords view): i VI III VII (Am F C G in A minor),
// voiced in the same register as the bass, struck on beat 1, the "and" of 2, and 3½.
const keyChords: ChordPart[] = [
  { degree: 0, inversion: 0 },
  { degree: 5, inversion: 1 },
  { degree: 2, inversion: 2 },
  { degree: 6, inversion: 0 },
].map((c, b) => ({ id: newId("chord"), shift: 0, quality: null, seventh: false, ...c, octave: 3, startTick: b * BAR, lengthTicks: BAR }));
const keyRhythm: ChordRhythm = {
  hits: four.flatMap((b) => [
    { tick: b * BAR, velocity: 80 },
    { tick: b * BAR + 1.5 * PPQ, velocity: 70 },
    { tick: b * BAR + 2.5 * PPQ, velocity: 75 },
  ]),
  style: "block",
  arpPattern: "up",
  arpRange: 1,
};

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
  const drums = track(t("Drums"), "#e2b33d", 0, true, 0.85, 0);
  const bass = track(t("Bass"), "#4f97ef", 33, false, 0.85, 0);
  const keys = track(t("Keys"), "#6fbf5f", 4, false, 0.6, -0.3);
  const lead = track(t("Lead"), "#a979e6", 11, false, 0.7, 0.3);

  const pattern = (name: string, bars: number, notes: Note[]): Pattern => ({ id: newId("pat"), name, lengthTicks: bars * BAR, notes });
  const pDrums = pattern(t("Beat|loop name"), 1, drumNotes);
  const pBass = pattern(t("Bass line"), 4, bassNotes);
  const pKeys: Pattern = { ...pattern(t("Chords"), 4, []), chords: keyChords.map((c) => ({ ...c, id: newId("chord") })), chordRhythm: structuredClone(keyRhythm) };
  const pLead = pattern(t("Melody"), 4, leadNotes);

  const clip = (t: Track, p: Pattern, startBar: number, bars: number): Clip => ({
    id: newId("clip"), trackId: t.id, patternId: p.id, startTick: startBar * BAR, lengthTicks: bars * BAR, offsetTicks: 0,
  });

  const project: Project = {
    version: 1,
    ppq: PPQ,
    name: "Demo",
    tempoMap: [{ tick: 0, bpm: 110 }],
    meterMap: [{ bar: 0, num: 4, den: 4 }],
    master: { volume: 0.8 },
    tracks: [drums, bass, keys, lead],
    patterns: Object.fromEntries([pDrums, pBass, pKeys, pLead].map((p) => [p.id, p])),
    clips: [
      // The 1-bar beat placed once a bar: eight linked copies of one loop.
      ...[...Array(8).keys()].map((bar) => clip(drums, pDrums, bar, 1)),
      clip(bass, pBass, 0, 4),
      clip(bass, pBass, 4, 4), // linked instance
      clip(keys, pKeys, 0, 4),
      clip(keys, pKeys, 4, 4),
      clip(lead, pLead, 4, 4),
    ],
    loopRegion: { startTick: 0, endTick: 8 * BAR, enabled: true },
    key: { root: 9, scale: "minor" },
    keyChanges: [],
    sections: [
      { id: newId("sec"), tick: 0, name: t("Intro") },
      { id: newId("sec"), tick: 4 * BAR, name: t("Theme") },
    ],
  };
  adoptLoopKeys(project);
  return project;
}
