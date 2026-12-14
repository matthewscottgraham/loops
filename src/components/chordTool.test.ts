import { describe, expect, it } from "vitest";
import { createDemoProject } from "../model/demoProject";
import type { ChordSettings, RollTarget } from "../state/roll";
import { chordNotes, pendingChord } from "./chordTool";

const settings: ChordSettings = { mode: "chord", octave: 4, inversion: 0, sevenths: false, degree: 0, shift: 0, quality: null, length: "bar", pattern: "up", rate: "1/16", range: 1 };

const target = (): RollTarget => {
  const project = createDemoProject();
  const track = project.tracks.find((t) => t.name === "Bass")!;
  const clip = project.clips.find((c) => c.trackId === track.id)!;
  return { project, clip, track, pattern: project.patterns[clip.patternId] };
};

describe("the Chord tool's pending chord", () => {
  it("is what Add would insert, at the insert marker", () => {
    const t = target();
    const pending = pendingChord(t, settings, 960, 90);
    // i in A minor: A C E, a bar long, from the marker.
    expect(pending.map((n) => n.pitch)).toEqual([69, 72, 76]);
    expect(pending.every((n) => n.startTick === 960 && n.durationTicks === 3840 && n.velocity === 90)).toBe(true);
  });

  it("follows the arpeggio settings", () => {
    const t = target();
    const arp = { ...settings, mode: "arp" as const, rate: "1/8" as const, length: "beat" as const };
    const pending = pendingChord(t, arp, 0, 100);
    expect(pending).toHaveLength(2);
    expect(pending.map((n) => n.startTick)).toEqual(chordNotes(arp, t.project.key, 960, t.project.ppq, 100).map((n) => n.startTick));
  });
});
