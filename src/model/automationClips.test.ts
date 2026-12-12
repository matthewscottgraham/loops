import { describe, expect, it } from "vitest";
import { valueAt } from "./automation";
import { copyClips, copyToClipboard, deleteClips, duplicateClips, moveClips, pasteClipboard, resizeClip, splitClips } from "./clips";
import { createDemoProject } from "./demoProject";
import { createProjectStore } from "./store";
import { PPQ, type AutoPoint, type Project } from "./types";
import { parseProject, serializeProject } from "../files/projectFile";

const BAR = PPQ * 4;
const STEP = 1 / 127;

/** Keys with two touching one-bar clips at bars 2 and 3 and one at bar 6; drums with one clip. */
function project(): Project {
  const p = createDemoProject();
  p.tracks = [{ ...p.tracks.find((t) => !t.isDrum)!, id: "keys", pan: 0.5 }, { ...p.tracks.find((t) => t.isDrum)!, id: "drums" }];
  p.patterns = { pat: { id: "pat", name: "Loop", lengthTicks: BAR, notes: [] } };
  p.clips = [
    { id: "a", trackId: "keys", patternId: "pat", startTick: BAR, lengthTicks: BAR, offsetTicks: 0 },
    { id: "b", trackId: "keys", patternId: "pat", startTick: 2 * BAR, lengthTicks: BAR, offsetTicks: 0 },
    { id: "c", trackId: "keys", patternId: "pat", startTick: 5 * BAR, lengthTicks: BAR, offsetTicks: 0 },
    { id: "d", trackId: "drums", patternId: "pat", startTick: 0, lengthTicks: BAR, offsetTicks: 0 },
  ];
  p.loopRegion = null;
  p.sections = [];
  p.view = undefined;
  // A curved swell across clips a and b, a level before and after.
  p.tracks[0].automation = {
    pan: [
      { tick: 0, value: 0.2 },
      { tick: BAR + PPQ, value: 0.3, curve: 0.5 },
      { tick: 2 * BAR + PPQ, value: 0.9 },
      { tick: 4 * BAR, value: 0.4 },
      { tick: 8 * BAR, value: 0.6 },
    ],
    volume: [{ tick: BAR + PPQ, value: 0.5 }],
  };
  return p;
}

const lane = (p: Project, track: string, param: "pan" | "volume" | "reverb") => p.tracks.find((t) => t.id === track)!.automation?.[param] ?? [];
const near = (a: AutoPoint[], ta: number, b: AutoPoint[], tb: number) => Math.abs(valueAt(a, ta) - valueAt(b, tb)) < STEP;

describe("automation follows clips", () => {
  it("moves with the clips it's under, curves included", () => {
    const p = project();
    const before = structuredClone(lane(p, "keys", "pan"));
    moveClips(p, ["a", "b"], 3 * BAR, 0);
    const after = lane(p, "keys", "pan");
    for (let t = BAR; t < 3 * BAR; t += PPQ / 8) expect(near(after, t + 3 * BAR, before, t)).toBe(true);
    expect(after.some((pt) => pt.curve)).toBe(true);
  });

  it("leaves the line outside both spans as it was", () => {
    const p = project();
    const before = structuredClone(lane(p, "keys", "pan"));
    moveClips(p, ["a", "b"], 4 * BAR, 0);
    const after = lane(p, "keys", "pan");
    for (const t of [0, BAR - 1, 3 * BAR, 4 * BAR, 5 * BAR - 1, 7 * BAR, 8 * BAR, 9 * BAR]) expect(near(after, t, before, t)).toBe(true);
    // Where the clips were, the line ramps between the values either side.
    expect(valueAt(after, 2 * BAR)).toBeCloseTo((valueAt(before, BAR - 1) + valueAt(before, 3 * BAR)) / 2, 1);
  });

  it("carries a fade across touching clips whole", () => {
    const p = project();
    const before = structuredClone(lane(p, "keys", "pan"));
    moveClips(p, ["a", "b"], 3 * BAR, 0);
    const after = lane(p, "keys", "pan");
    expect(near(after, 5 * BAR, before, 2 * BAR)).toBe(true);
    expect(near(after, 5 * BAR + PPQ, before, 2 * BAR + PPQ)).toBe(true);
  });

  it("works when the move lands on its own old place", () => {
    const p = project();
    const before = structuredClone(lane(p, "keys", "pan"));
    moveClips(p, ["a", "b"], BAR / 2, 0);
    const after = lane(p, "keys", "pan");
    for (let t = BAR; t < 3 * BAR; t += PPQ / 4) expect(near(after, t + BAR / 2, before, t)).toBe(true);
  });

  it("copies with copies and duplicates, leaving the source alone", () => {
    const p = project();
    const before = structuredClone(lane(p, "keys", "pan"));
    copyClips(p, ["a"], 5 * BAR, 0);
    const after = lane(p, "keys", "pan");
    for (let t = 0; t < 4 * BAR; t += PPQ / 4) expect(near(after, t, before, t)).toBe(true);
    for (let t = BAR; t < 2 * BAR; t += PPQ / 4) expect(near(after, t + 5 * BAR, before, t)).toBe(true);

    const q = project();
    duplicateClips(q, ["a", "b"]);
    const dup = lane(q, "keys", "pan");
    for (let t = BAR; t < 3 * BAR; t += PPQ / 4) expect(near(dup, t + 2 * BAR, before, t)).toBe(true);
  });

  it("pastes with clips, onto a drum track as volume only", () => {
    const p = project();
    const data = copyToClipboard(p, ["a"])!;
    deleteClips(p, ["a"]);
    pasteClipboard(p, data, "drums", 6 * BAR);
    expect(lane(p, "drums", "pan")).toEqual([]);
    expect(valueAt(lane(p, "drums", "volume"), 6 * BAR + PPQ)).toBeCloseTo(0.5);
    // Before the pasted span, the drum track's volume still rests at full.
    expect(valueAt(lane(p, "drums", "volume"), 6 * BAR - 1)).toBe(1);
  });

  it("stays put for delete, trim, resize and split", () => {
    const p = project();
    const before = structuredClone(p.tracks[0].automation);
    deleteClips(p, ["c"]);
    resizeClip(p, "a", "start", BAR + PPQ, PPQ);
    resizeClip(p, "b", "end", 2 * BAR + PPQ * 2, PPQ);
    splitClips(p, ["a"], BAR + 2 * PPQ);
    expect(p.tracks[0].automation).toEqual(before);
  });

  it("stays put when a clip with nothing under it moves", () => {
    const p = project();
    p.tracks[0].automation = { pan: [{ tick: 0, value: 0.1 }, { tick: 8 * BAR, value: 0.9 }] };
    const before = structuredClone(p.tracks[0].automation);
    moveClips(p, ["c"], BAR, 0);
    expect(p.tracks[0].automation).toEqual(before);
  });

  it("stays put with the toggle off, which is saved with the project but isn't an undo step", () => {
    const store = createProjectStore(project());
    store.getState().setView((v) => void (v.automationFollows = false));
    expect(store.getState().past).toHaveLength(0);
    const before = structuredClone(store.getState().project.tracks[0].automation);
    store.getState().edit("Move", (d) => moveClips(d, ["a"], 3 * BAR, 0));
    expect(store.getState().project.tracks[0].automation).toEqual(before);
    const loaded = parseProject(serializeProject(store.getState().project));
    expect(loaded.view?.automationFollows).toBe(false);
    expect(parseProject(serializeProject(project())).view?.automationFollows).toBeUndefined();
  });

  it("undoes in one step with the move", () => {
    const store = createProjectStore(project());
    const before = structuredClone(store.getState().project.tracks[0].automation);
    store.getState().edit("Move clips", (d) => moveClips(d, ["a", "b"], 3 * BAR, 0));
    expect(store.getState().project.tracks[0].automation).not.toEqual(before);
    store.getState().undo();
    expect(store.getState().project.tracks[0].automation).toEqual(before);
    expect(store.getState().project.clips.find((c) => c.id === "a")!.startTick).toBe(BAR);
  });
});
