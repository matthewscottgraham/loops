import { describe, expect, it } from "vitest";
import {
  copyClips,
  copyToClipboard,
  createClip,
  deleteClips,
  duplicateClips,
  makeUnique,
  moveClips,
  pasteClipboard,
  renamePattern,
  resizeClip,
  resolveOverlaps,
  splitClips,
  splitRepeats,
} from "./clips";
import { clipNotes, compileProject } from "./compile";
import { createDemoProject } from "./demoProject";
import { createProjectStore } from "./store";
import { snapTick } from "./time";
import { PPQ, type Clip, type Project } from "./types";

const BAR = PPQ * 4;

/** Minimal project: one track, one 1-bar pattern with a note on each beat. */
function project(): Project {
  const p = createDemoProject();
  p.tracks = [p.tracks[1], { ...p.tracks[2] }];
  p.patterns = {
    pat: {
      id: "pat",
      name: "Loop",
      lengthTicks: BAR,
      notes: [0, 1, 2, 3].map((b) => ({ id: `n${b}`, pitch: 60 + b, startTick: b * PPQ, durationTicks: PPQ / 2, velocity: 100 })),
    },
  };
  p.clips = [{ id: "a", trackId: p.tracks[0].id, patternId: "pat", startTick: 0, lengthTicks: 4 * BAR, offsetTicks: 0 }];
  return p;
}

const span = (c: Clip) => [c.startTick / BAR, (c.startTick + c.lengthTicks) / BAR];
const byStart = (p: Project) => [...p.clips].sort((a, b) => a.startTick - b.startTick);

describe("overlaps", () => {
  it("splits a clip that another lands inside, keeping the music continuous", () => {
    const p = project();
    const before = compileProject(p).tracks[0].notes;
    const id = createClip(p, p.tracks[0].id, BAR, BAR);
    const [l, mid, r] = byStart(p);
    expect([span(l), span(mid), span(r)]).toEqual([[0, 1], [1, 2], [2, 4]]);
    expect(mid.id).toBe(id);
    expect(r.patternId).toBe("pat");
    // The right-hand piece still plays the same notes it did before.
    const after = compileProject(p).tracks[0].notes.filter((n) => n.tick >= 2 * BAR);
    expect(after).toEqual(before.filter((n) => n.tick >= 2 * BAR));
  });

  it("trims the start and end of partly covered clips and removes covered ones", () => {
    const p = project();
    p.clips.push({ id: "b", trackId: p.tracks[0].id, patternId: "pat", startTick: 6 * BAR, lengthTicks: BAR, offsetTicks: 0 });
    p.clips.push({ id: "k", trackId: p.tracks[0].id, patternId: "pat", startTick: 3 * BAR + PPQ, lengthTicks: 4 * BAR, offsetTicks: 0 });
    resolveOverlaps(p, ["k"]);
    expect(p.clips.find((c) => c.id === "b")).toBeUndefined();
    expect(p.clips.find((c) => c.id === "a")!.lengthTicks).toBe(3 * BAR + PPQ);
  });

  it("trims the start of a clip with the right offset", () => {
    const p = project();
    p.clips.push({ id: "k", trackId: p.tracks[0].id, patternId: "pat", startTick: 0, lengthTicks: PPQ, offsetTicks: 0 });
    resolveOverlaps(p, ["k"]);
    const a = p.clips.find((c) => c.id === "a")!;
    expect(a).toMatchObject({ startTick: PPQ, lengthTicks: 4 * BAR - PPQ, offsetTicks: PPQ });
    expect(clipNotes(a, p.patterns.pat, p)[0]).toMatchObject({ tick: PPQ, pitch: 61 });
  });

  it("leaves clips on other tracks alone", () => {
    const p = project();
    createClip(p, p.tracks[1].id, 0, BAR);
    expect(p.clips.length).toBe(2);
  });
});

describe("clip edits", () => {
  it("moves clips across tracks and clamps at the edges", () => {
    const p = project();
    moveClips(p, ["a"], -5 * BAR, 5);
    expect(p.clips[0]).toMatchObject({ startTick: 0, trackId: p.tracks[1].id });
  });

  it("copies as linked instances and duplicates after the selection", () => {
    const p = project();
    const [c] = copyClips(p, ["a"], 0, 1);
    expect(p.clips.find((x) => x.id === c)!.patternId).toBe("pat");
    const [d] = duplicateClips(p, ["a"]);
    expect(span(p.clips.find((x) => x.id === d)!)).toEqual([4, 8]);
  });

  describe("dragging a clip's end", () => {
    /** One-bar clips of the one-bar loop at these bars. */
    const at = (...bars: number[]) => {
      const p = project();
      p.clips = bars.map((b, i) => ({ ...p.clips[0], id: `c${i}`, startTick: b * BAR, lengthTicks: BAR }));
      return p;
    };
    const heard = (p: Project) => p.clips.flatMap((c) => clipNotes(c, p.patterns[c.patternId], p).map((n) => `${n.tick}:${n.pitch}`)).sort();

    it("adds bars to the loop and its linked clips, pushing later ones along", () => {
      const p = at(0, 4, 6, 7);
      resizeClip(p, "c0", 3 * BAR, PPQ);
      expect(p.patterns.pat.lengthTicks).toBe(3 * BAR);
      expect(p.clips.map((c) => [c.startTick / BAR, c.lengthTicks / BAR])).toEqual([[0, 3], [4, 3], [7, 3], [10, 3]]);
      expect(clipNotes(p.clips[0], p.patterns.pat, p)).toHaveLength(4); // the new bars are empty
    });

    it("hides notes in every linked clip, and brings them back", () => {
      const p = at(0, 4);
      resizeClip(p, "c1", 4 * BAR + 2 * PPQ, PPQ);
      expect(p.clips.map((c) => c.lengthTicks)).toEqual([2 * PPQ, 2 * PPQ]);
      expect(heard(p)).toHaveLength(4);
      expect(p.patterns.pat.notes).toHaveLength(4);
      resizeClip(p, "c0", BAR, PPQ);
      expect(heard(p)).toHaveLength(8);
    });

    it("pushes clips of other loops too, with their automation, and leaves other tracks", () => {
      const p = at(0);
      p.patterns.other = { ...p.patterns.pat, id: "other" };
      p.clips.push({ ...p.clips[0], id: "x", patternId: "other", startTick: BAR }, { ...p.clips[0], id: "y", patternId: "other", trackId: p.tracks[1].id, startTick: BAR });
      p.tracks[0].automation = { pan: [{ tick: BAR, value: 0.2 }, { tick: BAR + PPQ, value: 0.8 }] };
      resizeClip(p, "c0", 2 * BAR, PPQ);
      expect(p.clips.map((c) => c.startTick / BAR)).toEqual([0, 2, 1]);
      expect(p.tracks[0].automation.pan).toContainEqual({ tick: 2 * BAR + PPQ, value: 0.8 });
      expect(p.tracks[0].automation.pan).not.toContainEqual({ tick: BAR + PPQ, value: 0.8 });
    });

    it("shows more or less of the loop from a clip that stops short of its end", () => {
      const p = at(0);
      splitClips(p, ["c0"], 2 * PPQ);
      p.clips[1].startTick = 4 * BAR;
      resizeClip(p, "c0", 3 * PPQ, PPQ);
      expect([p.clips[0].lengthTicks, p.patterns.pat.lengthTicks]).toEqual([3 * PPQ, BAR]);
      resizeClip(p, "c0", 2 * BAR, PPQ);
      expect(p.patterns.pat.lengthTicks).toBe(2 * BAR);
      expect(p.clips[1]).toMatchObject({ offsetTicks: 2 * PPQ, lengthTicks: BAR + 2 * PPQ });
    });

    it("removes a clip that starts past the new end", () => {
      const p = at(0, 4);
      splitClips(p, ["c1"], 4 * BAR + 2 * PPQ);
      resizeClip(p, "c0", PPQ, PPQ);
      expect(p.clips.map((c) => c.id)).toEqual(["c0", "c1"]);
    });
  });

  it("splits an older project's repeating clip into linked clips that sound the same", () => {
    const p = project(); // "a": four passes of one bar
    Object.assign(p.clips[0], { startTick: BAR, offsetTicks: 2 * PPQ, transpose: 5 });
    const before = clipNotes(p.clips[0], p.patterns.pat, p);
    const clips = splitRepeats(p.clips, p.patterns);
    expect(clips.map((c) => [c.startTick / BAR, c.lengthTicks / BAR, c.offsetTicks])).toEqual([[1, 0.5, 2 * PPQ], [1.5, 1, 0], [2.5, 1, 0], [3.5, 1, 0], [4.5, 0.5, 0]]);
    expect(clips.flatMap((c) => clipNotes(c, p.patterns.pat, p))).toEqual(before);
    expect(new Set(clips.map((c) => c.id)).size).toBe(5);
    expect(splitRepeats(clips, p.patterns)).toEqual(clips);
  });

  it("splits at a tick into linked halves", () => {
    const p = project();
    const [r] = splitClips(p, ["a"], BAR + PPQ);
    const right = p.clips.find((c) => c.id === r)!;
    expect(right).toMatchObject({ startTick: BAR + PPQ, offsetTicks: PPQ, patternId: "pat" });
    expect(p.clips[0].lengthTicks).toBe(BAR + PPQ);
    expect(splitClips(p, ["a"], 0)).toEqual([]);
  });

  it("makes linked clips unique and renames loops", () => {
    const p = project();
    copyClips(p, ["a"], 4 * BAR, 0);
    makeUnique(p, ["a"]);
    const a = p.clips.find((c) => c.id === "a")!;
    expect(a.patternId).not.toBe("pat");
    expect(p.patterns[a.patternId].name).toBe("Loop (copy)");
    expect(p.patterns[a.patternId].notes.map((n) => n.pitch)).toEqual([60, 61, 62, 63]);
    makeUnique(p, ["a"]); // already unique: no-op
    expect(Object.keys(p.patterns).length).toBe(2);
    renamePattern(p, a.patternId, " Verse ");
    expect(p.patterns[a.patternId].name).toBe("Verse");
  });

  it("creates empty loops with unique names and deletes with pattern cleanup", () => {
    const p = project();
    const id = createClip(p, p.tracks[1].id, 0, 2 * BAR);
    const pat = p.clips.find((c) => c.id === id)!.patternId;
    expect(p.patterns[pat]).toMatchObject({ name: "Loop 1", lengthTicks: 2 * BAR, notes: [] });
    deleteClips(p, [id]);
    expect(p.patterns[pat]).toBeUndefined();
  });

  it("copies and pastes keeping the layout, even after the loop is deleted", () => {
    const p = project();
    copyClips(p, ["a"], BAR, 1);
    const data = copyToClipboard(p, p.clips.map((c) => c.id))!;
    deleteClips(p, p.clips.map((c) => c.id));
    expect(Object.keys(p.patterns).length).toBe(0);
    const ids = pasteClipboard(p, data, p.tracks[0].id, 8 * BAR);
    const pasted = p.clips.filter((c) => ids.includes(c.id));
    expect(pasted.map((c) => [c.startTick / BAR, p.tracks.findIndex((t) => t.id === c.trackId)])).toEqual([
      [8, 0],
      [9, 1],
    ]);
    expect(p.patterns.pat.notes.length).toBe(4);
  });

  it("is undoable as a single step", () => {
    const store = createProjectStore(project());
    const before = store.getState().project;
    store.getState().edit("Create", (d) => void createClip(d, d.tracks[0].id, BAR, BAR));
    expect(store.getState().project.clips.length).toBe(3);
    store.getState().undo();
    expect(store.getState().project).toEqual(before);
  });
});

describe("snapTick", () => {
  const meters = [
    { bar: 0, num: 4, den: 4 },
    { bar: 1, num: 7, den: 8 },
  ];
  it("snaps to bars, beats and sixteenths following the meter", () => {
    expect(snapTick(PPQ, meters, BAR - 100, "bar")).toBe(BAR);
    expect(snapTick(PPQ, meters, BAR + 300, "beat")).toBe(BAR + 480);
    expect(snapTick(PPQ, meters, BAR + 100, "16th")).toBe(BAR + 240 * 0);
    expect(snapTick(PPQ, meters, BAR + 130, "16th")).toBe(BAR + 240);
    expect(snapTick(PPQ, meters, 123.4, "off")).toBe(123);
    expect(snapTick(PPQ, meters, -50, "beat")).toBe(0);
  });
});
