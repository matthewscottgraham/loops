import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("./transport", () => ({
  jumpTo: async (...a: unknown[]) => void calls.push(["jump", ...a]),
  stop: async () => void calls.push(["stop"]),
}));
vi.mock("./parameters", () => ({ setParameterValue: (...a: unknown[]) => void calls.push(["set", ...a]) }));

const { useProject } = await import("./project");
const { useSongs } = await import("./songs");
const { actionProblem, addAction, addSignal, fireSignal, removeAction, renameSignal, setAction } = await import("./signals");

describe("firing a signal", () => {
  beforeEach(() => {
    calls.length = 0;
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

  it("says why an action can't run", () => {
    const songId = useSongs.getState().activeId;
    expect(actionProblem({ kind: "goToSection", songId, sectionId: "sec", when: "bar" })).toBeNull();
    expect(actionProblem({ kind: "goToSection", songId, sectionId: "gone", when: "bar" })).toBe("Section missing");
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
