import { describe, expect, it } from "vitest";
import { createDemoProject } from "./demoProject";
import { compileAudition, compileMeters, compileProject } from "./compile";

describe("time signatures for the metronome", () => {
  it("turn each change's bar into a tick", () => {
    const p = { ...createDemoProject(), meterMap: [{ bar: 0, num: 4, den: 4 }, { bar: 2, num: 3, den: 4 }, { bar: 4, num: 6, den: 8 }] };
    const q = p.ppq;
    // Two bars of 4/4 (8 beats), then two of 3/4 (6 beats).
    expect(compileMeters(p)).toEqual([
      { tick: 0, num: 4, den: 4 },
      { tick: 8 * q, num: 3, den: 4 },
      { tick: 14 * q, num: 6, den: 8 },
    ]);
    expect(compileProject(p).meterMap).toEqual(compileMeters(p));
  });

  it("give an audition the time signature where its clip starts", () => {
    const base = createDemoProject();
    const clip = base.clips.find((c) => c.startTick > 0)!;
    const p = { ...base, meterMap: [{ bar: 0, num: 7, den: 8 }] };
    expect(compileAudition(p, clip.id)!.meterMap).toEqual([{ tick: 0, num: 7, den: 8 }]);
  });
});
