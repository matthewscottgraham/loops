import { describe, expect, it } from "vitest";
import { cleanDrumRows, DRUM_GROUPS, DRUM_PRESETS, drumRows, matchingPreset, setDrumSounds, ROCK_KIT } from "./drumKit";
import { GM_DRUM_NAMES } from "./gm";
import type { Project } from "./types";

const project = () => ({ tracks: [] }) as unknown as Project;

describe("drum kit", () => {
  it("groups every GM drum sound exactly once", () => {
    const all = DRUM_GROUPS.flatMap((g) => g.pitches);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort((a, b) => a - b)).toEqual(Object.keys(GM_DRUM_NAMES).map(Number).sort((a, b) => a - b));
    for (const p of DRUM_PRESETS) expect(p.pitches.every((x) => x in GM_DRUM_NAMES)).toBe(true);
  });

  it("shows the chosen sounds plus whatever the loop plays, in kit order", () => {
    // Until the song chooses: the rock kit, kicks first and cymbals last.
    expect(drumRows(undefined, [])).toEqual([36, 38, 42, 46, 44, 41, 45, 48, 49, 57, 51]);
    expect(new Set(drumRows(undefined, []))).toEqual(new Set(ROCK_KIT));
    expect(drumRows([42, 36], [38])).toEqual([36, 38, 42]);
    // Off the GM map: after the kit.
    expect(drumRows([36], [100])).toEqual([36, 100]);
  });

  it("stores the rock kit as nothing, anything else in kit order", () => {
    const p = project();
    setDrumSounds(p, [42, 38, 36]);
    expect(p.drumSounds).toEqual([36, 38, 42]);
    expect(matchingPreset(p.drumSounds!)).toBeUndefined();
    setDrumSounds(p, DRUM_PRESETS.find((x) => x.id === "jazz")!.pitches);
    expect(matchingPreset(p.drumSounds!)?.id).toBe("jazz");
    setDrumSounds(p, [...ROCK_KIT].reverse());
    expect(p.drumSounds).toBeUndefined();
  });

  it("only takes whole MIDI notes from a file", () => {
    expect(cleanDrumRows([36, 36, 38.5, -1, 200, "x", 42])).toEqual([36, 42]);
    expect(cleanDrumRows("36")).toBeNull();
  });
});
