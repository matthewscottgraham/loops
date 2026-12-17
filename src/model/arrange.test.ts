import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { addSection, deletePattern, deleteSection, duplicateSection, placePattern, removeSection, sectionEnd, setSectionEnd } from "./arrange";
import { compileProject, compileSections, songEndTick } from "./compile";
import { parseProject, serializeProject } from "../files/projectFile";
import { createDemoProject } from "./demoProject";
import { PPQ, type Project } from "./types";

const BAR = PPQ * 4;

/** What each track plays, as "pitch@tick+duration". */
const heard = (p: Project) =>
  compileProject(p).tracks.map((t) => [...t.notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch).map((n) => `${n.pitch}@${n.tick}+${n.duration}`));

/** The demo song (8 bars) with sections at bars 1, 3 and 5, a tempo change at bar 4 and 3/4 from bar 6. */
function song(): Project {
  return produce(createDemoProject(), (d) => {
    d.sections = [];
    addSection(d, 0, "Intro", "intro");
    addSection(d, 2 * BAR, "Verse", "verse");
    addSection(d, 4 * BAR, "Chorus", "chorus");
    d.tempoMap.push({ tick: 3 * BAR, bpm: 100 });
    d.meterMap.push({ bar: 6, num: 3, den: 4 });
    d.loopRegion = { startTick: 4 * BAR, endTick: 6 * BAR, enabled: true };
  });
}

describe("sections", () => {
  it("run to the next section, and the last to the song's end", () => {
    const p = song();
    expect(sectionEnd(p, 0)).toBe(2 * BAR);
    expect(sectionEnd(p, 1)).toBe(4 * BAR);
    // Clips end 8 bars of 4/4 in; from bar 7 that's 2⅔ bars of 3/4, rounded up to a bar.
    expect(sectionEnd(p, 2)).toBe(6 * BAR + 3 * 3 * PPQ);
  });

  it("are kept sorted; adding at an existing bar renames it; removing keeps the music", () => {
    const p = produce(song(), (d) => {
      addSection(d, BAR, "Pickup", "pickup");
      addSection(d, 2 * BAR, "Verse A");
      removeSection(d, "chorus");
    });
    expect(p.sections.map((s) => s.name)).toEqual(["Intro", "Pickup", "Verse A"]);
    expect(heard(p)).toEqual(heard(song()));
  });

  it("duplicating inserts a linked copy of the bars and pushes the rest later", () => {
    const before = song();
    const p = produce(before, (d) => void duplicateSection(d, "verse", "verse2"));
    const L = 2 * BAR;
    expect(p.sections.map((s) => [s.name, s.tick / BAR])).toEqual([["Intro", 0], ["Verse", 2], ["Verse 2", 4], ["Chorus", 6]]);
    // Bars 3-4 play twice; everything from bar 5 on is 2 bars later.
    const shift = (track: string[]) =>
      track.flatMap((s) => {
        const [pitch, rest] = s.split("@");
        const [tick, dur] = rest.split("+").map(Number);
        if (tick < 2 * BAR) return [s];
        if (tick < 4 * BAR) return [s, `${pitch}@${tick + L}+${dur}`];
        return [`${pitch}@${tick + L}+${dur}`];
      });
    const sortNotes = (t: string[]) => [...t].sort((a, b) => Number(a.split("@")[1].split("+")[0]) - Number(b.split("@")[1].split("+")[0]) || Number(a.split("@")[0]) - Number(b.split("@")[0]));
    expect(heard(p).map(sortNotes)).toEqual(heard(before).map(shift).map(sortNotes));
    // The copy repeats the verse's tempo change; the chorus keeps its tempo and metre.
    expect(p.tempoMap).toEqual([{ tick: 0, bpm: 110 }, { tick: 3 * BAR, bpm: 100 }, { tick: 4 * BAR, bpm: 110 }, { tick: 5 * BAR, bpm: 100 }]);
    expect(p.meterMap).toEqual([{ bar: 0, num: 4, den: 4 }, { bar: 8, num: 3, den: 4 }]);
    expect(p.loopRegion).toMatchObject({ startTick: 6 * BAR, endTick: 8 * BAR });
    // Copies are linked to the originals.
    const patterns = new Set(Object.keys(p.patterns));
    expect(patterns).toEqual(new Set(Object.keys(before.patterns)));
  });

  it("deleting removes the bars and closes the gap; it undoes a duplicate", () => {
    const before = song();
    const dup = produce(before, (d) => void duplicateSection(d, "verse", "verse2"));
    const back = produce(dup, (d) => deleteSection(d, "verse2"));
    expect(heard(back)).toEqual(heard(before));
    expect(back.tempoMap).toEqual(before.tempoMap);
    expect(back.meterMap).toEqual(before.meterMap);
    expect(back.sections).toEqual(before.sections);
    expect(back.loopRegion).toEqual(before.loopRegion);

    const noIntro = produce(before, (d) => deleteSection(d, "intro"));
    expect(noIntro.sections.map((s) => [s.name, s.tick / BAR])).toEqual([["Verse", 0], ["Chorus", 2]]);
    expect(noIntro.meterMap).toEqual([{ bar: 0, num: 4, den: 4 }, { bar: 4, num: 3, den: 4 }]);
    expect(Math.max(...noIntro.clips.map((c) => c.startTick + c.lengthTicks))).toBe(6 * BAR);
  });
});

describe("loops", () => {
  it("places a linked pass of a loop, overwriting what's there", () => {
    const p0 = createDemoProject();
    const bass = p0.clips[1];
    const p = produce(p0, (d) => void placePattern(d, bass.patternId, p0.tracks[2].id, BAR, "placed"));
    const placed = p.clips.find((c) => c.id === "placed")!;
    expect(placed).toMatchObject({ trackId: p0.tracks[2].id, startTick: BAR, lengthTicks: p0.patterns[bass.patternId].lengthTicks, patternId: bass.patternId });
    const others = p.clips.filter((c) => c.trackId === p0.tracks[2].id && c.id !== "placed");
    expect(others.every((c) => c.startTick + c.lengthTicks <= BAR || c.startTick >= BAR + placed.lengthTicks)).toBe(true);
    expect(produce(p0, (d) => void placePattern(d, "nope", p0.tracks[0].id, 0)).clips).toHaveLength(p0.clips.length);
  });

  it("deleting a loop removes every clip that plays it", () => {
    const p0 = createDemoProject();
    const id = p0.clips[1].patternId;
    const p = produce(p0, (d) => deletePattern(d, id));
    expect(p.clips.some((c) => c.patternId === id)).toBe(false);
    expect(p.patterns[id]).toBeUndefined();
  });
});

describe("section ends", () => {
  it("compile to where each section goes: itself to loop, another's start, or on", () => {
    const p = produce(song(), (d) => {
      setSectionEnd(d, "verse", { kind: "loop" });
      setSectionEnd(d, "intro", { kind: "goTo", sectionId: "chorus" });
    });
    const end = songEndTick(p);
    expect(compileSections(p)).toEqual([
      { start: 0, end: 2 * BAR, next: 4 * BAR },
      { start: 2 * BAR, end: 4 * BAR, next: 2 * BAR },
      { start: 4 * BAR, end },
    ]);
    expect(compileProject(p).sections).toEqual(compileSections(p));
  });

  it("going to itself is looping; to a missing section, carrying on", () => {
    const p = produce(song(), (d) => {
      setSectionEnd(d, "verse", { kind: "goTo", sectionId: "verse" });
      setSectionEnd(d, "intro", { kind: "goTo", sectionId: "nowhere" });
    });
    expect(p.sections.find((s) => s.id === "verse")!.end).toEqual({ kind: "loop" });
    expect(p.sections.find((s) => s.id === "intro")!.end).toBeUndefined();
    expect(produce(p, (d) => setSectionEnd(d, "verse", null)).sections.find((s) => s.id === "verse")!.end).toBeUndefined();
  });

  it("forget a section that's removed or deleted", () => {
    const p = produce(song(), (d) => {
      setSectionEnd(d, "intro", { kind: "goTo", sectionId: "chorus" });
      setSectionEnd(d, "verse", { kind: "goTo", sectionId: "chorus" });
    });
    expect(produce(p, (d) => removeSection(d, "chorus")).sections.every((s) => !s.end)).toBe(true);
    expect(produce(p, (d) => deleteSection(d, "chorus")).sections.every((s) => !s.end)).toBe(true);
  });

  it("are saved, and checked when read", () => {
    const p = produce(song(), (d) => {
      setSectionEnd(d, "verse", { kind: "loop" });
      setSectionEnd(d, "intro", { kind: "goTo", sectionId: "chorus" });
    });
    const back = parseProject(serializeProject(p));
    expect(back.sections.map((s) => s.end)).toEqual([{ kind: "goTo", sectionId: "chorus" }, { kind: "loop" }, undefined]);

    const raw = JSON.parse(serializeProject(p));
    const secs = raw.project.songs[0].sections;
    secs[0].end = { kind: "goTo", sectionId: "gone" };
    secs[1].end = { kind: "goTo", sectionId: secs[1].id };
    secs[2].end = { kind: "explode" };
    expect(parseProject(JSON.stringify(raw)).sections.map((s) => s.end)).toEqual([undefined, { kind: "loop" }, undefined]);
  });
});


describe("a stinger's hit point", () => {
  it("moves with the bars around it", async () => {
    const { createDemoProject } = await import("./demoProject");
    const { produce } = await import("immer");
    const arrange = await import("./arrange");
    const demo = createDemoProject();
    const [intro, theme] = demo.sections;
    const hit = theme.tick + demo.ppq;
    const marked = produce(demo, (d) => arrange.setHitTick(d, hit));
    expect(produce(marked, (d) => void arrange.duplicateSection(d, intro.id)).hitTick).toBe(hit + theme.tick);
    expect(produce(marked, (d) => arrange.deleteSection(d, intro.id)).hitTick).toBe(demo.ppq);
    // Deleted with its own bars, it goes to where they were.
    expect(produce(marked, (d) => arrange.deleteSection(d, theme.id)).hitTick).toBe(theme.tick);
    expect(produce(marked, (d) => arrange.setHitTick(d, 0)).hitTick).toBeUndefined();
  });
});
