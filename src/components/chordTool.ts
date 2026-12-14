// What the Chord tool makes from its settings: shared by its card (which adds
// and previews it) and the piano roll (which shows where it will go).

import { arpSequence, arpeggio, blockChord, chordPitches, resolveDegree, type ChordNote, type DegreeChord } from "../model/chords";
import { keyAt } from "../model/keys";
import { rollGridTicks } from "../model/notes";
import type { Key } from "../model/scales";
import { barTicksFor, beatTicks, tickToPosition } from "../model/time";
import type { Project } from "../model/types";
import type { ChordLength, ChordSettings, RollTarget } from "../state/roll";

function lengthTicks(length: ChordLength, beat: number, bar: number) {
  return { beat, "2beats": 2 * beat, bar, "2bars": 2 * bar, "4bars": 4 * bar }[length];
}

/** The Chord tool's degree chord. */
export const degreeOf = (c: ChordSettings): DegreeChord => ({ degree: c.degree, shift: c.shift, quality: c.quality, seventh: c.sevenths });

/** The chord's length (from the card's Length setting) where it starts, `at` ticks into the song. */
export function lengthAt(project: Project, length: ChordLength, at: number) {
  const meter = tickToPosition(project.ppq, project.meterMap, at).meter;
  return lengthTicks(length, beatTicks(project.ppq, meter.den), barTicksFor(project.ppq, meter));
}

/** Notes for the current settings in `key`, starting at 0: a block chord or an arpeggio. */
export function chordNotes(c: ChordSettings, key: Key | null, length: number, ppq: number, velocity: number): ChordNote[] {
  const { root, typeId } = resolveDegree(key, degreeOf(c));
  const pitches = chordPitches(root, typeId, c.octave, c.inversion);
  if (c.mode === "chord") return blockChord(pitches, length, velocity);
  return arpeggio(arpSequence(pitches, c.pattern, c.range), rollGridTicks(ppq, c.rate), length, velocity);
}

/** What Add would put in the loop now: the chord or arpeggio at the insert marker, in pattern ticks. */
export function pendingChord(t: RollTarget, c: ChordSettings, insertTick: number, velocity: number): ChordNote[] {
  const at = t.clip.startTick + insertTick;
  const notes = chordNotes(c, keyAt(t.project, at), lengthAt(t.project, c.length, at), t.project.ppq, velocity);
  return notes.map((n) => ({ ...n, startTick: n.startTick + insertTick }));
}
