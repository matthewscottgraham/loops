import { describe, expect, it } from "vitest";
import { createDemoProject } from "../model/demoProject";
import { compileSections } from "../model/compile";
import type { LoopsDocument } from "../model/types";
import { bankContent } from "./bankExport";

function document(): LoopsDocument {
  const town = createDemoProject();
  const far = { id: "far", name: "Unused", tick: 1_000_000 };
  town.sections = [...town.sections, far];
  town.paramMappings = [{ id: "m", parameterId: "p2", target: { kind: "tempo" }, curve: [{ x: 0, y: 0.5 }] }];
  const fanfare = { ...createDemoProject(), hitTick: 960, keepsTempo: true };
  return {
    activeSongId: "a",
    songs: [
      { id: "a", name: "Town", project: town },
      { id: "b", name: "Fanfare", project: fanfare },
    ],
    parameters: [
      { id: "p1", name: "Calm", default: 1 },
      { id: "p2", name: "Danger", default: 0.25 },
    ],
    signals: [
      {
        id: "s",
        name: "Combat",
        actions: [
          { kind: "playSong", songId: "b", when: "bar", fade: 2 },
          { kind: "goToSection", songId: "a", sectionId: town.sections[1].id, when: "sectionEnd" },
          { kind: "goToSection", songId: "a", sectionId: "far", when: "now" },
          { kind: "stinger", songId: "b", when: "beat", duckTo: 0.5 },
          { kind: "stinger", songId: "gone", when: "beat", duckTo: 0.5 },
          { kind: "setParameter", parameterId: "p2", value: 1, seconds: 3 },
          { kind: "stop" },
        ],
      },
    ],
  };
}

describe("bank export", () => {
  it("points signals at songs, sections and parameters by index", () => {
    expect(bankContent(document()).signals).toEqual([
      {
        name: "Combat",
        // The section after the song's end and the missing song are left out.
        actions: [
          { kind: "playSong", song: 1, when: "bar", fade: 2 },
          { kind: "goToSection", song: 0, section: 1, when: "sectionEnd" },
          { kind: "stinger", song: 1, when: "beat", duckTo: 0.5 },
          { kind: "setParameter", parameter: 1, value: 1, seconds: 3 },
          { kind: "stop" },
        ],
      },
    ]);
  });

  it("carries each song with its sections' names, mappings and stinger timing", () => {
    const doc = document();
    const { songs, parameters } = bankContent(doc);
    expect(parameters).toEqual([{ name: "Calm", default: 1 }, { name: "Danger", default: 0.25 }]);
    expect(songs.map((s) => [s.name, s.hitTick, s.keepsTempo])).toEqual([["Town", 0, false], ["Fanfare", 960, true]]);
    expect(songs[0].sectionNames).toEqual(["Intro", "Theme"]);
    expect(songs[0].model.sections).toEqual(compileSections(doc.songs[0].project));
    expect(songs[0].model.sections).toHaveLength(songs[0].sectionNames.length);
    expect(songs[0].model.mappings).toEqual([{ parameter: 1, target: { kind: "tempo" }, curve: [{ x: 0, y: 0.5 }] }]);
  });

  it("works for a project with no parameters or signals", () => {
    const { songs, parameters, signals } = bankContent({ activeSongId: "a", songs: [document().songs[0]] });
    expect([songs.length, parameters, signals]).toEqual([1, [], []]);
  });
});
