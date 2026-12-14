import { describe, expect, it } from "vitest";
import { findKey, pitchProfile } from "./keyFinder";
import { keyName } from "./scales";
import { PPQ, type Note } from "./types";

const BAR = PPQ * 4;

/** Notes one after another, `len` ticks each (a longer `len` for a pitch via [pitch, len]). */
function line(pitches: (number | [number, number])[], len = 240): Note[] {
  let t = 0;
  return pitches.map((p, i) => {
    const [pitch, d] = Array.isArray(p) ? p : [p, len];
    const n: Note = { id: `n${i}`, pitch, startTick: t, durationTicks: d, velocity: 100 };
    t += d;
    return n;
  });
}

const best = (notes: Note[]) => {
  const r = findKey(notes, BAR);
  return r && keyName(r.guesses[0].key);
};

describe("findKey", () => {
  it("finds a major scale's key", () => {
    expect(best(line([60, 62, 64, 65, 67, 69, 71, 72]))).toBe("C major");
    // E major: four sharps.
    expect(best(line([64, 66, 68, 69, 71, 73, 75, 76]))).toBe("E major");
  });

  it("tells a minor melody from its relative major by where it dwells", () => {
    // A minor arpeggio and line, resting on A and E.
    expect(best(line([[57, 960], 60, 64, [69, 960], 67, 65, 64, 62, 60, 59, [57, 960], [64, 480]]))).toBe("A minor");
  });

  it("finds a minor key from its raised leading tone", () => {
    // D harmonic minor: C♯ leads back to D.
    expect(best(line([62, 64, 65, 67, 69, 70, 73, [74, 960], 69, 65, [62, 960]]))).toBe("D minor");
  });

  it("follows the notes held longest", () => {
    // A G major triad held long, with passing notes.
    expect(best(line([[55, 1920], [59, 960], [62, 960], 60, 57, [67, 960], 66]))).toBe("G major");
  });

  it("gives up with too few pitch classes", () => {
    expect(findKey(line([60, 67, 60, 67]), BAR)).toBeNull();
    expect(findKey([], BAR)).toBeNull();
  });

  it("lists the key and its relative first, then the next best", () => {
    const r = findKey(line([60, 62, 64, 65, 67, 69, 71, 72]), BAR)!;
    expect(r.guesses.map((g) => keyName(g.key)).slice(0, 2)).toEqual(["C major", "A minor"]);
    expect(r.guesses).toHaveLength(3);
  });

  it("takes the tonic from the bass on the downbeats: A–F–C–G is A minor", () => {
    // One bar each of A, F, C and G arpeggios: the same notes as C major.
    const bar = (root: number, third: number, fifth: number, at: number): Note[] =>
      [root, third, fifth, third].map((pitch, i) => ({ id: `${at}-${i}`, pitch, startTick: at + i * PPQ, durationTicks: PPQ, velocity: 100 }));
    const notes = [...bar(45, 48, 52, 0), ...bar(41, 45, 48, BAR), ...bar(48, 52, 55, 2 * BAR), ...bar(43, 47, 50, 3 * BAR)];
    const r = findKey(notes, BAR)!;
    expect(r.guesses.map((g) => keyName(g.key)).slice(0, 2)).toEqual(["A minor", "C major"]);
    expect(r.clear).toBe(true);
    // Starting on C instead tips it to C major.
    const fromC = [...bar(48, 52, 55, 0), ...bar(41, 45, 48, BAR), ...bar(45, 48, 52, 2 * BAR), ...bar(43, 47, 50, 3 * BAR)];
    expect(keyName(findKey(fromC, BAR)!.guesses[0].key)).toBe("C major");
  });

  it("counts octaves as the same pitch class and ignores empty notes", () => {
    const p = pitchProfile([...line([48, 60, 72]), { id: "z", pitch: 61, startTick: 0, durationTicks: 0, velocity: 1 }]);
    expect(p[0]).toBe(720);
    expect(p[1]).toBe(0);
  });
});
