import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { MAX_MELODIC_TRACKS } from "./actions";
import { compileProject } from "./compile";
import { createDemoProject } from "./demoProject";
import { describeSource, importFromProject, type ImportPlan } from "./importProject";
import { PPQ, type Project } from "./types";
import { emptyProject } from "../files/projectFile";

const BAR = PPQ * 4;
const plan = (over: Partial<ImportPlan>): ImportPlan => ({ tracks: [], withClips: true, loops: [], target: null, at: 0, ...over });
const byName = (p: Project, name: string) => p.tracks.find((t) => t.name === name)!;

describe("importing from another project", () => {
  it("lists each track with the loops it plays first", () => {
    const src = createDemoProject();
    const listed = describeSource(src);
    expect(listed.map((t) => t.name)).toEqual(src.tracks.map((t) => t.name));
    const allLoops = listed.flatMap((t) => t.loops.map((l) => l.id));
    expect(new Set(allLoops).size).toBe(allLoops.length);
    expect(new Set(allLoops)).toEqual(new Set(src.clips.map((c) => c.patternId)));
    expect(listed.find((t) => t.isDrum)!.loops.every((l) => l.isDrum)).toBe(true);
  });

  it("copies a track with its clips, loops and automation, as independent copies", () => {
    const src = createDemoProject();
    const bass = byName(src, "Bass");
    bass.automation = { pan: [{ tick: BAR, value: 0.2 }] };
    bass.solo = true;
    const dest = emptyProject();
    const out = produce(dest, (d) => void importFromProject(d, src, plan({ tracks: [bass.id] })));
    expect(out.tracks).toHaveLength(1);
    const copy = out.tracks[0];
    expect(copy).toMatchObject({ name: "Bass", program: bass.program, volume: bass.volume, solo: false, automation: bass.automation });
    expect(copy.id).not.toBe(bass.id);
    const srcClips = src.clips.filter((c) => c.trackId === bass.id);
    expect(out.clips.map((c) => c.startTick)).toEqual(srcClips.map((c) => c.startTick));
    expect(out.clips.every((c) => c.trackId === copy.id && out.patterns[c.patternId])).toBe(true);
    // Linked clips stay linked to one copied loop; none share an id with the source.
    expect(new Set(out.clips.map((c) => c.patternId)).size).toBe(new Set(srcClips.map((c) => c.patternId)).size);
    expect(Object.keys(out.patterns).some((id) => src.patterns[id])).toBe(false);
    // It plays the same notes.
    const notes = (p: Project, trackId: string) => compileProject(p).tracks[p.tracks.findIndex((t) => t.id === trackId)].notes;
    expect(notes({ ...out, keyChanges: src.keyChanges, key: src.key }, copy.id)).toEqual(notes(src, bass.id));
  });

  it("copies just the instrument and mix without clips", () => {
    const src = createDemoProject();
    const bass = byName(src, "Bass");
    bass.automation = { pan: [{ tick: BAR, value: 0.2 }] };
    const out = produce(emptyProject(), (d) => void importFromProject(d, src, plan({ tracks: [bass.id], withClips: false })));
    expect(out.tracks[0]).toMatchObject({ name: "Bass", program: bass.program });
    expect(out.tracks[0].automation).toBeUndefined();
    expect(out.clips).toEqual([]);
  });

  it("places loops on a chosen track after its clips, one after another on bar lines", () => {
    const src = createDemoProject();
    const dest = createDemoProject();
    const keys = byName(dest, "Keys");
    const end = dest.clips.filter((c) => c.trackId === keys.id).reduce((m, c) => Math.max(m, c.startTick + c.lengthTicks), 0);
    const pitched = describeSource(src).filter((t) => !t.isDrum).flatMap((t) => t.loops).slice(0, 2);
    const before = dest.clips.length;
    let outcome!: ReturnType<typeof importFromProject>;
    const out = produce(dest, (d) => void (outcome = importFromProject(d, src, plan({ loops: pitched.map((l) => l.id), target: keys.id, at: BAR }))));
    expect(outcome).toEqual({ tracks: 0, loops: 2, skipped: [] });
    const placed = out.clips.slice(before);
    expect(placed.map((c) => c.trackId)).toEqual([keys.id, keys.id]);
    expect(placed[0].startTick).toBeGreaterThanOrEqual(end);
    expect(placed[0].startTick % BAR).toBe(0);
    expect(placed[1].startTick).toBeGreaterThanOrEqual(placed[0].startTick + placed[0].lengthTicks);
    // Nothing that was there moved.
    expect(out.clips.slice(0, before)).toEqual(dest.clips);
    // Imported names don't clash with this song's loops.
    const names = Object.values(out.patterns).map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps drum loops off pitched tracks, and the reverse", () => {
    const src = createDemoProject();
    const dest = createDemoProject();
    const drumLoop = describeSource(src).find((t) => t.isDrum)!.loops[0];
    let outcome!: ReturnType<typeof importFromProject>;
    const out = produce(dest, (d) => void (outcome = importFromProject(d, src, plan({ loops: [drumLoop.id], target: byName(dest, "Keys").id }))));
    expect(outcome.loops).toBe(0);
    expect(outcome.skipped[0]).toMatch(/drum loops only go on drum tracks/);
    expect(out.clips).toEqual(dest.clips);
  });

  it("puts loops on a new track like their own when no track is chosen", () => {
    const src = createDemoProject();
    const lead = describeSource(src).find((t) => t.name === "Lead")!;
    const out = produce(emptyProject(), (d) => void importFromProject(d, src, plan({ loops: lead.loops.map((l) => l.id), at: 2 * BAR })));
    expect(out.tracks.map((t) => t.name)).toEqual(["Lead"]);
    expect(out.tracks[0].program).toBe(byName(src, "Lead").program);
    expect(out.clips[0].startTick).toBe(2 * BAR);
  });

  it("stops at the instrument track limit and says so", () => {
    const src = createDemoProject();
    const dest = emptyProject();
    for (let i = 0; i < MAX_MELODIC_TRACKS; i++) dest.tracks.push({ ...byName(src, "Bass"), id: `t${i}`, name: `T${i}` });
    let outcome!: ReturnType<typeof importFromProject>;
    produce(dest, (d) => void (outcome = importFromProject(d, src, plan({ tracks: src.tracks.map((t) => t.id) }))));
    expect(outcome.tracks).toBe(1); // the drum track still fits
    expect(outcome.skipped.length).toBe(src.tracks.length - 1);
    expect(outcome.skipped[0]).toMatch(/no room/);
  });

  it("rescales a project saved at another resolution", () => {
    const src = createDemoProject();
    const half = produce(src, (d) => {
      d.ppq = PPQ / 2;
      for (const c of d.clips) Object.assign(c, { startTick: c.startTick / 2, lengthTicks: c.lengthTicks / 2, offsetTicks: c.offsetTicks / 2 });
      for (const pat of Object.values(d.patterns)) {
        pat.lengthTicks /= 2;
        for (const n of pat.notes) Object.assign(n, { startTick: n.startTick / 2, durationTicks: n.durationTicks / 2 });
      }
    });
    const bass = byName(half, "Bass");
    const out = produce(emptyProject(), (d) => void importFromProject(d, half, plan({ tracks: [bass.id] })));
    expect(out.clips.map((c) => c.startTick)).toEqual(src.clips.filter((c) => c.trackId === byName(src, "Bass").id).map((c) => c.startTick));
  });
});
