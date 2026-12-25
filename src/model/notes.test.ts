import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { compileAudition } from "./compile";
import { createDemoProject } from "./demoProject";
import {
  addNote,
  copyNotes,
  copyNotesToClipboard,
  deleteNotes,
  duplicateNotes,
  humanizeVelocities,
  moveNotes,
  pasteNotes,
  quantizeNotes,
  resizeNotes,
  rollGridTicks,
  setVelocities,
} from "./notes";
import { setPatternLength } from "./clips";
import { inScale, pitchName } from "./scales";
import { PPQ, type Project } from "./types";

const BAR = PPQ * 4;
const Q = PPQ;

function project(): Project {
  const p = createDemoProject();
  p.tracks = [p.tracks[1]];
  p.patterns = {
    pat: {
      id: "pat",
      name: "Loop",
      lengthTicks: BAR,
      notes: [
        { id: "a", pitch: 60, startTick: 0, durationTicks: Q, velocity: 100 },
        { id: "b", pitch: 62, startTick: Q, durationTicks: Q, velocity: 90 },
      ],
    },
  };
  p.clips = [{ id: "c1", trackId: p.tracks[0].id, patternId: "pat", startTick: 0, lengthTicks: BAR, offsetTicks: 0 }];
  return p;
}

const edit = (p: Project, fn: (d: Project) => void) => produce(p, fn);
const notes = (p: Project) => p.patterns.pat.notes.map((n) => `${n.id}:${n.pitch}@${n.startTick}+${n.durationTicks}`);

describe("note editing", () => {
  it("adds notes in order and trims same-pitch notes they land on", () => {
    let p = edit(project(), (d) => void addNote(d, "pat", { pitch: 60, startTick: Q / 2, durationTicks: Q, velocity: 80 }, "n"));
    expect(notes(p)).toEqual(["a:60@0+480", "n:60@480+960", "b:62@960+960"]);
    // A note starting inside the new one is removed.
    p = edit(p, (d) => void addNote(d, "pat", { pitch: 62, startTick: Q / 2, durationTicks: Q * 2, velocity: 80 }, "m"));
    expect(notes(p)).toEqual(["a:60@0+480", "n:60@480+960", "m:62@480+1920"]);
  });

  it("moves a group, clamped to tick 0 and the pitch range", () => {
    const p = edit(project(), (d) => moveNotes(d, "pat", ["a", "b"], -Q * 3, 200));
    expect(notes(p)).toEqual(["a:125@0+960", "b:127@960+960"]);
  });

  it("copies with alt-drag and duplicates after the selection", () => {
    let p = edit(project(), (d) => void copyNotes(d, "pat", ["a"], 0, 12, ["a2"]));
    expect(notes(p)).toContain("a2:72@0+960");
    p = edit(project(), (d) => void duplicateNotes(d, "pat", ["a", "b"], Q, ["x", "y"]));
    expect(notes(p)).toEqual(["a:60@0+960", "b:62@960+960", "x:60@1920+960", "y:62@2880+960"]);
  });

  it("resizes either edge with a minimum length", () => {
    let p = edit(project(), (d) => resizeNotes(d, "pat", ["a"], "end", -Q * 5, 60));
    expect(notes(p)[0]).toBe("a:60@0+60");
    p = edit(project(), (d) => resizeNotes(d, "pat", ["b"], "start", Q / 2));
    expect(notes(p)[1]).toBe("b:62@1440+480");
    p = edit(project(), (d) => resizeNotes(d, "pat", ["b"], "start", -Q * 3));
    expect(notes(p)[1]).toBe("b:62@0+1920");
  });

  it("quantizes starts (keeping ends) or starts and lengths", () => {
    const loose = edit(project(), (d) => {
      d.patterns.pat.notes[0].startTick = 130;
      d.patterns.pat.notes[0].durationTicks = 300;
    });
    const g = rollGridTicks(PPQ, "1/8");
    expect(notes(edit(loose, (d) => quantizeNotes(d, "pat", ["a"], g)))[0]).toBe("a:60@0+430");
    expect(notes(edit(loose, (d) => quantizeNotes(d, "pat", ["a"], g, { lengths: true })))[0]).toBe("a:60@0+480");
  });

  it("sets and clamps velocities, deletes notes", () => {
    const p = edit(project(), (d) => {
      setVelocities(d, "pat", { a: 200, b: 0 });
      deleteNotes(d, "pat", ["b"]);
    });
    expect(p.patterns.pat.notes).toEqual([expect.objectContaining({ id: "a", velocity: 127 })]);
  });

  it("humanizes velocities by up to the amount either way, inside 1-127", () => {
    // random() 0 is the full amount down, 1 the full amount up.
    const down = edit(project(), (d) => humanizeVelocities(d, "pat", ["a", "b"], 10, () => 0));
    expect(down.patterns.pat.notes.map((n) => n.velocity)).toEqual([90, 80]);
    const up = edit(project(), (d) => humanizeVelocities(d, "pat", ["a"], 10, () => 1));
    expect(up.patterns.pat.notes.map((n) => n.velocity)).toEqual([110, 90]);
    // Nothing leaves the range, whatever the amount.
    const far = edit(project(), (d) => humanizeVelocities(d, "pat", ["a", "b"], 400, () => 0));
    expect(far.patterns.pat.notes.map((n) => n.velocity)).toEqual([1, 1]);
  });

  it("copies and pastes relative to the first note", () => {
    const data = copyNotesToClipboard(project(), "pat", ["b"])!;
    const p = edit(project(), (d) => void pasteNotes(d, "pat", data, Q * 3, ["z"]));
    expect(notes(p)).toContain("z:62@2880+960");
  });
});

describe("loop length", () => {
  it("grows its clips, pushing later ones along", () => {
    const base = edit(project(), (d) => {
      d.clips.push({ ...d.clips[0], id: "c2", startTick: BAR * 2, });
      d.clips.push({ ...d.clips[0], id: "c3", startTick: BAR * 5 });
    });
    const p = edit(base, (d) => setPatternLength(d, "pat", BAR * 4));
    expect(p.patterns.pat.lengthTicks).toBe(BAR * 4);
    expect(p.clips.map((c) => [c.startTick / BAR, c.lengthTicks / BAR])).toEqual([[0, 4], [4, 4], [8, 4]]);
  });
});

describe("grids and scales", () => {
  it("has straight and triplet grids", () => {
    expect(rollGridTicks(PPQ, "1/16")).toBe(240);
    expect(rollGridTicks(PPQ, "1/8T")).toBe(320);
    expect(rollGridTicks(PPQ, "1/4T")).toBe(640);
  });

  it("knows scales", () => {
    const aMinor = { root: 9, scale: "minor" };
    expect(pitchName(60)).toBe("C4");
    expect(inScale(61, aMinor)).toBe(false);
  });
});

describe("audition", () => {
  it("plays one pass of the loop at the tempo where the clip starts", () => {
    const p = edit(project(), (d) => {
      d.tempoMap = [{ tick: 0, bpm: 100 }, { tick: BAR, bpm: 140 }];
      d.clips[0].startTick = BAR * 2;
      d.clips[0].lengthTicks = BAR / 2;
      d.tracks[0].mute = true;
    });
    const m = compileAudition(p, "c1")!;
    expect(m.tempoMap).toEqual([{ tick: 0, bpm: 140 }]);
    expect(m.loopRegion).toEqual({ startTick: 0, endTick: BAR });
    expect(m.tracks[0].mute).toBe(false);
    expect(m.tracks[0].notes.map((n) => n.tick)).toEqual([0, Q]);
  });
});

describe("grid labels", () => {
  it("spell out triplets", async () => {
    const { gridLabel } = await import("./notes");
    expect(gridLabel("1/8T")).toBe("1/8 triplet");
    expect(gridLabel("1/16")).toBe("1/16");
  });
});
