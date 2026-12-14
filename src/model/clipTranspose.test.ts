import { describe, expect, it } from "vitest";
import { extractLoop, toggleClipsMuted, transposeClips } from "./clips";
import { clipNotes, compileAudition, compileProject } from "./compile";
import { createDemoProject } from "./demoProject";
import { createProjectStore } from "./store";
import { MAX_TRANSPOSE, PPQ, type Project } from "./types";
import { exportModel } from "../files/exportModel";
import { parseProject, serializeProject, FILE_FORMAT } from "../files/projectFile";

const BAR = PPQ * 4;

/** A pitched track and a drum track, each with one clip of a 1-bar loop. */
function project(): Project {
  const p = createDemoProject();
  const pitched = { ...p.tracks.find((t) => !t.isDrum)!, id: "keys" };
  const drums = { ...p.tracks.find((t) => t.isDrum)!, id: "drums" };
  p.tracks = [pitched, drums];
  p.key = null;
  p.keyChanges = [];
  p.patterns = {
    pat: { id: "pat", name: "Loop", lengthTicks: BAR, notes: [{ id: "n", pitch: 60, startTick: 0, durationTicks: PPQ, velocity: 100 }] },
    beat: { id: "beat", name: "Beat", lengthTicks: BAR, notes: [{ id: "k", pitch: 36, startTick: 0, durationTicks: PPQ, velocity: 100 }] },
  };
  p.clips = [
    { id: "a", trackId: "keys", patternId: "pat", startTick: 0, lengthTicks: BAR, offsetTicks: 0 },
    { id: "b", trackId: "keys", patternId: "pat", startTick: BAR, lengthTicks: BAR, offsetTicks: 0 },
    { id: "d", trackId: "drums", patternId: "beat", startTick: 0, lengthTicks: BAR, offsetTicks: 0 },
  ];
  return p;
}

const pitches = (p: Project, track = 0) => compileProject(p).tracks[track].notes.map((n) => n.pitch);

describe("transposing a clip", () => {
  it("moves only that copy's notes; the loop and its other copies stay", () => {
    const p = project();
    transposeClips(p, ["b"], 5);
    expect(pitches(p)).toEqual([60, 65]);
    expect(p.patterns.pat.notes[0].pitch).toBe(60);
  });

  it("steps from where each clip is, within the limit, and resets", () => {
    const p = project();
    transposeClips(p, ["a"], 3);
    transposeClips(p, ["a", "b"], 12);
    expect(p.clips.map((c) => c.transpose)).toEqual([15, 12, undefined]);
    transposeClips(p, ["a"], 40);
    expect(p.clips[0].transpose).toBe(MAX_TRANSPOSE);
    transposeClips(p, ["a", "b"], null);
    expect(p.clips.some((c) => "transpose" in c)).toBe(false);
  });

  it("leaves drum clips alone, even one moved onto a drum track", () => {
    const p = project();
    expect(transposeClips(p, ["d"], 2)).toBe(false);
    p.clips[2].transpose = 7; // as if dragged from a pitched track
    expect(pitches(p, 1)).toEqual([36]);
  });

  it("drops notes pushed out of the MIDI range", () => {
    const p = project();
    p.patterns.pat.notes[0].pitch = 120;
    expect(clipNotes({ ...p.clips[0], transpose: 12 }, p.patterns.pat, p)).toEqual([]);
  });

  it("is heard in an audition and bakes into an extracted loop", () => {
    const p = project();
    transposeClips(p, ["b"], -2);
    expect(compileAudition(p, "b")!.tracks[0].notes[0].pitch).toBe(58);
    const [id] = extractLoop(p, ["b"], BAR, 2 * BAR, () => "Part");
    const c = p.clips.find((x) => x.id === id)!;
    expect(c.transpose).toBeUndefined();
    expect(p.patterns[c.patternId].notes[0].pitch).toBe(58);
  });
});

describe("muting a clip", () => {
  it("leaves it out of playback and export, but not its linked copies or an audition", () => {
    const p = project();
    toggleClipsMuted(p, ["a"]);
    expect(compileProject(p).tracks[0].notes.map((n) => n.tick)).toEqual([BAR]);
    expect(exportModel(p).tracks[0].notes).toHaveLength(1);
    expect(compileAudition(p, "a")!.tracks[0].notes).toHaveLength(1);
  });

  it("mutes all if any plays, else unmutes all, in one undo step", () => {
    const store = createProjectStore(project());
    store.getState().edit("Mute", (d) => toggleClipsMuted(d, ["a"]));
    store.getState().edit("Mute", (d) => toggleClipsMuted(d, ["a", "b"]));
    expect(store.getState().project.clips.slice(0, 2).map((c) => c.muted)).toEqual([true, true]);
    store.getState().edit("Unmute", (d) => toggleClipsMuted(d, ["a", "b"]));
    expect(store.getState().project.clips.some((c) => "muted" in c)).toBe(false);
    store.getState().undo();
    expect(store.getState().project.clips[1].muted).toBe(true);
  });

  it("keeps a muted source muted when extracting", () => {
    const p = project();
    toggleClipsMuted(p, ["a"]);
    const [id] = extractLoop(p, ["a"], 0, BAR, () => "Part");
    expect(p.clips.find((c) => c.id === id)!.muted).toBe(true);
  });
});

describe("the project file with transpose and mute", () => {
  it("saves and loads them back", () => {
    const p = project();
    transposeClips(p, ["b"], -7);
    toggleClipsMuted(p, ["a"]);
    const text = serializeProject(p);
    expect(JSON.parse(text).format).toBe(FILE_FORMAT);
    expect(FILE_FORMAT).toBeGreaterThanOrEqual(2);
    expect(parseProject(text)).toEqual(p);
  });

  it("cleans up bad values and still opens format 1 files", () => {
    const p = project();
    const raw = JSON.parse(serializeProject(p));
    // Format 1 held one song, as the project itself.
    raw.format = 1;
    raw.project = raw.project.songs[0];
    raw.project.clips[0].transpose = 99.6;
    raw.project.clips[1].transpose = "up";
    raw.project.clips[1].muted = "yes";
    const back = parseProject(JSON.stringify(raw));
    expect(back.clips[0].transpose).toBe(MAX_TRANSPOSE);
    expect("transpose" in back.clips[1]).toBe(false);
    expect("muted" in back.clips[1]).toBe(false);
  });
});
