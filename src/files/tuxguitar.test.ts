/// <reference types="node" />
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../model/compile";
import { PPQ } from "../model/types";
import { importTuxGuitar, tgToProject } from "./tgImport";
import { readTg, type TgSong, type TgTrack } from "./tuxguitar";

// Sample songs aren't in the repository (they're the author's own music);
// tests that read them run only where the folder exists.
const DIR = join(import.meta.dirname, "../../sampleTGs");
const SAMPLES = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".tg")) : [];
const itSample = it.skipIf(SAMPLES.length === 0);
const sample = (f: string) => new Uint8Array(readFileSync(join(DIR, f)));
const BAR = PPQ * 4;
const STANDARD = [64, 59, 55, 50, 45, 40];

describe("TuxGuitar reader (0.9, 1.0, 1.1)", () => {
  itSample.each(SAMPLES.length ? SAMPLES : ["(no samples)"])("reads %s completely", (f) => {
    const song = readTg(sample(f));
    expect(song.trailingBytes).toBe(0);
    for (const tr of song.tracks) {
      // Every measure's beats add up to (at most) the measure.
      tr.measures.forEach((m, i) => {
        const h = song.headers[i];
        for (const b of m.beats) expect(b.start + b.duration).toBeLessThanOrEqual(h.start + h.length);
      });
      for (const n of tr.measures.flatMap((m) => m.beats.flatMap((b) => b.notes))) {
        expect(n.string).toBeGreaterThanOrEqual(1);
        expect(n.string).toBeLessThanOrEqual(tr.strings.length);
        expect(n.velocity).toBeGreaterThan(0);
      }
    }
  });

  itSample("reads song structure", () => {
    const s = readTg(sample("Cavelot.tg"));
    expect(s.headers).toHaveLength(56);
    expect(s.headers[0]).toMatchObject({ num: 12, den: 8, tempo: 140, length: 12 * 480 });
    expect(s.tracks.map((t) => [t.name, t.channel, t.program])).toEqual([
      ["Gtr", 0, 25],
      ["Keys", 2, 4],
      ["Bass", 4, 33],
      ["Drums", 9, 0],
      ["Track 5", 6, 22],
    ]);
    expect(s.tracks[0].strings).toEqual(STANDARD);
    expect(s.tracks[2].strings).toEqual([43, 38, 33, 28, 23]);
  });

  itSample("reads a 0.9 file (one note per component)", () => {
    const s = readTg(sample("Anthem.tg"));
    expect(s.headers).toHaveLength(3);
    expect(s.headers[0]).toMatchObject({ num: 4, den: 4, tempo: 100 });
    expect(s.tracks.map((t) => [t.channel, t.program])).toEqual([[0, 40], [2, 30]]);
    // Components that share a beat come back as one chord.
    expect(s.tracks[1].measures[0].beats[0]).toMatchObject({ start: 0, duration: 240 });
    expect(s.tracks[1].measures[0].beats[0].notes.map((n) => [n.string, n.value])).toEqual([[4, 8], [5, 8], [6, 6]]);
  });

  itSample("reads a 1.1 file (voices, track-level solo and mute)", () => {
    const s = readTg(sample("New.tg"));
    expect(s.headers).toHaveLength(24);
    expect(s.tracks.map((t) => [t.channel, t.program])).toEqual([[0, 25], [2, 33], [9, 0]]);
    expect(s.tracks[1].strings).toEqual([43, 38, 33, 28, 23]);
    const bass = s.tracks[1].measures[0].beats;
    expect(bass.slice(0, 2).map((b) => [b.start, b.duration, b.notes[0].tied])).toEqual([[0, 1920, false], [1920, 960, true]]);
  });

  it("explains files it can't read", () => {
    expect(() => readTg(new TextEncoder().encode("MThd...."))).toThrow(/isn't a TuxGuitar file/);
    const v12 = "TuxGuitar File Format - 1.2";
    const bytes = new Uint8Array([v12.length, ...[...v12].flatMap((c) => [0, c.charCodeAt(0)])]);
    expect(() => readTg(bytes)).toThrow(/uses “TuxGuitar File Format - 1.2”/);
  });

  itSample("stops at a file that ends early", () => {
    expect(() => readTg(sample("mindfield.tg").slice(0, 120))).toThrow(/ends unexpectedly/);
  });
});

describe("TuxGuitar import", () => {
  itSample("imports a sample song", () => {
    const { project, warnings } = importTuxGuitar(sample("Cavelot.tg"), "Cavelot");
    expect(warnings).toEqual([]);
    expect(project.tracks.map((t) => [t.name, t.isDrum, t.program])).toEqual([
      ["Gtr", false, 25],
      ["Keys", false, 4],
      ["Bass", false, 33],
      ["Drums", true, 0],
      ["Track 5", false, 22],
    ]);
    expect(project.meterMap).toEqual([{ bar: 0, num: 12, den: 8 }]);
    expect(project.tempoMap).toEqual([{ tick: 0, bpm: 140 }]);
    // One clip per track, covering all 56 bars.
    expect(project.clips.every((c) => c.startTick === 0 && c.lengthTicks === 56 * 12 * (PPQ / 2))).toBe(true);
    const m = compileProject(project);
    const guitar = m.tracks[0].notes.map((n) => n.pitch);
    expect(Math.min(...guitar)).toBeGreaterThanOrEqual(40);
    expect(Math.max(...guitar)).toBeLessThanOrEqual(64 + 24);
    const drums = m.tracks[3].notes.map((n) => n.pitch);
    expect(Math.min(...drums)).toBeGreaterThanOrEqual(27);
    expect(Math.max(...drums)).toBeLessThanOrEqual(87);
  });

  itSample("imports every sample", () => {
    for (const f of SAMPLES) {
      const { project } = importTuxGuitar(sample(f), f);
      expect(project.tracks.length).toBeGreaterThan(0);
      expect(project.clips.length).toBe(project.tracks.length);
    }
  });

  it("joins tied notes and applies transposition (not to drums)", () => {
    const track = (channel: number, offset: number): TgTrack => ({
      name: "T",
      channel,
      program: 0,
      volume: 127,
      balance: 64,
      chorus: 0,
      reverb: 64,
      solo: false,
      mute: false,
      strings: STANDARD,
      offset,
      color: [0, 0, 0],
      measures: [
        {
          keySignature: 1,
          beats: [
            { start: 0, duration: 960, notes: [{ value: 3, string: 6, tied: false, velocity: 95 }] },
            { start: 960, duration: 960, notes: [{ value: 3, string: 6, tied: true, velocity: 95 }] },
            { start: 1920, duration: 960, notes: [] },
            { start: 2880, duration: 480, notes: [{ value: 0, string: 1, tied: false, velocity: 60 }] },
          ],
        },
      ],
    });
    const song: TgSong = {
      name: "",
      artist: "",
      album: "",
      author: "",
      headers: [{ start: 0, length: BAR, num: 4, den: 4, tempo: 90, repeatOpen: false, repeatClose: 2, repeatAlternative: 0 }],
      tracks: [track(0, 12), track(9, 12)],
      trailingBytes: 0,
    };
    const { project, warnings } = tgToProject(song, "x");
    const notes = (i: number) => project.patterns[project.clips[i].patternId].notes.map((n) => [n.pitch, n.startTick, n.durationTicks, n.velocity]);
    expect(notes(0)).toEqual([
      [55, 0, 1920, 95], // low G (40 + 3) up an octave, tied over two beats
      [76, 2880, 480, 60],
    ]);
    expect(notes(1).map((n) => n[0])).toEqual([43, 64]);
    expect(project.key).toEqual({ root: 7, scale: "major" });
    expect(warnings[0]).toMatch(/repeat signs/);
  });
});
