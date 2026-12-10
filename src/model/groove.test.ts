import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { humanizeNotes, scaleStep, strumNotes, transposeInScale } from "./groove";
import { quantizeNotes, swungTick } from "./notes";
import { PPQ, type Note, type Project } from "./types";
import { createDemoProject } from "./demoProject";

const S16 = PPQ / 4;

function withNotes(notes: Omit<Note, "id">[]): Project {
  const p = createDemoProject();
  p.patterns = { pat: { id: "pat", name: "L", lengthTicks: PPQ * 4, notes: notes.map((n, i) => ({ ...n, id: `n${i}` })) } };
  p.clips = [{ id: "c", trackId: p.tracks[1].id, patternId: "pat", startTick: 0, lengthTicks: PPQ * 4, offsetTicks: 0 }];
  return p;
}
const note = (startTick: number, pitch = 60, durationTicks = 100, velocity = 100) => ({ startTick, pitch, durationTicks, velocity });
const ids = (p: Project) => p.patterns.pat.notes.map((n) => n.id);

describe("swing", () => {
  it("pushes every second grid step late", () => {
    expect([0, 1, 2, 3].map((i) => swungTick(i * S16 + 7, S16, 0.5))).toEqual([0, S16, 2 * S16, 3 * S16]);
    expect([0, 1, 2, 3].map((i) => swungTick(i * S16, S16, 0.75))).toEqual([0, S16 + S16 / 2, 2 * S16, 3 * S16 + S16 / 2]);
    // Clamped to 75%.
    expect(swungTick(S16, S16, 0.9)).toBe(S16 + S16 / 2);
  });

  it("quantizing with swing lands off-beats late, and doing it again changes nothing", () => {
    const p = withNotes([note(10), note(S16 - 20, 62), note(2 * S16 + 5, 64), note(3 * S16, 65)]);
    const once = produce(p, (d) => quantizeNotes(d, "pat", ids(p), S16, { swing: 2 / 3 }));
    const starts = once.patterns.pat.notes.map((n) => n.startTick);
    expect(starts).toEqual([0, S16 + 80, 2 * S16, 3 * S16 + 80]);
    const twice = produce(once, (d) => quantizeNotes(d, "pat", ids(once), S16, { swing: 2 / 3 }));
    expect(twice.patterns.pat.notes.map((n) => n.startTick)).toEqual(starts);
  });
});

describe("humanize", () => {
  it("moves starts and velocities by up to the amounts, keeping ends", () => {
    const p = withNotes([note(S16, 60, 200, 100), note(0, 62, 200, 120)]);
    const rand = [1, 0, 0, 0.9999];
    let i = 0;
    const out = produce(p, (d) => humanizeNotes(d, "pat", ids(p), { timingTicks: 30, velocity: 10 }, () => rand[i++]));
    const [a, b] = [...out.patterns.pat.notes].sort((x, y) => x.pitch - y.pitch);
    expect(a).toMatchObject({ startTick: S16 + 30, durationTicks: 170, velocity: 90 });
    // Start can't go below 0; velocity stays within MIDI range.
    expect(b).toMatchObject({ startTick: 0, velocity: 127 });
  });
});

describe("strum", () => {
  it("spreads notes that start together, keeping their ends", () => {
    const p = withNotes([note(0, 64, 400), note(0, 60, 400), note(0, 67, 400), note(S16, 72)]);
    const up = produce(p, (d) => strumNotes(d, "pat", ids(p), 20, "up"));
    const at = (q: Project, pitch: number) => q.patterns.pat.notes.find((n) => n.pitch === pitch)!;
    expect([60, 64, 67].map((x) => at(up, x).startTick)).toEqual([0, 20, 40]);
    expect(at(up, 67).durationTicks).toBe(360);
    expect(at(up, 72).startTick).toBe(S16);
    const down = produce(p, (d) => strumNotes(d, "pat", ids(p), 20, "down"));
    expect([67, 64, 60].map((x) => at(down, x).startTick)).toEqual([0, 20, 40]);
  });
});

describe("moving by scale steps", () => {
  const C_MAJOR = { root: 0, scale: "major" };
  it("walks the scale", () => {
    expect(scaleStep(60, 1, C_MAJOR)).toBe(62); // C → D
    expect(scaleStep(64, 1, C_MAJOR)).toBe(65); // E → F
    expect(scaleStep(60, -1, C_MAJOR)).toBe(59); // C → B
    expect(scaleStep(60, 7, C_MAJOR)).toBe(72); // an octave
    expect(scaleStep(61, 1, C_MAJOR)).toBe(62); // C♯ → D
    expect(scaleStep(61, -1, C_MAJOR)).toBe(60); // C♯ → C
    expect(scaleStep(127, 1, C_MAJOR)).toBe(127);
  });

  it("turns a major third into a minor one where the scale says so", () => {
    const p = withNotes([note(0, 60), note(0, 64)]); // C E
    const out = produce(p, (d) => transposeInScale(d, "pat", ids(p), 1, C_MAJOR));
    expect([...out.patterns.pat.notes.map((n) => n.pitch)].sort()).toEqual([62, 65]); // D F
  });
});
