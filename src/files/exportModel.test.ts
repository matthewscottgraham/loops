import { describe, expect, it } from "vitest";
import { createDemoProject } from "../model/demoProject";
import { compileProject } from "../model/compile";
import { exportModel } from "./exportModel";

describe("exportModel", () => {
  it("plays the whole song once, with no loop region", () => {
    const p = createDemoProject();
    const looped = { ...p, loopRegion: { startTick: 0, endTick: p.ppq * 4, enabled: true } };
    const m = exportModel(looped);
    expect(m.loopRegion).toBeNull();
    expect(m.endTick).toBe(compileProject(p).endTick);
    expect(m.tracks.map((t) => t.notes.length)).toEqual(compileProject(p).tracks.map((t) => t.notes.length));
  });

  it("moves a range to start at 0 and cuts notes at its end", () => {
    const p = createDemoProject();
    const bar = p.ppq * 4;
    const range = { startTick: bar, endTick: bar * 2 };
    const m = exportModel(p, range);
    expect(m.endTick).toBe(bar);
    const notes = m.tracks.flatMap((t) => t.notes);
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) {
      expect(n.tick).toBeGreaterThanOrEqual(0);
      expect(n.tick + n.duration).toBeLessThanOrEqual(bar);
    }
    // Mute and solo are left for the caller (MIDI export leaves tracks out, the engine silences them).
    expect(m.tracks.length).toBe(p.tracks.length);
  });
});
