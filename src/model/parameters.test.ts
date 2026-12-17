import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { parseDocument, serializeDocument } from "../files/projectFile";
import { singleSongDocument } from "./songs";
import { createDemoProject } from "./demoProject";
import { addMapping, compileParameters, drivenTempo, curveAt, formatTargetLevel, nextParameterName, readMappings, removeMapping, setMappingEnds } from "./parameters";
import type { Parameter } from "./types";

const params: Parameter[] = [
  { id: "p1", name: "Intensity", default: 0.25 },
  { id: "p2", name: "Danger", default: 1 },
];

function song() {
  return produce(createDemoProject(), (d) => {
    addMapping(d, "p2", { kind: "trackVolume", trackId: d.tracks[2].id }, "m1");
    addMapping(d, "p1", { kind: "masterVolume" }, "m2");
    setMappingEnds(d, "m2", 0.5, 1);
  });
}

describe("parameters", () => {
  it("curves interpolate and hold beyond their ends", () => {
    const c = [
      { x: 0.2, y: 0 },
      { x: 0.6, y: 1 },
    ];
    expect(curveAt(c, 0)).toBe(0);
    expect(curveAt(c, 0.4)).toBeCloseTo(0.5);
    expect(curveAt(c, 1)).toBe(1);
  });

  it("map a target once, and can be unmapped", () => {
    const p = song();
    expect(produce(p, (d) => void addMapping(d, "p1", { kind: "masterVolume" })).paramMappings).toHaveLength(2);
    const gone = produce(p, (d) => {
      removeMapping(d, "m1");
      removeMapping(d, "m2");
    });
    expect(gone.paramMappings).toBeUndefined();
  });

  it("compile to indices, with live values over defaults", () => {
    const p = song();
    const out = compileParameters(p, params, { p2: 0.5 });
    expect(out.parameterValues).toEqual([0.25, 0.5]);
    expect(out.mappings).toEqual([
      { parameter: 1, target: { kind: "trackVolume", track: 2 }, curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      { parameter: 0, target: { kind: "masterVolume" }, curve: [{ x: 0, y: 0.5 }, { x: 1, y: 1 }] },
    ]);
    // A removed parameter or track moves nothing.
    const noTrack = produce(p, (d) => void d.tracks.splice(2, 1));
    expect(compileParameters(noTrack, params.slice(0, 1), {}).mappings).toEqual([out.mappings[1]]);
  });

  it("are saved with the project, and checked when read", () => {
    const doc = { ...singleSongDocument(song(), "Song 1"), parameters: params };
    const back = parseDocument(serializeDocument(doc));
    expect(back.parameters).toEqual(params);
    expect(back.songs[0].project.paramMappings).toEqual(doc.songs[0].project.paramMappings);

    const raw = JSON.parse(serializeDocument(doc));
    raw.project.parameters.push({ id: "p1", name: "Twin" }, { id: "p3", name: "  ", default: 7 });
    const m = raw.project.songs[0].paramMappings;
    m.push({ id: "x1", parameterId: "nope", target: { kind: "masterVolume" }, curve: [{ x: 0, y: 1 }] });
    m.push({ id: "x2", parameterId: "p1", target: { kind: "trackVolume", trackId: "gone" }, curve: [{ x: 0, y: 1 }] });
    m.push({ id: "x3", parameterId: "p1", target: { kind: "explode" }, curve: [{ x: 0, y: 1 }] });
    m.push({ id: "x4", parameterId: "p3", target: { kind: "masterVolume" }, curve: [{ x: 2, y: -1 }, { x: 0, y: 0.5 }] });
    const read = parseDocument(JSON.stringify(raw));
    expect(read.parameters!.map((x) => [x.id, x.name, x.default])).toEqual([
      ["p1", "Intensity", 0.25],
      ["p2", "Danger", 1],
      ["p3", "Parameter 3", 1],
    ]);
    expect(read.songs[0].project.paramMappings!.map((x) => x.id)).toEqual(["m1", "m2", "x4"]);
    expect(read.songs[0].project.paramMappings![2].curve).toEqual([{ x: 0, y: 0.5 }, { x: 1, y: 0 }]);
  });

  it("mappings of a removed parameter aren't saved", () => {
    const doc = { ...singleSongDocument(song(), "Song 1"), parameters: params.slice(1) };
    expect(JSON.parse(serializeDocument(doc)).project.songs[0].paramMappings.map((x: { id: string }) => x.id)).toEqual(["m1"]);
    expect(JSON.parse(serializeDocument(singleSongDocument(song(), "Song 1"))).project.songs[0].paramMappings).toBeUndefined();
  });

  it("are named Intensity first, then by number", () => {
    expect(nextParameterName([])).toBe("Intensity");
    expect(nextParameterName(params.slice(0, 1))).toBe("Parameter 2");
  });

  it("move sends and filters too, each starting from a sensible curve", () => {
    const p = produce(createDemoProject(), (d) => {
      addMapping(d, "p1", { kind: "trackReverb", trackId: d.tracks[1].id }, "r");
      addMapping(d, "p1", { kind: "trackChorus", trackId: d.tracks[1].id }, "c");
      addMapping(d, "p1", { kind: "masterLowpass" }, "lp");
      addMapping(d, "p1", { kind: "masterHighpass" }, "hp");
    });
    const curves = Object.fromEntries(p.paramMappings!.map((m) => [m.id, m.curve.map((c) => c.y)]));
    expect(curves).toEqual({ r: [0, 1], c: [0, 1], lp: [1, 0.4], hp: [0, 0.5] });
    expect(compileParameters(p, params, {}).mappings.map((m) => m.target)).toEqual([
      { kind: "trackReverb", track: 1 },
      { kind: "trackChorus", track: 1 },
      { kind: "masterLowpass" },
      { kind: "masterHighpass" },
    ]);
    expect(formatTargetLevel("masterLowpass", 1)).toBe("Off");
    expect(formatTargetLevel("masterLowpass", 0.4)).toBe("317 Hz");
    expect(formatTargetLevel("trackReverb", 0.5)).toBe("50%");
    const read = readMappings(
      [
        { id: "a", parameterId: "p1", target: { kind: "trackChorus", trackId: "t" }, curve: [{ x: 0, y: 1 }] },
        { id: "b", parameterId: "p1", target: { kind: "masterHighpass", trackId: "t" }, curve: [{ x: 0, y: 1 }] },
        { id: "c", parameterId: "p1", target: { kind: "trackChorus" }, curve: [{ x: 0, y: 1 }] },
      ],
      new Set(["t"]),
    );
    expect(read!.map((m) => m.target)).toEqual([{ kind: "trackChorus", trackId: "t" }, { kind: "masterHighpass" }]);
  });

  it("move the tempo, from half to double", () => {
    const p = produce(createDemoProject(), (d) => {
      addMapping(d, "p1", { kind: "tempo" }, "t");
    });
    expect(["0", "0.5", "1"].map((v) => formatTargetLevel("tempo", Number(v)))).toEqual(["0.50×", "1.00×", "2.00×"]);
    const { mappings } = compileParameters(p, params, {});
    expect(mappings[0].target).toEqual({ kind: "tempo" });
    expect(drivenTempo(mappings, [0])).toBe(1);
    expect(drivenTempo(mappings, [1])).toBeCloseTo(1.3, 1);
    const double = { ...mappings[0], curve: [{ x: 0, y: 1 }] };
    expect(drivenTempo([double, double], [0])).toBe(2);
    const read = readMappings([{ id: "a", parameterId: "p1", target: { kind: "tempo" }, curve: [{ x: 0, y: 0.5 }] }], new Set());
    expect(read![0].target).toEqual({ kind: "tempo" });
  });
});
