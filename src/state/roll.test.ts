import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../engine/api", () => ({
  engine: { status: async () => ({ state: "ready" }), presets: async () => [], auditionStop: async () => {}, setPlaybackModel: () => {}, setMixer: () => {} },
}));

const { createDemoProject } = await import("../model/demoProject");
const { useProject } = await import("./project");
const { closeRoll, initEditorFollowsSelection, openRoll, showSequence, useRoll } = await import("./roll");
const { selectClips, setFocus, useView } = await import("./view");

const clips = () => useProject.getState().project.clips;
let stop = () => {};

beforeEach(() => {
  useProject.getState().load(createDemoProject());
  closeRoll();
  selectClips([]);
  stop = initEditorFollowsSelection();
});
afterEach(() => stop());

describe("the open editor follows the selected clip", () => {
  it("shows the loop of a clip selected in the sequence, leaving focus there", () => {
    const [a, b] = clips();
    openRoll(a.id);
    setFocus("timeline");
    selectClips([b.id]);
    expect(useRoll.getState().clipId).toBe(b.id);
    expect(useView.getState().focus).toBe("timeline");
    expect(useView.getState().page).toBe("loop");
  });

  it("ignores multiple selections", () => {
    const [a, b, c] = clips();
    openRoll(a.id);
    selectClips([b.id, c.id]);
    expect(useRoll.getState().clipId).toBe(a.id);
  });

  it("does nothing while the editor is closed", () => {
    const [a, b] = clips();
    openRoll(a.id);
    showSequence();
    selectClips([b.id]);
    expect(useRoll.getState().clipId).toBe(a.id);
    expect(useView.getState().page).toBe("sequence");
  });

  it("stops when asked", () => {
    const [a, b] = clips();
    openRoll(a.id);
    stop();
    selectClips([b.id]);
    expect(useRoll.getState().clipId).toBe(a.id);
  });
});

describe("editing a loop in the key where its clip plays", () => {
  const B_MINOR = { root: 11, scale: "minor" };
  const bassClips = () => {
    const p = useProject.getState().project;
    const t = p.tracks.find((t) => t.name === "Bass")!;
    return p.clips.filter((c) => c.trackId === t.id);
  };

  it("shows the notes as they sound there, and keeps the other clips sounding the same after an edit", async () => {
    const { setSongKey } = await import("../model/loopKeys");
    const { clipNotes } = await import("../model/compile");
    const { addNote } = await import("../model/notes");
    const { editLoop, rollTarget } = await import("./roll");
    // From bar 5 the song is in B minor: the second bass clip plays there.
    useProject.getState().edit("Key change", (d) => setSongKey(d, 4 * 3840, B_MINOR));
    const [first, second] = bassClips();
    const sounding = (clipId: string) => {
      const p = useProject.getState().project;
      const c = p.clips.find((c) => c.id === clipId)!;
      return clipNotes(c, p.patterns[c.patternId], p).map((n) => n.pitch);
    };
    const firstBefore = sounding(first.id);
    openRoll(second.id);
    const pitchSet = (ps: number[]) => [...new Set(ps)].sort((a, b) => a - b);
    expect(pitchSet(rollTarget()!.pattern.notes.map((n) => n.pitch))).toEqual(pitchSet(sounding(second.id)));
    expect(pitchSet(sounding(second.id))).not.toEqual(pitchSet(firstBefore));
    expect(rollTarget()!.project.patterns[second.patternId]).toBe(rollTarget()!.pattern);

    // Add B (the root of B minor) where it shows: it sounds as B here.
    editLoop("Add note", (d, id) => void addNote(d, id, { pitch: 47, startTick: 0, durationTicks: 240, velocity: 100 }, "new"));
    const stored = useProject.getState().project.patterns[second.patternId];
    expect(stored.key).toEqual(B_MINOR);
    expect(stored.notes.find((n) => n.id === "new")!.pitch).toBe(47);
    // The first clip (A minor) still plays its old notes, plus the new one as A.
    expect(sounding(first.id)).toEqual(expect.arrayContaining(firstBefore));
    expect(sounding(first.id)).toContain(45);
    // One undo step takes back the note and the rewrite.
    useProject.getState().undo();
    expect(sounding(first.id)).toEqual(firstBefore);
  });
});

describe("aligning velocity", () => {
  /** A melodic clip whose loop has notes to align. */
  const melodicClip = () => {
    const p = useProject.getState().project;
    const drums = new Set(p.tracks.filter((t) => t.isDrum).map((t) => t.id));
    return p.clips.find((c) => !drums.has(c.trackId) && p.patterns[c.patternId].notes.length > 1)!;
  };
  const notes = async () => {
    const { rollTarget } = await import("./roll");
    return rollTarget()!.pattern.notes;
  };

  it("sets every note in the loop when nothing is selected, and only the selection otherwise", async () => {
    const { noteEdits, selectNotes } = await import("./roll");
    openRoll(melodicClip().id);
    noteEdits.alignVelocity(48);
    expect((await notes()).map((n) => n.velocity)).toEqual((await notes()).map(() => 48));

    const [first] = await notes();
    selectNotes([first.id]);
    noteEdits.alignVelocity(112);
    for (const n of await notes()) expect(n.velocity).toBe(n.id === first.id ? 112 : 48);
    // New notes follow the value set.
    expect(useRoll.getState().velocity).toBe(112);
  });

  it("aligns one drum sound's hits, leaving the rest of the kit alone", async () => {
    const { noteEdits } = await import("./roll");
    const p = useProject.getState().project;
    const drums = p.tracks.find((t) => t.isDrum)!;
    const clip = p.clips.find((c) => c.trackId === drums.id && p.patterns[c.patternId].notes.length > 1)!;
    openRoll(clip.id);
    const [kick] = [...new Set((await notes()).map((n) => n.pitch))].sort((a, b) => a - b);
    const others = (await notes()).filter((n) => n.pitch !== kick).map((n) => n.velocity);
    noteEdits.alignVelocity(112, { pitch: kick });
    for (const n of await notes()) if (n.pitch === kick) expect(n.velocity).toBe(112);
    expect((await notes()).filter((n) => n.pitch !== kick).map((n) => n.velocity)).toEqual(others);
  });

  it("humanizes the same notes, in one undo step", async () => {
    const { noteEdits, HUMANIZE_VELOCITY } = await import("./roll");
    openRoll(melodicClip().id);
    noteEdits.alignVelocity(80);
    noteEdits.humanizeVelocity();
    for (const n of await notes()) {
      expect(n.velocity).toBeGreaterThanOrEqual(80 - HUMANIZE_VELOCITY);
      expect(n.velocity).toBeLessThanOrEqual(80 + HUMANIZE_VELOCITY);
    }
    useProject.getState().undo();
    expect((await notes()).every((n) => n.velocity === 80)).toBe(true);
  });

  it("clamps the value and merges a slider drag into one undo step", async () => {
    const { noteEdits } = await import("./roll");
    openRoll(melodicClip().id);
    const before = (await notes()).map((n) => n.velocity);
    noteEdits.alignVelocity(200, { coalesce: true });
    noteEdits.alignVelocity(300, { coalesce: true });
    expect((await notes()).every((n) => n.velocity === 127)).toBe(true);
    useProject.getState().undo();
    expect((await notes()).map((n) => n.velocity)).toEqual(before);
  });
});
