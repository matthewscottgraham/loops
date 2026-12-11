import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { addChordPart, chordPartNotes, chordPartToNotes, patternNotes, setChordRhythm, setHit, updateChordPart } from "./chordParts";
import { emptyProject } from "../files/projectFile";
import { PPQ, type Project } from "./types";

const BAR = PPQ * 4;
const C = { root: 0, typeId: "maj", inversion: 0, octave: 4 };
const F = { root: 5, typeId: "maj", inversion: 0, octave: 4 };

function loop(): Project {
  const p = emptyProject();
  p.patterns.pat = { id: "pat", name: "Loop", lengthTicks: 2 * BAR, notes: [] };
  return produce(p, (d) => {
    addChordPart(d, "pat", { id: "c", ...C, startTick: 0, lengthTicks: BAR });
    addChordPart(d, "pat", { id: "f", ...F, startTick: BAR, lengthTicks: BAR });
  });
}
const notes = (p: Project) => chordPartNotes(p.patterns.pat).map((n) => `${n.pitch}@${n.startTick}+${n.durationTicks}`);

describe("chord parts", () => {
  it("hold each chord when there's no rhythm", () => {
    expect(notes(loop())).toEqual([`60@0+${BAR}`, `64@0+${BAR}`, `67@0+${BAR}`, `65@${BAR}+${BAR}`, `69@${BAR}+${BAR}`, `72@${BAR}+${BAR}`]);
  });

  it("strike the chord under each hit until the next", () => {
    const p = produce(loop(), (d) => {
      setHit(d, "pat", 0, 100);
      setHit(d, "pat", 2 * PPQ, 100);
      setHit(d, "pat", BAR, 100);
    });
    const n = chordPartNotes(p.patterns.pat);
    expect(n.filter((x) => x.startTick === 0).map((x) => x.durationTicks)).toEqual([2 * PPQ - 12, 2 * PPQ - 12, 2 * PPQ - 12]);
    expect(n.filter((x) => x.startTick === BAR).map((x) => x.pitch)).toEqual([65, 69, 72]);
  });

  it("play the next arpeggio note on each hit", () => {
    const p = produce(loop(), (d) => {
      setChordRhythm(d, "pat", { style: "arp" });
      for (let i = 0; i < 4; i++) setHit(d, "pat", i * PPQ, 100);
    });
    expect(chordPartNotes(p.patterns.pat).map((n) => n.pitch)).toEqual([60, 64, 67, 60]);
  });

  it("keep chords from overlapping", () => {
    const p = produce(loop(), (d) => updateChordPart(d, "pat", "f", { startTick: BAR / 2 }));
    expect(p.patterns.pat.chords!.map((c) => [c.id, c.startTick, c.lengthTicks])).toEqual([
      ["c", 0, BAR / 2],
      ["f", BAR / 2, BAR],
    ]);
  });

  it("play with the loop's notes, and can be written out as notes", () => {
    const p = loop();
    expect(patternNotes(p.patterns.pat)).toHaveLength(6);
    const q = produce(p, (d) => chordPartToNotes(d, "pat", ["a", "b", "c", "d", "e", "f"]));
    expect(q.patterns.pat.notes).toHaveLength(6);
    expect(q.patterns.pat.chords).toEqual([]);
  });
});
