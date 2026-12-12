import { describe, expect, it } from "vitest";
import { valueAt } from "../model/automation";
import { createDemoProject } from "../model/demoProject";
import { PPQ, type AutoParam, type AutoPoint, type Project } from "../model/types";
import { mixFromControls, series, stepsToPoints, type ControlEvent } from "./importAutomation";
import { exportMidi } from "./midiExport";
import { importMidi } from "./midiImport";
import { writeMidi, type MidiEvent } from "./smf";

const BAR = PPQ * 4;
const cc = (tick: number, controller: number, value: number): ControlEvent => ({ tick, controller, value });

function project(): Project {
  const p = createDemoProject();
  p.tracks = [{ ...p.tracks.find((t) => !t.isDrum)!, id: "keys", name: "Keys", volume: 0.8 }];
  p.patterns = {
    pat: { id: "pat", name: "Loop", lengthTicks: BAR, notes: [0, 1, 2, 3].map((b) => ({ id: `n${b}`, pitch: 60, startTick: b * PPQ, durationTicks: PPQ / 2, velocity: 100 })) },
  };
  p.clips = [{ id: "a", trackId: "keys", patternId: "pat", startTick: 0, lengthTicks: 4 * BAR, offsetTicks: 0 }];
  p.loopRegion = null;
  p.sections = [];
  return p;
}

/** A one-channel MIDI file: a note per beat for 4 bars on `noteTrack`, controllers on `ccTrack`. */
function midiWith(controls: ControlEvent[], { channel = 0, separate = false } = {}): Uint8Array {
  const notes: MidiEvent[] = [{ tick: 0, type: "trackName", text: "Synth" }];
  for (let b = 0; b < 16; b++) {
    notes.push({ tick: b * 480, type: "noteOn", channel, pitch: 60, velocity: 100 });
    notes.push({ tick: b * 480 + 240, type: "noteOff", channel, pitch: 60, velocity: 0 });
  }
  // The file is at 480 PPQ; the controls are given at 960.
  const ccs: MidiEvent[] = controls.map((c) => ({ tick: c.tick / 2, type: "controller", channel, controller: c.controller, value: c.value }));
  const tracks = separate ? [notes, ccs] : [[...notes, ...ccs]];
  return writeMidi({ format: 1, ppq: 480, tracks: tracks.map((t) => [...t.sort((a, b) => a.tick - b.tick), { tick: 8000, type: "endOfTrack" as const }]) });
}

describe("controller changes", () => {
  it("keep the last value at a tick and drop repeats", () => {
    expect(series([cc(0, 10, 64), cc(0, 10, 20), cc(50, 10, 20), cc(90, 10, 80), cc(90, 10, 20)], 10)).toEqual([{ tick: 0, value: 20 }]);
  });
  it("turn a held value and a jump into a held point", () => {
    const pts = stepsToPoints([
      { tick: 0, value: 0.5 },
      { tick: 2 * BAR, value: 0.9 },
    ]);
    expect(pts).toEqual([{ tick: 0, value: 0.5, step: true }, { tick: 2 * BAR, value: 0.9 }]);
  });
  it("thin a dense ramp to its ends", () => {
    const ramp = Array.from({ length: 128 }, (_, i) => ({ tick: i * 15, value: i / 127 }));
    expect(stepsToPoints(ramp).map((p) => p.tick)).toEqual([0, 127 * 15]);
  });
  it("keep a slow one-step-at-a-time ramp a ramp", () => {
    const slow = Array.from({ length: 14 }, (_, i) => ({ tick: i * PPQ * 2, value: i / 127 }));
    const pts = stepsToPoints(slow);
    expect(pts.every((p) => !p.step)).toBe(true);
    expect(pts).toHaveLength(2);
  });
});

describe("the mix a channel's controllers make", () => {
  it("leaves constant controllers as track settings, as before", () => {
    const mix = mixFromControls([cc(0, 7, 100), cc(0, 10, 0), cc(0, 91, 20), cc(0, 93, 10), cc(0, 11, 127)], false);
    expect(mix.automation).toBeUndefined();
    expect(mix.volume).toBeCloseTo(100 / 127);
    expect(mix.pan).toBe(-1);
    expect(mix.reverb).toBeCloseTo(20 / 127);
    expect(mixFromControls([], false)).toMatchObject({ volume: 0.8, pan: 0, reverb: undefined, automation: undefined });
  });
  it("folds a constant expression into the volume", () => {
    const mix = mixFromControls([cc(0, 7, 127), cc(0, 11, 64)], false);
    expect(mix.volume).toBeCloseTo(64 / 127);
    expect(mix.automation).toBeUndefined();
  });
  it("sets the volume from the loudest CC7 and the lane from CC7 times CC11", () => {
    const mix = mixFromControls([cc(0, 7, 100), cc(BAR, 7, 50), cc(2 * BAR, 11, 0)], false);
    expect(mix.volume).toBeCloseTo(100 / 127);
    const lane = mix.automation!.volume!;
    expect(valueAt(lane, 0)).toBe(1);
    expect(valueAt(lane, BAR)).toBeCloseTo(0.5);
    expect(valueAt(lane, 2 * BAR)).toBe(0);
  });
  it("starts a lane at the controller's default when it first changes later", () => {
    const lane = mixFromControls([cc(BAR, 10, 0), cc(2 * BAR, 10, 127)], false).automation!.pan!;
    expect(lane[0]).toEqual({ tick: 0, value: 64 / 127, step: true });
  });
  it("gives drums the volume lane only, and says what it lost", () => {
    const mix = mixFromControls([cc(0, 10, 0), cc(BAR, 10, 127), cc(0, 1, 50), cc(0, 7, 100), cc(BAR, 7, 50)], true);
    expect(Object.keys(mix.automation!)).toEqual(["volume"]);
    expect(mix.drumLosses).toEqual(["pan"]);
    expect(mix.pan).toBe(-1);
  });
});

describe("importing a MIDI file", () => {
  it("brings back the automation Loops exported", () => {
    const p = project();
    const lanes: Partial<Record<AutoParam, AutoPoint[]>> = {
      volume: [{ tick: 0, value: 1 }, { tick: 2 * BAR, value: 0.2, step: true }, { tick: 3 * BAR, value: 0.7 }],
      pan: [{ tick: 0, value: 0 }, { tick: 4 * BAR, value: 1 }],
      reverb: [{ tick: BAR, value: 0.1, step: true }, { tick: 2 * BAR, value: 0.9 }],
      vibrato: [{ tick: 0, value: 0 }, { tick: BAR / 2, value: 0.6 }, { tick: BAR, value: 0 }],
    };
    p.tracks[0].automation = lanes;
    const { project: back, warnings } = importMidi(exportMidi(p), "x");
    expect(warnings).toEqual([]);
    const t = back.tracks[0];
    expect(t.volume).toBeCloseTo(0.8, 2);
    for (const [param, original] of Object.entries(lanes) as [AutoParam, AutoPoint[]][]) {
      const got = t.automation![param]!;
      expect(got.length, param).toBeLessThan(10);
      for (let tick = 0; tick < 4 * BAR; tick += PPQ / 16) expect(Math.abs(valueAt(got, tick) - valueAt(original, tick)), `${param} at ${tick}`).toBeLessThanOrEqual(1.5 / 127);
    }
  });
  it("hands controllers on a track of their own to the channel's notes", () => {
    const { project: back } = importMidi(midiWith([cc(0, 10, 0), cc(BAR, 10, 127), cc(0, 7, 90)], { separate: true }), "x");
    expect(back.tracks).toHaveLength(1);
    expect(back.tracks[0].automation?.pan).toBeDefined();
    expect(back.tracks[0].volume).toBeCloseTo(90 / 127);
  });
  it("warns when a drum track's pan changes", () => {
    const { project: back, warnings } = importMidi(midiWith([cc(0, 10, 0), cc(BAR, 10, 127)], { channel: 9 }), "x");
    expect(back.tracks[0].isDrum).toBe(true);
    expect(back.tracks[0].automation).toBeUndefined();
    expect(warnings.join(" ")).toMatch(/changing pan can't be followed/);
  });
});
