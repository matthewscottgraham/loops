import { describe, expect, it } from "vitest";
import { createDemoProject } from "../../model/demoProject";
import { emptyProject } from "../../files/projectFile";
import { previewClips, snapAtOrBefore } from "./previewClips";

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

  it("previews trimming the start: the loop keeps its place in time", () => {
    const p = createDemoProject();
    const c = p.clips[0];
    const shown = previewClips(p, { kind: "resize", id: c.id, edge: "start", tick: c.startTick + 960 })[0];
    expect(shown).toMatchObject({ startTick: c.startTick + 960, lengthTicks: c.lengthTicks - 960, offsetTicks: c.offsetTicks + 960 });
  });
});
