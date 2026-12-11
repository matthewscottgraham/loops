import { describe, expect, it } from "vitest";
import { addMeterChange, addTempoChange, removeTempoChange, setLoopRegion, setTempoAt, toggleLoop, updateTrack } from "./actions";
import { assignChannels, clipNotes, compileProject, songEndTick } from "./compile";
import { createDemoProject } from "./demoProject";
import { createProjectStore } from "./store";
import { barLines, barToTick, bpmAt, formatPosition, snapToBar, snapToBeat, tickToPosition, tickToSeconds } from "./time";
import { PPQ, type Clip, type Pattern, type Project, type Track } from "./types";

const BAR = PPQ * 4;
const NO_KEY = { key: null };

describe("time maps", () => {
  const meters = [
    { bar: 0, num: 4, den: 4 },
    { bar: 2, num: 7, den: 8 },
    { bar: 4, num: 3, den: 4 },
  ];

  it("converts bars to ticks across meter changes", () => {
    expect(barToTick(PPQ, meters, 0)).toBe(0);
    expect(barToTick(PPQ, meters, 2)).toBe(2 * BAR);
    expect(barToTick(PPQ, meters, 3)).toBe(2 * BAR + 7 * 480);
    expect(barToTick(PPQ, meters, 4)).toBe(2 * BAR + 14 * 480);
    expect(barToTick(PPQ, meters, 5)).toBe(2 * BAR + 14 * 480 + 3 * PPQ);
  });

  it("converts ticks to bar/beat positions", () => {
    const p = tickToPosition(PPQ, meters, 2 * BAR + 7 * 480 + 3 * 480 + 120);
    expect(p).toMatchObject({ bar: 3, beat: 3, tickInBeat: 120, meter: { num: 7, den: 8 } });
    expect(formatPosition(p, PPQ)).toBe("4.4.2");
  });

  it("round-trips bar lines and snaps to bars", () => {
    const lines = barLines(PPQ, meters, barToTick(PPQ, meters, 6));
    expect(lines.map((l) => l.bar)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(lines[3].meter).toEqual({ num: 7, den: 8 });
    expect(snapToBar(PPQ, meters, BAR + 100)).toBe(BAR);
    expect(snapToBar(PPQ, meters, BAR + 3000)).toBe(2 * BAR);
    expect(snapToBeat(PPQ, meters, 2 * BAR + 500)).toBe(2 * BAR + 480);
    expect(snapToBeat(PPQ, meters, 2 * BAR + 100)).toBe(2 * BAR);
  });

  it("defaults to 4/4 and 120 bpm with empty maps", () => {
    expect(barToTick(PPQ, [], 3)).toBe(3 * BAR);
    expect(bpmAt([], 1000)).toBe(120);
  });

  it("integrates tempo changes into seconds", () => {
    const tempo = [
      { tick: 0, bpm: 120 },
      { tick: 4 * PPQ, bpm: 60 },
    ];
    expect(tickToSeconds(PPQ, tempo, 4 * PPQ)).toBeCloseTo(2);
    expect(tickToSeconds(PPQ, tempo, 6 * PPQ)).toBeCloseTo(4);
    expect(bpmAt(tempo, 4 * PPQ)).toBe(60);
  });
});

describe("compile", () => {
  const pattern: Pattern = {
    id: "p",
    name: "p",
    lengthTicks: BAR,
    notes: [
      { id: "a", pitch: 60, startTick: 0, durationTicks: 480, velocity: 100 },
      { id: "b", pitch: 62, startTick: 3 * PPQ, durationTicks: 2 * PPQ, velocity: 90 },
    ],
  };
  const clip = (over: Partial<Clip>): Clip => ({ id: "c", trackId: "t", patternId: "p", startTick: 0, lengthTicks: BAR, offsetTicks: 0, ...over });

  it("repeats the pattern to fill the clip and cuts notes at the clip end", () => {
    const notes = clipNotes(clip({ startTick: BAR, lengthTicks: 2.5 * BAR }), pattern, NO_KEY);
    expect(notes.map((n) => [n.tick, n.duration, n.pitch])).toEqual([
      [BAR, 480, 60],
      [BAR + 3 * PPQ, 2 * PPQ, 62],
      [2 * BAR, 480, 60],
      [2 * BAR + 3 * PPQ, 2 * PPQ, 62],
      [3 * BAR, 480, 60],
    ]);
  });

  it("applies the clip offset", () => {
    const notes = clipNotes(clip({ lengthTicks: BAR, offsetTicks: 3 * PPQ }), pattern, NO_KEY);
    expect(notes.map((n) => [n.tick, n.pitch])).toEqual([
      [0, 62],
      [PPQ, 60],
    ]);
  });

  it("assigns channels with drums on 10 and others skipping it", () => {
    const t = (id: string, isDrum = false) => ({ id, isDrum }) as Track;
    const tracks = [...Array(10).keys()].map((i) => t(`m${i}`)).concat(t("d", true));
    const ch = assignChannels(tracks);
    expect(ch.get("d")).toBe(9);
    expect(ch.get("m8")).toBe(8);
    expect(ch.get("m9")).toBe(10);
  });

  it("compiles the demo: linked clips share notes, song end rounds to bars", () => {
    const p = createDemoProject();
    const model = compileProject(p);
    expect(model.endTick).toBe(8 * BAR);
    expect(model.loopRegion).toEqual({ startTick: 0, endTick: 8 * BAR });
    const bass = model.tracks[1];
    const firstHalf = bass.notes.filter((n) => n.tick < 4 * BAR);
    const secondHalf = bass.notes.filter((n) => n.tick >= 4 * BAR);
    expect(secondHalf.map((n) => n.tick - 4 * BAR)).toEqual(firstHalf.map((n) => n.tick));
    expect(model.tracks[0].channel).toBe(9);
    expect(model.tracks[0].notes.length).toBe(13 * 8);
  });

  it("returns no song end for an empty project", () => {
    expect(songEndTick({ ...createDemoProject(), clips: [] })).toBe(0);
  });
});

describe("actions", () => {
  const base = (): Project => createDemoProject();

  it("edits the tempo in effect, adds and removes changes", () => {
    const p = base();
    addTempoChange(p, 4 * BAR, 140);
    setTempoAt(p, 5 * BAR, 150);
    expect(p.tempoMap).toEqual([
      { tick: 0, bpm: 110 },
      { tick: 4 * BAR, bpm: 150 },
    ]);
    removeTempoChange(p, 0);
    expect(p.tempoMap.length).toBe(2);
    removeTempoChange(p, 4 * BAR);
    expect(p.tempoMap.length).toBe(1);
    setTempoAt(p, 0, 9999);
    expect(p.tempoMap[0].bpm).toBe(400);
  });

  it("rejects invalid meters", () => {
    const p = base();
    addMeterChange(p, 2, 5, 3);
    expect(p.meterMap.length).toBe(1);
    addMeterChange(p, 2, 5, 8);
    expect(p.meterMap[1]).toEqual({ bar: 2, num: 5, den: 8 });
  });

  it("normalises loop region order and toggles", () => {
    const p = base();
    setLoopRegion(p, 2 * BAR, BAR);
    expect(p.loopRegion).toEqual({ startTick: BAR, endTick: 2 * BAR, enabled: true });
    toggleLoop(p);
    expect(p.loopRegion?.enabled).toBe(false);
    p.loopRegion = null;
    toggleLoop(p);
    expect(p.loopRegion).toEqual({ startTick: 0, endTick: 4 * BAR, enabled: true });
  });
});

describe("undo/redo", () => {
  it("undoes and redoes edits", () => {
    const store = createProjectStore(createDemoProject());
    const s = store.getState;
    s().edit("tempo", (d) => setTempoAt(d, 0, 90));
    s().edit("meter", (d) => addMeterChange(d, 2, 3, 4));
    expect(s().past.length).toBe(2);
    s().undo();
    expect(s().project.meterMap.length).toBe(1);
    s().undo();
    expect(s().project.tempoMap[0].bpm).toBe(110);
    s().undo(); // no-op
    s().redo();
    s().redo();
    expect(s().project.tempoMap[0].bpm).toBe(90);
    expect(s().project.meterMap.length).toBe(2);
  });

  it("clears redo on a new edit and ignores no-op edits", () => {
    const store = createProjectStore(createDemoProject());
    const s = store.getState;
    s().edit("a", (d) => setTempoAt(d, 0, 90));
    s().undo();
    s().edit("noop", () => {});
    expect(s().future.length).toBe(1);
    s().edit("b", (d) => setTempoAt(d, 0, 100));
    expect(s().future.length).toBe(0);
  });

  it("coalesces rapid edits with the same key into one step", () => {
    let t = 0;
    const store = createProjectStore(createDemoProject(), () => t);
    const s = store.getState;
    const id = s().project.tracks[0].id;
    for (const v of [0.5, 0.4, 0.3]) {
      t += 100;
      s().edit("vol", (d) => updateTrack(d, id, { volume: v }), { coalesceKey: `vol:${id}` });
    }
    t += 5000;
    s().edit("vol", (d) => updateTrack(d, id, { volume: 0.2 }), { coalesceKey: `vol:${id}` });
    expect(s().past.length).toBe(2);
    s().undo();
    expect(s().project.tracks[0].volume).toBe(0.3);
    s().undo();
    expect(s().project.tracks[0].volume).toBe(0.85);
  });
});
