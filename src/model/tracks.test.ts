import { produce } from "immer";
import { describe, expect, it } from "vitest";
import {
  MAX_MELODIC_TRACKS,
  addTrack,
  canAddMelodic,
  duplicateTrack,
  moveTrack,
  removeTrack,
  renameTrack,
  setTrackDrum,
  setTrackInstrument,
  setTrackProgram,
  updateTrack,
} from "./actions";
import { compileMixer, compileProject, isMixerOnlyChange } from "./compile";
import { createDemoProject } from "./demoProject";
import { formatDb, formatPan } from "./gm";
import { createProjectStore } from "./store";

describe("track actions", () => {
  it("adds melodic tracks up to the channel limit, drums unlimited", () => {
    const p = createDemoProject(); // 3 melodic + 1 drum
    for (let i = 0; i < MAX_MELODIC_TRACKS - 3; i++) expect(addTrack(p, { isDrum: false })).not.toBeNull();
    expect(canAddMelodic(p)).toBe(false);
    expect(addTrack(p, { isDrum: false })).toBeNull();
    expect(addTrack(p, { isDrum: true })).not.toBeNull();
    // Every melodic track still gets its own channel.
    const chans = compileProject(p).tracks.filter((_, i) => !p.tracks[i].isDrum).map((t) => t.channel);
    expect(new Set(chans).size).toBe(MAX_MELODIC_TRACKS);
    expect(chans).not.toContain(9);
  });

  it("inserts after a given track with a unique name and colour", () => {
    const p = createDemoProject();
    const id = addTrack(p, { isDrum: true, afterId: p.tracks[0].id })!;
    expect(p.tracks[1].id).toBe(id);
    expect(p.tracks[1].name).toBe("Drums 2");
    expect(new Set(p.tracks.map((t) => t.color)).size).toBe(p.tracks.length);
  });

  it("removes a track with its clips and orphaned patterns only", () => {
    const p = createDemoProject();
    const bass = p.tracks[1];
    const bassPattern = p.clips.find((c) => c.trackId === bass.id)!.patternId;
    removeTrack(p, bass.id);
    expect(p.tracks.find((t) => t.id === bass.id)).toBeUndefined();
    expect(p.clips.some((c) => c.trackId === bass.id)).toBe(false);
    expect(p.patterns[bassPattern]).toBeUndefined();
    expect(Object.keys(p.patterns).length).toBe(3);
  });

  it("duplicates a track with independent pattern copies but kept links", () => {
    const p = createDemoProject();
    const bass = p.tracks[1];
    const id = duplicateTrack(p, bass.id)!;
    const copies = p.clips.filter((c) => c.trackId === id);
    expect(copies.length).toBe(2);
    expect(copies[0].patternId).toBe(copies[1].patternId); // the two linked clips stay linked to each other
    const original = p.clips.find((c) => c.trackId === bass.id)!;
    expect(copies[0].patternId).not.toBe(original.patternId);
    expect(p.patterns[copies[0].patternId].notes.length).toBe(p.patterns[original.patternId].notes.length);
  });

  it("renames, sets programs, toggles drum and reorders", () => {
    const p = createDemoProject();
    const keys = p.tracks[2];
    renameTrack(p, keys.id, "   ");
    expect(p.tracks[2].name).toBe("Keys");
    renameTrack(p, keys.id, "  Rhodes ");
    setTrackProgram(p, keys.id, 200);
    setTrackProgram(p, keys.id, 5);
    expect(p.tracks[2]).toMatchObject({ name: "Rhodes", program: 5 });
    setTrackDrum(p, keys.id, true);
    expect(p.tracks[2]).toMatchObject({ isDrum: true, program: 0 });
    moveTrack(p, keys.id, -10);
    expect(p.tracks[0].id).toBe(keys.id);
    moveTrack(p, keys.id, 1);
    expect(p.tracks[1].id).toBe(keys.id);
  });

  it("undoes track removal completely", () => {
    const store = createProjectStore(createDemoProject());
    const before = store.getState().project;
    store.getState().edit("Delete track", (d) => removeTrack(d, before.tracks[1].id));
    store.getState().undo();
    expect(store.getState().project).toEqual(before);
  });
});

describe("mixer fast path", () => {
  const base = createDemoProject();
  const id = base.tracks[0].id;

  it("detects mixer-only edits", () => {
    for (const recipe of [
      (d: typeof base) => updateTrack(d, id, { volume: 0.2, mute: true }),
      (d: typeof base) => void (d.master.volume = 0.1),
      (d: typeof base) => renameTrack(d, id, "Kit"),
    ]) {
      expect(isMixerOnlyChange(base, produce(base, recipe))).toBe(true);
    }
  });

  it("detects structural edits", () => {
    for (const recipe of [
      (d: typeof base) => setTrackProgram(d, id, 8),
      (d: typeof base) => moveTrack(d, id, 1),
      (d: typeof base) => void addTrack(d, { isDrum: true }),
      (d: typeof base) => void (d.tempoMap[0].bpm = 99),
      (d: typeof base) => void (d.clips[0].startTick = 10),
    ]) {
      expect(isMixerOnlyChange(base, produce(base, recipe))).toBe(false);
    }
  });

  it("compiles mixer values in track order", () => {
    const m = compileMixer(produce(base, (d) => updateTrack(d, id, { pan: -1, solo: true, reverb: 0.5, chorus: 2 })));
    expect(m.tracks[0]).toEqual({ volume: 0.85, pan: -1, mute: false, solo: true, reverb: 0.5, chorus: 1 });
    expect(m.tracks.length).toBe(base.tracks.length);
  });

  it("formats dB and pan", () => {
    expect(formatDb(1)).toBe("0.0 dB");
    expect(formatDb(0.5)).toBe("−12.0 dB");
    expect(formatDb(0)).toBe("−∞ dB");
    expect(formatPan(0)).toBe("C");
    expect(formatPan(-1)).toBe("L50");
    expect(formatPan(0.3)).toBe("R15");
  });

  it("sets an instrument, switching kind in one step but not past the limit", () => {
    const p = createDemoProject(); // 3 melodic + 1 drum
    const mel = p.tracks.find((t) => !t.isDrum)!;
    setTrackInstrument(p, mel.id, true, 16);
    expect(mel.isDrum).toBe(true);
    expect(mel.program).toBe(16);
    setTrackInstrument(p, mel.id, false, 33);
    expect(mel.isDrum).toBe(false);
    expect(mel.program).toBe(33);
    while (canAddMelodic(p)) addTrack(p, { isDrum: false });
    const drum = p.tracks.find((t) => t.isDrum)!;
    const before = drum.program;
    setTrackInstrument(p, drum.id, false, 5);
    expect(drum.isDrum).toBe(true);
    expect(drum.program).toBe(before);
  });
});
