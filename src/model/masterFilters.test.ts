// The master's low-pass, high-pass and echo lanes: what the engine is sent,
// the readout, how sections and exports treat them, and the project file.

import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { AUTO_PARAMS, addPoint, cutoffHz, masterControls, paramsFor } from "./automation";
import { addSection, deleteSection, duplicateSection } from "./arrange";
import { compileProject, isMixerOnlyChange } from "./compile";
import { createDemoProject } from "./demoProject";
import { setEcho } from "./actions";
import { ECHO_DEFAULT, MASTER_ID, PPQ, type Project } from "./types";
import { exportModel, sliceMasterControls } from "../files/exportModel";
import { FILE_FORMAT, parseProject, serializeProject } from "../files/projectFile";

const BAR = PPQ * 4;

function project(): Project {
  const p = createDemoProject();
  p.loopRegion = null;
  p.sections = [];
  return p;
}

describe("master filter lanes", () => {
  it("are the master's own lanes, with cutoff readouts", () => {
    const p = project();
    expect(paramsFor(p.master)).toEqual(["lowpass", "highpass", "echo"]);
    expect(paramsFor(p.tracks[0])).not.toContain("lowpass");
    expect(cutoffHz(0)).toBeCloseTo(20);
    expect(cutoffHz(1)).toBeCloseTo(20_000);
    expect(AUTO_PARAMS.lowpass.format(1)).toBe("Off");
    expect(AUTO_PARAMS.highpass.format(0)).toBe("Off");
    expect(AUTO_PARAMS.lowpass.format(0.5)).toBe("632 Hz");
    expect(AUTO_PARAMS.highpass.format(0.8)).toBe("5.0 kHz");
    expect(AUTO_PARAMS.lowpass.rest(p.master)).toBe(1);
    expect(AUTO_PARAMS.highpass.rest(p.master)).toBe(0);
  });

  it("compile to master controls: each point, and along ramps every 64th note", () => {
    const p = project();
    addPoint(p.master, "lowpass", { tick: BAR, value: 1 });
    addPoint(p.master, "lowpass", { tick: 2 * BAR, value: 0.2 });
    addPoint(p.master, "highpass", { tick: 0, value: 0.3, step: true });
    addPoint(p.master, "highpass", { tick: BAR, value: 0.5 });
    const out = masterControls(p.master, 4 * BAR, PPQ);
    const low = out.filter((c) => c.param === "lowpass");
    const high = out.filter((c) => c.param === "highpass");
    expect(low[0]).toEqual({ tick: 0, param: "lowpass", value: 1 });
    expect(low.at(-1)).toEqual({ tick: 2 * BAR, param: "lowpass", value: 0.2 });
    // A 4/4 bar's ramp at a 64th note a step: 63 values between its points, falling.
    const ramp = low.filter((c) => c.tick > BAR && c.tick < 2 * BAR);
    expect(ramp).toHaveLength(63);
    expect(ramp.every((c, i) => i === 0 || c.value < ramp[i - 1].value)).toBe(true);
    // A held value jumps at the next point: nothing in between.
    expect(high.map((c) => c.tick)).toEqual([0, 0, BAR]);
    expect(out.every((c, i) => i === 0 || c.tick >= out[i - 1].tick)).toBe(true);
    expect(compileProject(p).masterControls?.[0]).toEqual({ tick: 0, param: "lowpass", value: 1 });
  });

  it("send nothing when the master has no lanes", () => {
    expect(compileProject(project()).masterControls).toBeUndefined();
  });

  it("make a master lane edit recompile the song, not just remix it", () => {
    const before = project();
    const after = produce(before, (d) => void addPoint(d.master, "lowpass", { tick: 0, value: 0.5 }));
    expect(isMixerOnlyChange(before, after)).toBe(false);
    const louder = produce(before, (d) => void (d.master.volume = 0.3));
    expect(isMixerOnlyChange(before, louder)).toBe(true);
  });

  it("move with the music when sections are duplicated or deleted", () => {
    const base = produce(project(), (d) => {
      addSection(d, 0, "intro");
      addSection(d, BAR, "verse");
      addSection(d, 2 * BAR, "outro");
      addPoint(d.master, "lowpass", { tick: BAR, value: 0.2 });
      addPoint(d.master, "lowpass", { tick: 2 * BAR, value: 0.8 });
    });
    const dup = produce(base, (d) => void duplicateSection(d, base.sections[1].id, "verse2"));
    const after = dup.master.automation!.lowpass!;
    expect(after.at(-1)).toEqual({ tick: 3 * BAR, value: 0.8 });
    expect(after.some((p) => p.tick === 2 * BAR && Math.abs(p.value - 0.2) < 1e-9)).toBe(true);
    const cut = produce(base, (d) => deleteSection(d, base.sections[1].id));
    expect(cut.master.automation!.lowpass!.at(-1)).toEqual({ tick: BAR, value: 0.8 });
  });

  it("export from where a region starts", () => {
    const p = project();
    addPoint(p.master, "highpass", { tick: 0, value: 0 });
    addPoint(p.master, "highpass", { tick: 4 * BAR, value: 1 });
    const region = exportModel(p, { startTick: 2 * BAR, endTick: 3 * BAR });
    const first = region.masterControls![0];
    expect(first.tick).toBe(0);
    expect(first.value).toBeGreaterThan(0.45);
    expect(region.masterControls!.every((c) => c.tick < BAR)).toBe(true);
    expect(sliceMasterControls([{ tick: 10, param: "lowpass", value: 0.5 }], 0, 5)).toEqual([]);
  });

  it("are saved, and checked when read", () => {
    const p = project();
    addPoint(p.master, "lowpass", { tick: BAR, value: 0.25, curve: 0.5 });
    p.view = { lanes: { [MASTER_ID]: ["lowpass", "highpass"] } };
    const text = serializeProject(p);
    expect(JSON.parse(text).format).toBe(FILE_FORMAT);
    expect(FILE_FORMAT).toBeGreaterThanOrEqual(6);
    const back = parseProject(text);
    expect(back.master).toEqual(p.master);
    expect(back.view?.lanes?.[MASTER_ID]).toEqual(["lowpass", "highpass"]);

    const junk = JSON.parse(text);
    junk.project.songs[0].master.automation = { lowpass: [{ tick: -5, value: 9 }, { tick: "x", value: 0.1 }], volume: [{ tick: 0, value: 0.5 }], __proto__: [] };
    junk.project.songs[0].view.lanes[MASTER_ID] = ["lowpass", "volume", "lowpass", 3];
    const cleaned = parseProject(JSON.stringify(junk));
    expect(cleaned.master.automation).toEqual({ lowpass: [{ tick: 0, value: 1 }] });
    expect(cleaned.view?.lanes?.[MASTER_ID]).toEqual(["lowpass"]);
  });

  it("aren't read from files without them", () => {
    const p = project();
    const back = parseProject(serializeProject(p));
    expect(back.master).toEqual({ volume: p.master.volume });
  });
});

describe("the master echo", () => {
  it("is a master lane, sent to the engine with the master controls", () => {
    const p = project();
    expect(AUTO_PARAMS.echo.format(0.25)).toBe("25%");
    addPoint(p.master, "echo", { tick: 0, value: 0.5 });
    const sent = compileProject(p).masterControls ?? [];
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((c) => c.param === "echo" && c.value === 0.5)).toBe(true);
  });

  it("sends its timing only once it's been set, clamped", () => {
    const p = project();
    expect(compileProject(p).echo).toBeUndefined();
    setEcho(p.master, { quarters: 1.5 });
    expect(compileProject(p).echo).toEqual({ quarters: 1.5, feedback: ECHO_DEFAULT.feedback });
    setEcho(p.master, { quarters: 99, feedback: -1 });
    expect(p.master.echo).toEqual({ quarters: 4, feedback: 0 });
    setEcho(p.master, { quarters: NaN, feedback: 5 });
    expect(p.master.echo).toEqual({ quarters: 4, feedback: 0.9 });
  });

  it("makes a timing change recompile the song, not just remix it", () => {
    const before = project();
    const after = produce(before, (d) => void setEcho(d.master, { quarters: 1 }));
    expect(isMixerOnlyChange(before, after)).toBe(false);
  });

  it("is saved, and checked when read", () => {
    const p = project();
    setEcho(p.master, { quarters: 0.5, feedback: 0.6 });
    addPoint(p.master, "echo", { tick: BAR, value: 0.3 });
    const text = serializeProject(p);
    expect(parseProject(text).master).toEqual(p.master);
    const junk = JSON.parse(text);
    junk.project.songs[0].master.echo = { quarters: "x", feedback: 7 };
    expect(parseProject(JSON.stringify(junk)).master.echo).toEqual({ quarters: ECHO_DEFAULT.quarters, feedback: 0.9 });
  });
});
