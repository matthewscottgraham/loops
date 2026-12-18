// Buses: adding and removing them, putting tracks on them, what the engine
// is sent, and the project file.

import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { addPoint } from "./automation";
import { addBus, removeBus, renameBus, setBusVolume, setTrackBus } from "./buses";
import { compileMixer, compileProject, isMixerOnlyChange } from "./compile";
import { createDemoProject } from "./demoProject";
import { addMapping, compileParameters, readMappings } from "./parameters";
import { addTrack } from "./actions";
import { MAX_BUSES, type Project } from "./types";
import { parseProject, serializeProject } from "../files/projectFile";

function project(): Project {
  const p = createDemoProject();
  p.loopRegion = null;
  p.sections = [];
  return p;
}

const melodic = (p: Project) => p.tracks.find((t) => !t.isDrum)!;
const drums = (p: Project) => p.tracks.find((t) => t.isDrum)!;

describe("buses", () => {
  it("are added up to the limit, named in turn, and renamed and turned down", () => {
    const p = project();
    const ids = Array.from({ length: MAX_BUSES + 1 }, () => addBus(p));
    expect(ids.filter(Boolean)).toHaveLength(MAX_BUSES);
    expect(ids[MAX_BUSES]).toBeNull();
    expect(p.buses!.map((b) => b.name)).toEqual(["Bus 1", "Bus 2", "Bus 3"]);
    renameBus(p, ids[0]!, "  Strings  ");
    renameBus(p, ids[1]!, "   ");
    setBusVolume(p, ids[0]!, 7);
    expect(p.buses![0]).toMatchObject({ name: "Strings", volume: 1 });
    expect(p.buses![1].name).toBe("Bus 2");
  });

  it("take tracks, drums all together", () => {
    const p = project();
    addTrack(p, { isDrum: true });
    const id = addBus(p)!;
    setTrackBus(p, drums(p).id, id);
    expect(p.tracks.filter((t) => t.isDrum).every((t) => t.busId === id)).toBe(true);
    setTrackBus(p, melodic(p).id, "nope");
    expect(melodic(p).busId).toBeUndefined();
    setTrackBus(p, melodic(p).id, id);
    setTrackBus(p, melodic(p).id, null);
    expect(melodic(p).busId).toBeUndefined();
  });

  it("are sent to the engine by number, with their lanes, echo, volume and parameters", () => {
    const p = project();
    const a = addBus(p)!;
    const b = addBus(p)!;
    setTrackBus(p, melodic(p).id, b);
    setBusVolume(p, b, 0.5);
    addPoint(p.buses![1], "lowpass", { tick: 0, value: 0.4 });
    p.buses![1].echo = { quarters: 1, feedback: 0.3 };
    const model = compileProject(p);
    expect(model.tracks[p.tracks.indexOf(melodic(p))].bus).toBe(2);
    expect(model.tracks[p.tracks.indexOf(drums(p))].bus).toBeUndefined();
    expect(model.buses).toHaveLength(2);
    expect(model.buses![0]).toEqual({ volume: 1 });
    expect(model.buses![1]).toMatchObject({ volume: 0.5, echo: { quarters: 1, feedback: 0.3 } });
    expect(model.buses![1].controls?.every((c) => c.param === "lowpass")).toBe(true);
    expect(compileMixer(p).buses).toEqual([1, 0.5]);

    const parameters = [{ id: "danger", name: "Danger", default: 0 }];
    p.paramMappings = [];
    addMapping(p, "danger", { kind: "busVolume", busId: a });
    expect(compileParameters(p, parameters, {}).mappings[0].target).toEqual({ kind: "busVolume", bus: 1 });
  });

  it("change only the mix when just a bus's volume moves", () => {
    const before = produce(project(), (d) => void addBus(d));
    const id = before.buses![0].id;
    expect(isMixerOnlyChange(before, produce(before, (d) => setBusVolume(d, id, 0.2)))).toBe(true);
    expect(isMixerOnlyChange(before, produce(before, (d) => void addPoint(d.buses![0], "echo", { tick: 0, value: 1 })))).toBe(false);
    expect(isMixerOnlyChange(before, produce(before, (d) => setTrackBus(d, melodic(d).id, id)))).toBe(false);
    expect(isMixerOnlyChange(before, produce(before, (d) => void addBus(d)))).toBe(false);
  });

  it("take their tracks, mappings and lanes with them when removed", () => {
    const p = project();
    const id = addBus(p)!;
    setTrackBus(p, melodic(p).id, id);
    addMapping(p, "x", { kind: "busEcho", busId: id });
    p.view = { lanes: { [id]: ["echo"] } };
    removeBus(p, id);
    expect(p.buses).toBeUndefined();
    expect(melodic(p).busId).toBeUndefined();
    expect(p.paramMappings ?? []).toHaveLength(0);
    expect(p.view.lanes?.[id]).toBeUndefined();
  });

  it("are saved, and checked when read", () => {
    const p = project();
    addTrack(p, { isDrum: true });
    const id = addBus(p)!;
    setTrackBus(p, melodic(p).id, id);
    setTrackBus(p, drums(p).id, id);
    addPoint(p.buses![0], "highpass", { tick: 0, value: 0.2 });
    p.buses![0].echo = { quarters: 0.5, feedback: 0.6 };
    const text = serializeProject(p);
    const back = parseProject(text);
    expect(back.buses).toEqual(p.buses);
    expect(back.tracks.map((t) => t.busId)).toEqual(p.tracks.map((t) => t.busId));
    const mapping = (busId: string) => [{ id: "m", parameterId: "x", target: { kind: "busLowpass", busId }, curve: [{ x: 0, y: 1 }] }];
    expect(readMappings(mapping(id), new Set(), new Set([id]))?.[0].target).toEqual({ kind: "busLowpass", busId: id });
    expect(readMappings(mapping("gone"), new Set(), new Set([id]))).toBeUndefined();

    const junk = JSON.parse(text);
    const song = junk.project.songs[0];
    song.buses.push({ id, name: "dupe", volume: 0.5 }, { id: "master", volume: 1 }, { id: "b2", volume: "x" }, { id: "b3" }, { id: "b4" });
    // The second drum track names another bus: drums share the first one's.
    const drumTracks = song.tracks.filter((t: { isDrum: boolean }) => t.isDrum);
    drumTracks[1].busId = "b2";
    song.tracks.find((t: { isDrum: boolean }) => !t.isDrum).busId = "gone";
    const cleaned = parseProject(JSON.stringify(junk));
    expect(cleaned.buses!.map((b) => b.id)).toEqual([id, "b2", "b3"]);
    expect(cleaned.buses![1].volume).toBe(1);
    expect(cleaned.tracks.filter((t) => t.isDrum).every((t) => t.busId === id)).toBe(true);
    expect(cleaned.tracks.find((t) => !t.isDrum)!.busId).toBeUndefined();
  });

  it("aren't in files without them", () => {
    const back = parseProject(serializeProject(project()));
    expect(back.buses).toBeUndefined();
    expect(back.tracks.some((t) => "busId" in t)).toBe(false);
  });
});
