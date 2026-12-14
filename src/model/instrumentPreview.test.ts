import { describe, expect, it } from "vitest";
import { DRUM_CHANNEL } from "./compile";
import { beatNotes, instrumentPreviewModel, PREVIEW_CHANNEL, scaleNotes } from "./instrumentPreview";

const opts = { ppq: 960, masterVolume: 0.9 };

describe("instrument preview", () => {
  it("plays a major scale up and back down", () => {
    const pitches = scaleNotes(0, 960).map((n) => n.pitch);
    expect(pitches).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62, 60]);
  });

  it("drops bass instruments two octaves", () => {
    expect(scaleNotes(33, 960)[0].pitch).toBe(36);
    expect(scaleNotes(40, 960)[0].pitch).toBe(60);
  });

  it("plays the beat on the drum channel and the scale on the preview channel, without looping", () => {
    const drum = instrumentPreviewModel(true, 8, opts);
    expect(drum.tracks[0].channel).toBe(DRUM_CHANNEL);
    expect(drum.tracks[0].program).toBe(8);
    expect(drum.loopRegion).toBeNull();
    expect(drum.noClicks).toBe(true);
    const keys = instrumentPreviewModel(false, 24, opts);
    expect(keys.tracks[0].channel).toBe(PREVIEW_CHANNEL);
    expect(keys.masterVolume).toBe(0.9);
  });

  it("ends after its last note", () => {
    for (const m of [instrumentPreviewModel(true, 0, opts), instrumentPreviewModel(false, 0, opts)]) {
      const last = Math.max(...m.tracks[0].notes.map((n) => n.tick + n.duration));
      expect(m.endTick).toBeGreaterThan(last);
    }
  });

  it("keeps the beat sorted and inside two bars plus the landing", () => {
    const notes = beatNotes(960);
    expect(notes.map((n) => n.tick)).toEqual([...notes.map((n) => n.tick)].sort((a, b) => a - b));
    expect(Math.max(...notes.map((n) => n.tick))).toBe(8 * 960);
  });

  it("clamps the program to MIDI range", () => {
    expect(instrumentPreviewModel(false, 200, opts).tracks[0].program).toBe(127);
    expect(instrumentPreviewModel(false, -3, opts).tracks[0].program).toBe(0);
  });
});
