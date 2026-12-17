import { describe, expect, it } from "vitest";
import { parseDocument, serializeDocument } from "../files/projectFile";
import { createDemoProject } from "./demoProject";
import { MAX_ACTIONS, MAX_FADE_SECONDS, MAX_GLIDE_SECONDS, newSignal, readSignals } from "./signals";
import { singleSongDocument } from "./songs";
import type { Signal } from "./types";

describe("signals", () => {
  it("are named in turn, skipping names taken", () => {
    const first = newSignal([]);
    expect(first.name).toBe("Signal 1");
    expect(newSignal([{ ...first, name: "Signal 2" }]).name).toBe("Signal 3");
  });

  it("are checked when read", () => {
    const out = readSignals([
      { id: "a", name: "  Combat  ", actions: [{ kind: "setParameter", parameterId: "p", value: 7, seconds: 900 }, { kind: "goToSection", songId: "s", sectionId: "x", when: "someday" }, { kind: "explode" }, null] },
      { id: "f", name: "Fades", actions: [{ kind: "playSong", songId: "s", when: "beat", fade: 900 }, { kind: "playSong" }, { kind: "stop", fade: -1 }, { kind: "stop", fade: 2 }, { kind: "stinger", songId: "s", when: "bar", duckTo: 3 }, { kind: "stinger", songId: "s" }] },
      { id: "a", name: "Duplicate", actions: [] },
      { id: "b", name: 4, actions: "none" },
      { id: "c", name: "Busy", actions: Array(MAX_ACTIONS + 5).fill({ kind: "stop" }) },
      "junk",
    ]);
    expect(out.map((s) => s.name)).toEqual(["Combat", "Fades", "Signal 3", "Busy"]);
    expect(out[0].actions).toEqual([
      { kind: "setParameter", parameterId: "p", value: 1, seconds: MAX_GLIDE_SECONDS },
      { kind: "goToSection", songId: "s", sectionId: "x", when: "bar" },
    ]);
    expect(out[1].actions).toEqual([{ kind: "playSong", songId: "s", when: "beat", fade: MAX_FADE_SECONDS }, { kind: "stop" }, { kind: "stop", fade: 2 }, { kind: "stinger", songId: "s", when: "bar", duckTo: 1 }, { kind: "stinger", songId: "s", when: "bar", duckTo: 0.5 }]);
    expect(out[3].actions).toHaveLength(MAX_ACTIONS);
    expect(readSignals({})).toEqual([]);
  });

  it("keep a stinger song's hit point and tempo", () => {
    const read = (extra: object) => parseDocument(serializeDocument(singleSongDocument({ ...createDemoProject(), ...extra } as never))).songs[0].project;
    expect(read({ hitTick: 1920, keepsTempo: true })).toMatchObject({ hitTick: 1920, keepsTempo: true });
    const plain = read({ hitTick: -5, keepsTempo: "yes" });
    expect("hitTick" in plain || "keepsTempo" in plain).toBe(false);
  });

  it("are saved with the project, without actions that point at nothing", () => {
    const base = singleSongDocument({ ...createDemoProject(), sections: [{ id: "sec", tick: 0, name: "Intro" }] } as never, "Song 1");
    const songId = base.songs[0].id;
    const good: Signal["actions"] = [{ kind: "goToSection", songId, sectionId: "sec", when: "sectionEnd" }, { kind: "setParameter", parameterId: "p1", value: 0.5, seconds: 2 }, { kind: "playSong", songId, when: "bar", fade: 1.5 }, { kind: "stop" }];
    const dead: Signal["actions"] = [{ kind: "playSong", songId: "gone", when: "bar" }, { kind: "goToSection", songId, sectionId: "gone", when: "bar" }, { kind: "setParameter", parameterId: "gone", value: 1 }];
    const back = parseDocument(serializeDocument({ ...base, parameters: [{ id: "p1", name: "Intensity", default: 0 }], signals: [{ id: "s1", name: "Combat", actions: [...good, ...dead] }] }));
    expect(back.signals).toEqual([{ id: "s1", name: "Combat", actions: good }]);
  });
});
