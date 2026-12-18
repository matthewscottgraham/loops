import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { extractLoop } from "../model/clips";
import { compileProject } from "../model/compile";
import { createDemoProject } from "../model/demoProject";
import { PPQ, type Project } from "../model/types";
import { exportLoopMidi, exportMidi } from "./midiExport";
import { importMidi } from "./midiImport";
import { parseProject, ProjectFileError, serializeProject } from "./projectFile";
import { readMidi, writeMidi, type MidiEvent } from "./smf";

const BAR = PPQ * 4;

/** Song as heard: per audible track, sorted notes in absolute ticks. */
function heard(p: Project) {
  const m = compileProject(p);
  const anySolo = p.tracks.some((t) => t.solo);
  return p.tracks
    .map((t, i) => ({ t, notes: m.tracks[i].notes }))
    .filter(({ t }) => !t.mute && (!anySolo || t.solo))
    .map(({ t, notes }) => ({
      name: t.name,
      program: t.program,
      isDrum: t.isDrum,
      notes: [...notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch).map((n) => `${n.pitch}@${n.tick}+${n.duration}`),
    }));
}

describe("SMF", () => {
  it("round-trips events, including long deltas", () => {
    const track: MidiEvent[] = [
      { tick: 0, type: "trackName", text: "Bass ♪" },
      { tick: 0, type: "program", channel: 3, program: 33 },
      { tick: 0, type: "noteOn", channel: 3, pitch: 40, velocity: 100 },
      { tick: 200000, type: "noteOff", channel: 3, pitch: 40, velocity: 64 },
      { tick: 200000, type: "endOfTrack" },
    ];
    const back = readMidi(writeMidi({ format: 1, ppq: 480, tracks: [[{ tick: 0, type: "tempo", microsPerQuarter: 500000 }], track] }));
    expect(back.ppq).toBe(480);
    expect(back.tracks[0][0]).toEqual({ tick: 0, type: "tempo", microsPerQuarter: 500000 });
    expect(back.tracks[1]).toEqual(track);
  });

  it("reads running status and note-on with velocity 0 as note-off", () => {
    // prettier-ignore
    const bytes = new Uint8Array([
      ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96],
      ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 13],
      0, 0x90, 60, 100, // note on
      48, 60, 0, // running status: velocity 0 = off
      0, 0xff, 0x2f, 0, 0,
    ]);
    const f = readMidi(bytes);
    expect(f.tracks[0].map((e) => e.type)).toEqual(["noteOn", "noteOff", "endOfTrack"]);
    expect(f.tracks[0][1].tick).toBe(48);
  });

  it("rejects files that aren't MIDI", () => {
    expect(() => readMidi(new TextEncoder().encode("hello"))).toThrow(/isn.t a MIDI file/);
  });
});

describe("project file", () => {
  it("reads chords saved by their notes as degrees of the key where the loop plays", () => {
    const demo = createDemoProject();
    const pat = Object.values(demo.patterns).find((x) => x.chords?.length)!;
    const old = JSON.parse(serializeProject(demo));
    // Am F C G, as files saved them before chords were degrees.
    old.project.songs[0].patterns[pat.id].chords = pat.chords!.map((c, i) => ({ id: c.id, startTick: c.startTick, lengthTicks: c.lengthTicks, inversion: c.inversion, octave: c.octave, ...[{ root: 9, typeId: "min" }, { root: 5, typeId: "maj" }, { root: 0, typeId: "maj" }, { root: 7, typeId: "maj" }][i] }));
    const back = parseProject(JSON.stringify(old));
    expect(back.patterns[pat.id].chords!.map((c) => [c.degree, c.shift, c.quality])).toEqual([[0, 0, null], [5, 0, null], [2, 0, null], [6, 0, null]]);
    expect(compileProject(back)).toEqual(compileProject(demo));
  });

  it("keeps the song's drum sounds, whole MIDI notes only", () => {
    const p = { ...createDemoProject(), drumSounds: [36, 38, 75] };
    expect(parseProject(serializeProject(p)).drumSounds).toEqual([36, 38, 75]);
    // Absent (the rock kit) stays absent; junk is dropped.
    expect(parseProject(serializeProject(createDemoProject())).drumSounds).toBeUndefined();
    const junk = JSON.parse(serializeProject(p));
    junk.project.songs[0].drumSounds = [36, "38", 300, 36.5, 42];
    expect(parseProject(JSON.stringify(junk)).drumSounds).toEqual([36, 42]);
  });

  it("round-trips a project", () => {
    const p = createDemoProject();
    expect(parseProject(serializeProject(p))).toEqual(p);
  });

  it("explains bad files and drops broken parts", () => {
    expect(() => parseProject("{")).toThrow(ProjectFileError);
    expect(() => parseProject(JSON.stringify({ app: "Other", project: {} }))).toThrow(/isn't a Crusty Loops project/);
    expect(() => parseProject(JSON.stringify({ app: "Loops", format: 99, project: {} }))).toThrow(/newer version/);
    // Projects saved under the app's old name still open.
    expect(parseProject(JSON.stringify({ app: "17t Looper", format: 1, project: { name: "Old" } })).name).toBe("Old");
    const p = createDemoProject();
    const raw = JSON.parse(serializeProject(p));
    raw.project.songs[0].clips.push({ id: "orphan", trackId: "nope", patternId: "nope" });
    raw.project.songs[0].tracks[0].volume = 7;
    const back = parseProject(JSON.stringify(raw));
    expect(back.clips.some((c) => c.id === "orphan")).toBe(false);
    expect(back.tracks[0].volume).toBe(1);
  });

  it("ignores pattern ids that name built-in object properties", () => {
    const raw = JSON.parse(serializeProject(createDemoProject()));
    const trackId = raw.project.songs[0].tracks[0].id;
    raw.project.songs[0].clips.push({ id: "inherited", trackId, patternId: "toString" }, { id: "proto", trackId, patternId: "__proto__" });
    // JSON.parse makes "__proto__" an ordinary own key, as a crafted file would.
    const text = JSON.stringify(raw).replace('"patterns":{', '"patterns":{"__proto__":{"name":"evil","notes":[]},');
    const back = parseProject(text);
    expect(back.clips.map((c) => c.id)).not.toContain("inherited");
    expect(back.clips.map((c) => c.id)).not.toContain("proto");
    expect(Object.getPrototypeOf(back.patterns)).toBe(Object.prototype);
  });

  it("keeps only #rrggbb track colours", () => {
    const raw = JSON.parse(serializeProject(createDemoProject()));
    raw.project.songs[0].tracks[0].color = "url(https://example.com/beacon)";
    raw.project.songs[0].tracks[1].color = "#ABCDEF";
    const back = parseProject(JSON.stringify(raw));
    expect(back.tracks[0].color).toBe("#38b8a8");
    expect(back.tracks[1].color).toBe("#ABCDEF");
  });
});

describe("MIDI export and import", () => {
  it("round-trips what you hear", () => {
    const p = produce(createDemoProject(), (d) => {
      d.tempoMap.push({ tick: BAR * 4, bpm: 96 });
      d.meterMap.push({ bar: 6, num: 7, den: 8 });
    });
    const { project: back, warnings } = importMidi(exportMidi(p), "Demo");
    expect(warnings).toEqual([]);
    expect(heard(back)).toEqual(heard(p));
    expect(back.tempoMap).toEqual(p.tempoMap);
    expect(back.meterMap).toEqual(p.meterMap);
    expect(back.key).toEqual(p.key);
    // Volume and pan go through MIDI's 0-127 steps.
    back.tracks.forEach((t, i) => {
      expect(t.volume).toBeCloseTo(p.tracks[i].volume, 2);
      expect(Math.abs(t.pan - p.tracks[i].pan)).toBeLessThan(0.02);
    });
  });

  it("leaves out muted tracks and respects solo", () => {
    const muted = produce(createDemoProject(), (d) => void (d.tracks[1].mute = true));
    expect(importMidi(exportMidi(muted), "x").project.tracks.map((t) => t.name)).not.toContain(muted.tracks[1].name);
    const solo = produce(createDemoProject(), (d) => void (d.tracks[2].solo = true));
    expect(importMidi(exportMidi(solo), "x").project.tracks.map((t) => t.name)).toEqual([solo.tracks[2].name]);
  });

  it("splits a type-0 file by channel, rescales time and fixes up loose ends", () => {
    const ev: MidiEvent[] = [
      { tick: 0, type: "keySignature", sharps: -1, minor: true }, // D minor
      { tick: 0, type: "program", channel: 0, program: 24 },
      { tick: 0, type: "noteOn", channel: 0, pitch: 62, velocity: 90 },
      { tick: 240, type: "noteOff", channel: 0, pitch: 62, velocity: 0 },
      { tick: 0, type: "noteOn", channel: 9, pitch: 36, velocity: 100 },
      { tick: 60, type: "noteOff", channel: 9, pitch: 36, velocity: 0 },
      { tick: 600, type: "timeSignature", num: 3, den: 4 }, // mid-bar: moves to bar 2
      { tick: 1920, type: "noteOn", channel: 0, pitch: 64, velocity: 80 }, // never ends
      { tick: 2400, type: "endOfTrack" },
    ];
    const { project } = importMidi(writeMidi({ format: 0, ppq: 480, tracks: [ev] }), "Song");
    expect(project.tracks.map((t) => [t.name, t.isDrum, t.program])).toEqual([
      ["Acoustic Guitar (nylon)", false, 24],
      ["Drums", true, 0],
    ]);
    expect(project.key).toEqual({ root: 2, scale: "minor" });
    expect(project.meterMap).toEqual([{ bar: 0, num: 4, den: 4 }, { bar: 1, num: 3, den: 4 }]);
    const guitar = project.patterns[project.clips[0].patternId].notes;
    expect(guitar.map((n) => [n.pitch, n.startTick, n.durationTicks])).toEqual([
      [62, 0, 480],
      [64, 3840, 960],
    ]);
    // Clips run to the end of the last bar with notes: bar 1 (3/4) holds the unfinished note.
    expect(project.clips[0].lengthTicks).toBe(BAR + 3 * PPQ);
  });

  it("warns when there are more instrument tracks than fit", () => {
    const tracks: MidiEvent[][] = Array.from({ length: 17 }, (_, i) => [
      { tick: 0, type: "trackName", text: `T${i}` },
      { tick: 0, type: "noteOn", channel: i % 9, pitch: 60, velocity: 100 },
      { tick: 100, type: "noteOff", channel: i % 9, pitch: 60, velocity: 0 },
    ]);
    const { project, warnings } = importMidi(writeMidi({ format: 1, ppq: 96, tracks }), "Big");
    expect(project.tracks).toHaveLength(15);
    expect(warnings[0]).toMatch(/2 tracks were left out \(T15, T16\)/);
  });
});

describe("exporting part of a song", () => {
  it("exports the loop region starting at zero, with the tempo and meter in force there", () => {
    const p = produce(createDemoProject(), (d) => {
      d.tempoMap.push({ tick: BAR * 2, bpm: 90 }, { tick: BAR * 5, bpm: 140 });
      d.meterMap.push({ bar: 6, num: 3, den: 4 });
    });
    const range = { startTick: BAR * 4, endTick: BAR * 7 };
    const { project: back } = importMidi(exportMidi(p, range), "Region");
    expect(back.tempoMap).toEqual([{ tick: 0, bpm: 90 }, { tick: BAR, bpm: 140 }]);
    expect(back.meterMap).toEqual([{ bar: 0, num: 4, den: 4 }, { bar: 2, num: 3, den: 4 }]);
    // Same notes as the song inside the range, shifted to zero and cut at its end.
    const expected = heard(p).map((t) => ({
      ...t,
      notes: compileProject(p).tracks[p.tracks.findIndex((x) => x.name === t.name)].notes
        .filter((n) => n.tick >= range.startTick && n.tick < range.endTick)
        .sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
        .map((n) => `${n.pitch}@${n.tick - range.startTick}+${Math.min(n.duration, range.endTick - n.tick)}`),
    }));
    expect(heard(back)).toEqual(expected);
  });

  it("exports one pass of a loop on its own", () => {
    const p = produce(createDemoProject(), (d) => void d.tempoMap.push({ tick: BAR * 4, bpm: 128 }));
    const leadTrack = p.tracks.find((t) => t.name === "Lead")!;
    const lead = p.clips.find((c) => c.trackId === leadTrack.id)!; // the melody, starting at bar 5
    const bytes = exportLoopMidi(p, lead.id)!;
    const { project: back } = importMidi(bytes, "Melody");
    expect(back.tracks.map((t) => t.name)).toEqual(["Lead"]);
    expect(back.tempoMap).toEqual([{ tick: 0, bpm: 128 }]);
    const pat = p.patterns[lead.patternId];
    expect(back.patterns[back.clips[0].patternId].notes.map((n) => [n.pitch, n.startTick])).toEqual(
      pat.notes.map((n) => [n.pitch, n.startTick]),
    );
    // The file ends exactly at the loop's end.
    const f = readMidi(bytes);
    expect(f.tracks[1].at(-1)).toMatchObject({ type: "endOfTrack", tick: pat.lengthTicks });
    expect(exportLoopMidi(p, "nope")).toBeNull();
  });

  it("keeps reverb and chorus sends", () => {
    const p = produce(createDemoProject(), (d) => {
      d.tracks[1].reverb = 0.7;
      d.tracks[1].chorus = 0.25;
    });
    const back = importMidi(exportMidi(p), "x").project.tracks[1];
    expect(back.reverb).toBeCloseTo(0.7, 2);
    expect(back.chorus).toBeCloseTo(0.25, 2);
  });
});

describe("extract loop", () => {
  it("cuts a loop out of a long clip without changing the song", () => {
    const { project: imported } = importMidi(exportMidi(createDemoProject()), "Demo");
    const lead = imported.clips.find((c) => imported.tracks.find((t) => t.id === c.trackId)?.name === "Lead")!;
    const before = heard(imported);
    const p = produce(imported, (d) => void extractLoop(d, [lead.id], BAR * 4, BAR * 6, (s) => `${s.name} loop`, ["new"]));
    expect(heard(p)).toEqual(before);
    const clip = p.clips.find((c) => c.id === "new")!;
    expect(clip).toMatchObject({ startTick: BAR * 4, lengthTicks: BAR * 2, offsetTicks: 0 });
    const pat = p.patterns[clip.patternId];
    expect(pat).toMatchObject({ name: "Lead loop", lengthTicks: BAR * 2 });
    expect(pat.notes.length).toBeGreaterThan(0);
    expect(pat.notes.every((n) => n.startTick + n.durationTicks <= BAR * 2)).toBe(true);
    // The long clip now plays around the new loop.
    expect(p.clips.filter((c) => c.trackId === lead.trackId).map((c) => [c.startTick, c.lengthTicks]).sort((a, b) => a[0] - b[0])).toEqual([
      [0, BAR * 4],
      [BAR * 4, BAR * 2],
      [BAR * 6, BAR * 2],
    ]);
  });
});
