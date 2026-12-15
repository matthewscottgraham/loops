import { describe, expect, it } from "vitest";
import { createDemoProject } from "../../model/demoProject";
import { emptyProject } from "../../files/projectFile";
import { previewLanes, snapAtOrBefore, type Drag } from "./previewClips";
import type { Project } from "../../model/types";

const previewClips = (p: Project, drag: Drag | null) => previewLanes(p, drag).clips;

describe("track lane helpers", () => {
  it("snaps to the grid line at or before the pointer", () => {
    const p = emptyProject(); // 4/4, 960 ticks per beat
    expect(snapAtOrBefore(p, 1919, "beat")).toBe(960);
    expect(snapAtOrBefore(p, 1921, "beat")).toBe(1920);
    expect(snapAtOrBefore(p, 3839, "bar")).toBe(0);
    expect(snapAtOrBefore(p, 1234.4, "off")).toBe(1234);
  });

  it("previews a move without changing the project", () => {
    const p = createDemoProject();
    const c = p.clips[0];
    const shown = previewClips(p, { kind: "move", ids: [c.id], dTick: 3840, dTrack: 0, copy: false });
    expect(shown.find((x) => x.id === c.id)).toMatchObject({ startTick: c.startTick + 3840, dragging: true });
    expect(p.clips[0].startTick).toBe(c.startTick);
  });

  it("previews an Alt-drag copy as a ghost beside the original", () => {
    const p = createDemoProject();
    const c = p.clips[0];
    const shown = previewClips(p, { kind: "move", ids: [c.id], dTick: 3840, dTrack: 0, copy: true });
    expect(shown).toHaveLength(p.clips.length + 1);
    expect(shown.find((x) => x.id === `ghost:${c.id}`)).toMatchObject({ ghost: true, startTick: c.startTick + 3840 });
  });

  it("previews a longer loop on every linked clip, pushed along", () => {
    const p = createDemoProject();
    const bass = p.clips.filter((c) => p.patterns[c.patternId].name === "Bass line");
    const last = bass[1];
    const shown = previewLanes(p, { kind: "resize", id: last.id, tick: last.startTick + 6 * 3840, min: 3840 });
    expect(shown.patterns[last.patternId].lengthTicks).toBe(6 * 3840);
    expect(shown.clips.filter((c) => c.patternId === last.patternId).map((c) => [c.startTick / 3840, c.lengthTicks / 3840])).toEqual([[0, 6], [6, 6]]);
    expect(p.patterns[last.patternId].lengthTicks).toBe(4 * 3840);
  });
});
