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
