import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
let playing = true;
vi.mock("./transport", () => ({
  jumpTo: async (...a: unknown[]) => void calls.push(["jump", ...a]),
  seek: async (...a: unknown[]) => void calls.push(["seek", ...a]),
  playSong: async (id: string, _project: unknown, ...a: unknown[]) => void calls.push(["play", id, ...a]),
  playStinger: async (id: string, _project: unknown, ...a: unknown[]) => void calls.push(["stinger", id, ...a]),
  stop: async () => void calls.push(["stop"]),
  fadeOut: async (...a: unknown[]) => void calls.push(["fade out", ...a]),
  stopAudition: async () => {},
  useTransport: { getState: () => ({ playing }) },
}));
vi.mock("./parameters", () => ({ setParameterValue: (...a: unknown[]) => void calls.push(["set", ...a]) }));

const { createDemoProject } = await import("../model/demoProject");
const { useProject } = await import("./project");
const { useSongs } = await import("./songs");
const { actionProblem, addAction, addSignal, fireSignal, removeAction, renameSignal, setAction } = await import("./signals");

describe("firing a signal", () => {
  beforeEach(() => {
    calls.length = 0;
    playing = true;
    useProject.setState((s) => ({ project: { ...s.project, sections: [{ id: "sec", tick: 3840, name: "Combat" }] } }));
    useSongs.setState({ signals: [], parameters: [{ id: "p1", name: "Intensity", default: 0 }] });
  });

  it("runs its actions in order, skipping ones that can't run", async () => {
    const songId = useSongs.getState().activeId;
    const id = addSignal()!;
    addAction(id, { kind: "setParameter", parameterId: "p1", value: 1, seconds: 2 });
    addAction(id, { kind: "goToSection", songId, sectionId: "gone", when: "bar" });
    addAction(id, { kind: "setParameter", parameterId: "gone", value: 1 });
    addAction(id, { kind: "goToSection", songId, sectionId: "sec", when: "bar" });
    addAction(id, { kind: "stop" });
    await fireSignal(id);
    expect(calls).toEqual([["set", "p1", 1, 2], ["jump", 3840, "bar"], ["stop"]]);
  });

  it("fades to a section, or goes to one in another song", async () => {
    const { activeId: songId, entries } = useSongs.getState();
    const other = { ...entries[0], id: "other", name: "Boss", project: { ...entries[0].project, sections: [{ id: "far", tick: 960, name: "Phase 2" }] } };
    useSongs.setState({ entries: [entries[0], other] });
    const id = addSignal()!;
    addAction(id, { kind: "goToSection", songId, sectionId: "sec", when: "bar", fade: 2 });
    addAction(id, { kind: "goToSection", songId: "other", sectionId: "far", when: "beat" });
    addAction(id, { kind: "playSong", songId: "other", when: "sectionEnd", fade: 4 });
    addAction(id, { kind: "playSong", songId: "gone", when: "now" });
    addAction(id, { kind: "stop", fade: 3 });
    await fireSignal(id);
    expect(calls).toEqual([["play", songId, 3840, "bar", 2], ["play", "other", 960, "beat", undefined], ["play", "other", 0, "sectionEnd", 4], ["fade out", 3]]);

    // Stopped, going to a section shows its song and moves the playhead.
    calls.length = 0;
    playing = false;
    removeAction(id, 4);
    removeAction(id, 3);
    removeAction(id, 2);
    await fireSignal(id);
    expect(calls).toEqual([["seek", 3840], ["seek", 0], ["seek", 960]]);
    expect(useSongs.getState().activeId).toBe("other");
    useSongs.setState({ entries: [entries[0]], activeId: songId });
  });

  it("plays a stinger, unless its song is empty or gone", async () => {
    const { activeId: songId } = useSongs.getState();
    const id = addSignal()!;
    addAction(id, { kind: "stinger", songId, when: "bar", duckTo: 0.4 });
    addAction(id, { kind: "stinger", songId: "gone", when: "bar", duckTo: 0.4 });
    const { project } = useProject.getState();
    useProject.setState({ project: { ...project, clips: [] } });
    expect(actionProblem(useSongs.getState().signals[0].actions[0])).toBe("Song is empty");
    useProject.setState({ project: createDemoProject() });
    expect(actionProblem(useSongs.getState().signals[0].actions[0])).toBeNull();
    expect(actionProblem(useSongs.getState().signals[0].actions[1])).toBe("Song missing");
    await fireSignal(id);
    expect(calls).toEqual([["stinger", songId, "bar", 0.4]]);
    useProject.setState({ project });
  });

  it("says why an action can't run", () => {
    const songId = useSongs.getState().activeId;
    expect(actionProblem({ kind: "goToSection", songId, sectionId: "sec", when: "bar" })).toBeNull();
    expect(actionProblem({ kind: "goToSection", songId, sectionId: "gone", when: "bar" })).toBe("Section missing");
    expect(actionProblem({ kind: "playSong", songId: "gone", when: "now" })).toBe("Song missing");
    expect(actionProblem({ kind: "setParameter", parameterId: "gone", value: 0 })).toBe("Parameter missing");
  });

  it("can be edited", () => {
    const id = addSignal()!;
    addAction(id, { kind: "stop" });
    addAction(id, { kind: "stop" });
    setAction(id, 1, { kind: "setParameter", parameterId: "p1", value: 0.5 });
    removeAction(id, 0);
    renameSignal(id, " Combat ");
    renameSignal(id, "  ");
    expect(useSongs.getState().signals).toEqual([{ id, name: "Combat", actions: [{ kind: "setParameter", parameterId: "p1", value: 0.5 }] }]);
  });
});
