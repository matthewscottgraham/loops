import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { addChordPart, chordPartNotes, chordPartToNotes, copyChordParts, loopKeyAt, pasteChordParts, patternNotes, setChordRhythm, setHit, updateChordPart } from "./chordParts";
import { addTrack } from "./actions";
import { compileProject } from "./compile";
import { setKeyAt } from "./keys";
import type { Key } from "./scales";
import { emptyProject } from "../files/projectFile";
import { PPQ, type Project } from "./types";

const BAR = PPQ * 4;
const deg = (degree: number) => ({ degree, shift: 0, quality: null, seventh: false, inversion: 0, octave: 4 });
/** I and IV: C and F in C major. */
const C = deg(0);
const F = deg(3);
const IN_C: Key = { root: 0, scale: "major" };
const inC = () => IN_C;

function loop(): Project {
  const p = emptyProject();
  p.patterns.pat = { id: "pat", name: "Loop", lengthTicks: 2 * BAR, notes: [] };
  return produce(p, (d) => {
    addChordPart(d, "pat", { id: "c", ...C, startTick: 0, lengthTicks: BAR });
    addChordPart(d, "pat", { id: "f", ...F, startTick: BAR, lengthTicks: BAR });
  });
}
const notes = (p: Project, keyFor = inC) => chordPartNotes(p.patterns.pat, keyFor).map((n) => `${n.pitch}@${n.startTick}+${n.durationTicks}`);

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
    const n = chordPartNotes(p.patterns.pat, inC);
    expect(n.filter((x) => x.startTick === 0).map((x) => x.durationTicks)).toEqual([2 * PPQ - 12, 2 * PPQ - 12, 2 * PPQ - 12]);
    expect(n.filter((x) => x.startTick === BAR).map((x) => x.pitch)).toEqual([65, 69, 72]);
  });

  it("play the next arpeggio note on each hit", () => {
    const p = produce(loop(), (d) => {
      setChordRhythm(d, "pat", { style: "arp" });
      for (let i = 0; i < 4; i++) setHit(d, "pat", i * PPQ, 100);
    });
    expect(chordPartNotes(p.patterns.pat, inC).map((n) => n.pitch)).toEqual([60, 64, 67, 60]);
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
    expect(patternNotes(p.patterns.pat, inC)).toHaveLength(6);
    const q = produce(p, (d) => chordPartToNotes(d, "pat", ["a", "b", "c", "d", "e", "f"], inC));
    expect(q.patterns.pat.notes).toHaveLength(6);
    expect(q.patterns.pat.chords).toEqual([]);
  });

  it("take their notes from the key: I IV in G is G and C", () => {
    const inG = () => ({ root: 7, scale: "major" });
    expect(notes(loop(), inG).map((n) => n.split("@")[0])).toEqual(["67", "71", "74", "60", "64", "67"]);
  });

  it("follow a key change at a bar when the song plays", () => {
    const p = produce(loop(), (d) => {
      addTrack(d, { isDrum: false, id: "t" });
      d.clips.push({ id: "clip", trackId: "t", patternId: "pat", startTick: 0, lengthTicks: 4 * BAR, offsetTicks: 0 });
      d.key = IN_C;
      setKeyAt(d, 2 * BAR, { root: 2, scale: "major" });
    });
    const roots = compileProject(p)
      .tracks.flatMap((t) => t.notes)
      .filter((n) => n.tick % BAR === 0)
      .reduce((m, n) => m.set(n.tick, Math.min(m.get(n.tick) ?? 127, n.pitch)), new Map<number, number>());
    // C F, then (in D) D G.
    expect([...roots.values()]).toEqual([60, 65, 62, 67]);
    expect(chordPartNotes(p.patterns.pat, loopKeyAt(p, 2 * BAR))[0].pitch).toBe(62);
  });

  it("paste copied chords at a point, keeping their spacing and the loop's end", () => {
    const data = copyChordParts(loop().patterns.pat, ["c", "f"])!;
    expect(data.chords.map((c) => [c.degree, c.startTick])).toEqual([[0, 0], [3, BAR]]);
    // From halfway: C lands over the second half of the old C and F; F would start past the end.
    const p = produce(loop(), (d) => void pasteChordParts(d, "pat", data, BAR, ["c2", "f2"]));
    expect(p.patterns.pat.chords!.map((c) => [c.id, c.degree, c.startTick, c.lengthTicks])).toEqual([
      ["c", 0, 0, BAR],
      ["c2", 0, BAR, BAR],
    ]);
  });

  it("copy nothing when none of the chords are there", () => {
    expect(copyChordParts(loop().patterns.pat, ["missing"])).toBeNull();
  });
});
