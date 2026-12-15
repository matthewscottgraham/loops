import { describe, expect, it } from "vitest";
import { addPoint, clearLane, copyPoints, curveThrough, deletePoints, duplicateAutomation, isAutomated, laneControls, movedPoints, movePoint, pastePoints, setPointStep, shape, shiftAutomation, trackControls, valueAt, withPins } from "./automation";
import { addSection, deleteSection, duplicateSection } from "./arrange";
import { compileProject } from "./compile";
import { createDemoProject } from "./demoProject";
import { createProjectStore } from "./store";
import { PPQ, type AutoPoint, type Project, type Track } from "./types";
import { exportModel } from "../files/exportModel";
import { exportMidi } from "../files/midiExport";
import { readMidi } from "../files/smf";
import { FILE_FORMAT, parseProject, serializeProject } from "../files/projectFile";

const BAR = PPQ * 4;
const pts = (...p: [number, number, boolean?][]): AutoPoint[] => p.map(([tick, value, step]) => (step ? { tick, value, step } : { tick, value }));

function project(): Project {
  const p = createDemoProject();
  p.tracks = [{ ...p.tracks.find((t) => !t.isDrum)!, id: "keys" }, { ...p.tracks.find((t) => t.isDrum)!, id: "drums" }];
  p.patterns = {
    pat: { id: "pat", name: "Loop", lengthTicks: BAR, notes: [0, 1, 2, 3].map((b) => ({ id: `n${b}`, pitch: 60, startTick: b * PPQ, durationTicks: PPQ / 2, velocity: 100 })) },
  };
  p.clips = [
    { id: "a", trackId: "keys", patternId: "pat", startTick: 0, lengthTicks: 4 * BAR, offsetTicks: 0 },
    { id: "d", trackId: "drums", patternId: "pat", startTick: 0, lengthTicks: 4 * BAR, offsetTicks: 0 },
  ];
  p.loopRegion = null;
  p.sections = [];
  return p;
}

describe("a lane's value", () => {
  const lane = pts([100, 0.2], [200, 0.6, true], [300, 1]);
  it("holds before the first point and after the last", () => {
    expect(valueAt(lane, 0)).toBe(0.2);
    expect(valueAt(lane, 999)).toBe(1);
  });
  it("ramps between points, and holds after a step", () => {
    expect(valueAt(lane, 150)).toBeCloseTo(0.4);
    expect(valueAt(lane, 250)).toBe(0.6);
    expect(valueAt(lane, 300)).toBe(1);
  });
});

describe("turning a lane into CC messages", () => {
  it("starts with the value at 0 and sends only changes, at most every 64th note", () => {
    const out = laneControls(pts([0, 0], [BAR, 1]), 11, 4 * BAR, PPQ);
    expect(out[0]).toEqual({ tick: 0, controller: 11, value: 0 });
    expect(out.at(-1)).toEqual({ tick: BAR, controller: 11, value: 127 });
    const gaps = out.slice(1).map((c, i) => c.tick - out[i].tick);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(PPQ / 16);
    expect(out.length).toBeLessThanOrEqual(65);
    expect(new Set(out.map((c) => c.value)).size).toBe(out.length);
  });
  it("jumps at a step and sends nothing for a flat line", () => {
    expect(laneControls(pts([0, 0.5, true], [BAR, 1]), 10, 2 * BAR, PPQ).map((c) => [c.tick, c.value])).toEqual([
      [0, 64],
      [BAR, 127],
    ]);
    expect(laneControls(pts([0, 0.5], [BAR, 0.5]), 10, 2 * BAR, PPQ)).toHaveLength(1);
  });
});

describe("compiling automation", () => {
  it("sends a pitched track's lanes as CCs, and scales drum hits instead", () => {
    const p = project();
    p.tracks[0].automation = { pan: pts([0, 0], [BAR, 1]) };
    p.tracks[1].automation = { volume: pts([0, 1], [2 * BAR, 1, true], [2 * BAR + 1, 0.5]), pan: pts([0, 0]) };
    const m = compileProject(p);
    expect(m.tracks[0].controls!.every((c) => c.controller === 10)).toBe(true);
    expect(m.tracks[1].controls).toBeUndefined();
    const v = m.tracks[1].notes.map((n) => n.velocity);
    expect(v[0]).toBe(100);
    expect(v.at(-1)).toBe(50);
    expect(isAutomated(p.tracks[1], "pan")).toBe(false);
  });
  it("is part of the export: region slices start each lane at its value there", () => {
    const p = project();
    p.tracks[0].automation = { volume: pts([0, 0], [4 * BAR, 1]) };
    const m = exportModel(p, { startTick: 2 * BAR, endTick: 3 * BAR });
    const c = m.tracks[0].controls!;
    expect(c[0]).toEqual({ tick: 0, controller: 11, value: 64 });
    expect(c.every((x) => x.tick < BAR)).toBe(true);
  });
  it("is written to MIDI files", () => {
    const p = project();
    p.tracks[0].automation = { vibrato: pts([0, 0], [BAR, 1]) };
    const midi = readMidi(exportMidi(p));
    const ccs = midi.tracks.flat().filter((e) => e.type === "controller" && e.controller === 1);
    expect(ccs.length).toBeGreaterThan(10);
  });
});

describe("editing a lane", () => {
  it("adds, moves, steps, deletes and clears points, dropping the lane when empty", () => {
    const t = { ...project().tracks[0] } as Track;
    expect(addPoint(t, "pan", { tick: 200, value: 0.3 })).toBe(0);
    expect(addPoint(t, "pan", { tick: 100, value: 2 })).toBe(0);
    expect(t.automation!.pan).toEqual(pts([100, 1], [200, 0.3]));
    expect(movePoint(t, "pan", 0, { tick: 300, value: 0.5 })).toBe(1);
    setPointStep(t, "pan", 0, true);
    expect(t.automation!.pan).toEqual(pts([200, 0.3, true], [300, 0.5]));
    deletePoints(t, "pan", [0]);
    expect(t.automation!.pan).toHaveLength(1);
    clearLane(t, "pan");
    expect(t.automation).toBeUndefined();
    expect(trackControls(t, BAR, PPQ)).toEqual([]);
  });
});

describe("sections move automation with the music", () => {
  it("duplicating copies the section's points, and both play as before", () => {
    const p = project();
    p.tracks[0].automation = { volume: pts([0, 0], [2 * BAR, 1], [4 * BAR, 0]) };
    const before = (t: number) => valueAt(p.tracks[0].automation!.volume!, t);
    const orig = [0, BAR / 2, BAR, 2 * BAR - 1, 3 * BAR].map(before);
    addSection(p, 0, "A", "s1");
    addSection(p, 2 * BAR, "B", "s2");
    duplicateSection(p, "s1");
    const after = (t: number) => valueAt(p.tracks[0].automation!.volume!, t);
    expect([0, BAR / 2, BAR, 2 * BAR - 1].map(after)).toEqual(orig.slice(0, 4));
    expect([2 * BAR, 2.5 * BAR, 3 * BAR, 4 * BAR - 1].map(after)).toEqual(orig.slice(0, 4));
    expect(after(5 * BAR)).toBeCloseTo(orig[4]);
  });
  it("deleting removes its points and closes the gap without a jump", () => {
    const p = project();
    p.tracks[0].automation = { pan: pts([0, 0], [BAR, 0.25], [3 * BAR, 1]) };
    const lane = p.tracks[0].automation.pan!;
    const atEnd = valueAt(lane, 2 * BAR);
    addSection(p, BAR, "Mid", "m");
    addSection(p, 2 * BAR, "End", "e");
    deleteSection(p, "m");
    const now = p.tracks[0].automation!.pan!;
    expect(valueAt(now, BAR - 1)).toBeCloseTo(valueAt(lane, BAR - 1));
    expect(valueAt(now, BAR)).toBeCloseTo(atEnd);
    expect(valueAt(now, 2 * BAR)).toBe(1);
  });
  it("shifting by inserted bars moves later points", () => {
    const t = { ...project().tracks[0], automation: { pan: pts([0, 0], [BAR, 1]) } } as Track;
    shiftAutomation(t, BAR, BAR);
    expect(t.automation!.pan!.map((p) => p.tick)).toEqual([0, 2 * BAR]);
  });
  it("duplicateAutomation leaves tracks without lanes alone", () => {
    const t = { ...project().tracks[0] } as Track;
    duplicateAutomation(t, 0, BAR);
    expect(t.automation).toBeUndefined();
  });
});

describe("the project file with automation", () => {
  it("saves in the current format and loads it back", () => {
    const p = project();
    p.tracks[0].automation = { pan: pts([0, 0.1], [BAR, 0.9, true]) };
    const text = serializeProject(p);
    expect(JSON.parse(text).format).toBe(FILE_FORMAT);
    expect(FILE_FORMAT).toBeGreaterThanOrEqual(4);
    expect(parseProject(text).tracks).toEqual(p.tracks);
  });
  it("cleans up bad lanes", () => {
    const raw = JSON.parse(serializeProject(project()));
    raw.project.songs[0].tracks[0].automation = { pan: [{ tick: 50, value: 9 }, { tick: "x", value: 0.2 }, { tick: 10, value: 0.5 }], bogus: [{ tick: 0, value: 1 }], volume: [] };
    const back = parseProject(JSON.stringify(raw));
    expect(back.tracks[0].automation).toEqual({ pan: pts([10, 0.5], [50, 1]) });
  });
});

describe("which lanes are open", () => {
  it("is saved with the project, and only for real tracks and parameters", () => {
    const p = project();
    p.view = { lanes: { keys: ["pan", "volume"], drums: ["volume"] } };
    expect(parseProject(serializeProject(p)).view).toEqual(p.view);
    const raw = JSON.parse(serializeProject(project()));
    raw.project.songs[0].view = { lanes: { keys: ["pan", "pan", "bogus", 3], drums: ["pan"], gone: ["volume"] } };
    expect(parseProject(JSON.stringify(raw)).view).toEqual({ lanes: { keys: ["pan"] } });
    raw.project.songs[0].view = "nonsense";
    expect(parseProject(JSON.stringify(raw)).view).toBeUndefined();
  });
  it("changes without an undo step, and undo leaves it alone", () => {
    const store = createProjectStore(project());
    store.getState().edit("Rename", (d) => void (d.tracks[0].name = "Piano"));
    const before = store.getState().project;
    store.getState().setView((v) => void (v.lanes = { keys: ["volume"] }));
    expect(store.getState().project).not.toBe(before);
    expect(store.getState().past).toHaveLength(1);
    store.getState().undo();
    expect(store.getState().project.tracks[0].name).not.toBe("Piano");
    expect(store.getState().project.view).toEqual({ lanes: { keys: ["volume"] } });
  });
});

describe("curves", () => {
  it("keep both ends, never overshoot, and 0 is a straight line", () => {
    for (const c of [-1, -0.4, 0, 0.5, 1]) {
      expect(shape(0, c)).toBe(0);
      expect(shape(1, c)).toBe(1);
      let prev = 0;
      for (let x = 0.05; x <= 1; x += 0.05) {
        const v = shape(x, c);
        expect(v).toBeGreaterThanOrEqual(prev);
        expect(v).toBeLessThanOrEqual(1);
        prev = v;
      }
    }
    expect(shape(0.3, 0)).toBeCloseTo(0.3);
    expect(shape(0.5, 0.5)).toBeLessThan(0.5);
    expect(shape(0.5, -0.5)).toBeGreaterThan(0.5);
  });
  it("bend a segment through the value dragged to at its middle", () => {
    const c = curveThrough(0, 1, 0.2);
    expect(shape(0.5, c)).toBeCloseTo(0.2, 2);
    expect(curveThrough(0.5, 0.5, 0.9)).toBe(0);
    // Falling, but still high halfway: it starts slowly, so it bends the same way.
    expect(curveThrough(1, 0, 0.8)).toBeGreaterThan(0);
  });
  it("shape the lane, and so the CCs: an ease-in starts low", () => {
    const lane: AutoPoint[] = [{ tick: 0, value: 0, curve: 0.6 }, { tick: BAR, value: 1 }];
    expect(valueAt(lane, BAR / 2)).toBeLessThan(0.3);
    const ccs = laneControls(lane, 11, 2 * BAR, PPQ);
    expect(ccs.find((c) => c.tick >= BAR / 2)!.value).toBeLessThan(40);
  });
  it("survive a pin that splits them, within a CC step", () => {
    const lane: AutoPoint[] = [{ tick: 0, value: 0.1, curve: 0.7 }, { tick: 4 * BAR, value: 0.9 }];
    const pinned = withPins(lane, [BAR + 123]);
    expect(pinned.length).toBeGreaterThanOrEqual(3);
    expect(pinned.length).toBeLessThanOrEqual(8);
    for (let t = 0; t <= 4 * BAR; t += PPQ / 8) expect(Math.abs(valueAt(pinned, t) - valueAt(lane, t))).toBeLessThan(1 / 127);
  });
  it("move with a section that's duplicated", () => {
    const p = project();
    p.tracks[0].automation = { volume: [{ tick: 0, value: 0, curve: -0.5 }, { tick: 4 * BAR, value: 1 }] };
    const lane = p.tracks[0].automation.volume!;
    addSection(p, 0, "A", "a");
    addSection(p, 2 * BAR, "B", "b");
    duplicateSection(p, "a");
    const now = p.tracks[0].automation!.volume!;
    for (let t = 0; t < 2 * BAR; t += PPQ / 4) {
      expect(Math.abs(valueAt(now, t) - valueAt(lane, t))).toBeLessThan(1 / 127);
      expect(Math.abs(valueAt(now, t + 2 * BAR) - valueAt(lane, t))).toBeLessThan(1 / 127);
    }
  });
});

describe("editing many points", () => {
  const lane: AutoPoint[] = pts([0, 0.2], [BAR, 0.5], [2 * BAR, 0.8], [3 * BAR, 0.4]);
  it("moves a selection together, clamped to keep its shape", () => {
    const { points, indices } = movedPoints(lane, [1, 2], 0, 0.5);
    expect(points.map((p) => p.value)).toEqual([0.2, expect.closeTo(0.7), 1, 0.4]);
    expect(indices).toEqual([1, 2]);
    expect(movedPoints(lane, [0, 1], -BAR, 0).points[0].tick).toBe(0);
  });
  it("replaces the points it lands on", () => {
    const { points, indices } = movedPoints(lane, [0, 1], 2 * BAR, 0);
    expect(points.map((p) => p.tick)).toEqual([2 * BAR, 3 * BAR]);
    expect(points.map((p) => p.value)).toEqual([0.2, 0.5]);
    expect(indices).toEqual([0, 1]);
  });
  it("copies relative to the first point, and pastes in place of what's there", () => {
    const clip = copyPoints(lane, [1, 2]);
    expect(clip).toEqual(pts([0, 0.5], [BAR, 0.8]));
    const t = { ...project().tracks[0], automation: { pan: pts([0, 0], [4 * BAR, 1]) } } as Track;
    const before = valueAt(t.automation!.pan!, 2 * BAR - 1);
    const after = valueAt(t.automation!.pan!, 3 * BAR + 1);
    const idx = pastePoints(t, "pan", clip, 2 * BAR);
    const now = t.automation!.pan!;
    expect(idx.map((i) => now[i].tick)).toEqual([2 * BAR, 3 * BAR]);
    expect(valueAt(now, 2 * BAR - 1)).toBeCloseTo(before);
    expect(valueAt(now, 3 * BAR + 1)).toBeCloseTo(after);
  });
  it("pastes a volume shape into another lane as it is", () => {
    const t = { ...project().tracks[0] } as Track;
    pastePoints(t, "reverb", copyPoints(lane, [0, 1, 2, 3]), BAR);
    expect(t.automation!.reverb!.map((p) => [p.tick, p.value])).toEqual(lane.map((p) => [p.tick + BAR, p.value]));
  });
  it("keeps curves and drops bad ones when loading a file", () => {
    const p = project();
    p.tracks[0].automation = { pan: [{ tick: 0, value: 0.1, curve: 0.25 }, { tick: BAR, value: 0.9 }] };
    expect(parseProject(serializeProject(p)).tracks[0].automation).toEqual(p.tracks[0].automation);
    const raw = JSON.parse(serializeProject(p));
    raw.project.songs[0].tracks[0].automation.pan[0].curve = 9;
    raw.project.songs[0].tracks[0].automation.pan[1].curve = "x";
    expect(parseProject(JSON.stringify(raw)).tracks[0].automation!.pan).toEqual([{ tick: 0, value: 0.1, curve: 1 }, { tick: BAR, value: 0.9 }]);
  });
});
