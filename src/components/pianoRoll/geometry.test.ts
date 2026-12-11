import { describe, expect, it } from "vitest";
import { createDemoProject } from "../../model/demoProject";
import type { Note } from "../../model/types";
import { displayNotes, hitTest, marqueeSelection, minLength, pitchAtY, selectionWithDrag } from "./geometry";
import type { Geometry } from "./types";

// 1 px per tick, 10 px rows: note x = startTick, row y = (127 - pitch) * 10.
const g: Geometry = { ppq: 960, ppt: 1, rowH: 10, barT: 3840, beatT: 960, gridT: 240, L: 3840, contentW: 4000, contentH: 1280, keysW: 52 };
const note = (id: string, pitch: number, startTick: number, durationTicks: number): Note => ({ id, pitch, startTick, durationTicks, velocity: 100 });
const rowY = (pitch: number) => (127 - pitch) * g.rowH + 5;

describe("piano roll geometry", () => {
  it("maps y to pitch, clamped to MIDI range", () => {
    expect(pitchAtY(rowY(60), g)).toBe(60);
    expect(pitchAtY(-50, g)).toBe(127);
    expect(pitchAtY(99999, g)).toBe(0);
  });

  it("hit-tests note bodies and edges, topmost first", () => {
    const notes = [note("a", 60, 100, 200), note("b", 60, 150, 200)];
    expect(hitTest(notes, 120, rowY(60), g, false)).toMatchObject({ note: { id: "a" }, zone: "body" });
    expect(hitTest(notes, 200, rowY(60), g, false)).toMatchObject({ note: { id: "b" }, zone: "body" }); // overlap: later wins
    expect(hitTest(notes, 347, rowY(60), g, false)?.zone).toBe("end");
    expect(hitTest(notes, 151, rowY(60), g, false)?.zone).toBe("start");
    expect(hitTest(notes, 120, rowY(61), g, false)).toBeNull();
    expect(hitTest(notes, 99, rowY(60), g, false)).toBeNull();
  });

  it("gives fingers wider edge zones", () => {
    const notes = [note("a", 60, 100, 200)];
    expect(hitTest(notes, 291, rowY(60), g, false)?.zone).toBe("body");
    expect(hitTest(notes, 291, rowY(60), g, true)?.zone).toBe("end");
  });

  it("selects notes the marquee touches, keeping the base selection", () => {
    const notes = [note("a", 60, 0, 100), note("b", 62, 500, 100), note("c", 40, 0, 100)];
    const box = { x0: 50, y0: rowY(63), x1: 520, y1: rowY(60), base: ["z"] };
    expect(marqueeSelection(notes, box, g).sort()).toEqual(["a", "b", "z"]);
  });

  it("previews drags without changing the project", () => {
    const project = createDemoProject();
    const pattern = Object.values(project.patterns).find((p) => p.notes.length >= 2)!;
    const [first, second] = pattern.notes;
    const erased = displayNotes(project, pattern.id, { kind: "erase", ids: new Set([first.id]) });
    expect(erased.map((n) => n.id)).not.toContain(first.id);
    const moved = displayNotes(project, pattern.id, { kind: "move", ids: [second.id], dTick: 0, dPitch: 1, copy: false });
    expect(moved.find((n) => n.id === second.id)?.pitch).toBe(second.pitch + 1);
    expect(project.patterns[pattern.id].notes).toBe(pattern.notes);
  });

  it("shows copies and new notes as the selection while dragging", () => {
    expect([...selectionWithDrag(["a"], null)]).toEqual(["a"]);
    expect([...selectionWithDrag(["a"], { kind: "move", ids: ["a"], dTick: 0, dPitch: 0, copy: true })]).toEqual(["a~copy"]);
    expect([...selectionWithDrag([], { kind: "draw", note: note("n", 60, 0, 10) })]).toEqual(["n"]);
  });

  it("keeps a minimum note length", () => {
    expect(minLength({ ...g, gridT: 1 })).toBe(10);
    expect(minLength(g)).toBe(120);
  });
});
