import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { parseProject, serializeProject } from "../files/projectFile";
import { clipNotes, compileProject } from "./compile";
import { createDemoProject } from "./demoProject";
import { adoptLoopKeys, keyFromLoop, moveToKey, notesInKey, patternInKey, rehomePattern, setSongKey } from "./loopKeys";
import { keyAt } from "./keys";
import { PPQ, type Pattern, type Project } from "./types";

const BAR = PPQ * 4;
const C_MAJOR = { root: 0, scale: "major" };
const D_MAJOR = { root: 2, scale: "major" };
const A_MINOR = { root: 9, scale: "minor" };
const C_MINOR = { root: 0, scale: "minor" };
const B_MAJOR = { root: 11, scale: "major" };

const loop = (pitches: number[], key?: Pattern["key"]): Pattern => ({
  id: "pat",
  name: "Loop",
  lengthTicks: BAR,
  notes: pitches.map((pitch, i) => ({ id: `n${i}`, pitch, startTick: i * PPQ, durationTicks: PPQ, velocity: 100 })),
  ...(key ? { key } : {}),
});

const bass = (p: Project) => {
  const t = p.tracks.find((t) => t.name === "Bass")!;
  const clip = p.clips.find((c) => c.trackId === t.id)!;
  return { track: t, clip, pattern: p.patterns[clip.patternId] };
};

describe("moving notes to another key", () => {
  it("keeps each note's scale degree", () => {
    // C E G B in C major → D F♯ A C♯ in D major.
    expect([60, 64, 67, 71].map((p) => moveToKey(p, C_MAJOR, D_MAJOR))).toEqual([62, 66, 69, 73]);
    // The 3rd and 6th of C major become minor ones in C minor.
    expect([60, 64, 69].map((p) => moveToKey(p, C_MAJOR, C_MINOR))).toEqual([60, 63, 68]);
  });

  it("keeps notes off the scale the same distance above the degree below", () => {
    expect(moveToKey(61, C_MAJOR, D_MAJOR)).toBe(63); // C♯ (I + 1) → D♯
    expect(moveToKey(70, C_MAJOR, C_MINOR)).toBe(69); // B♭ (VI + 1) → A
  });

  it("moves by the nearest way round, at most a tritone", () => {
    expect(moveToKey(60, C_MAJOR, B_MAJOR)).toBe(59);
    expect(moveToKey(60, C_MAJOR, { root: 6, scale: "major" })).toBe(54);
    expect(moveToKey(60, C_MAJOR, { root: 5, scale: "major" })).toBe(65);
  });

  it("leaves notes alone with no key on either side, or the same key", () => {
    expect(moveToKey(61, null, D_MAJOR)).toBe(61);
    expect(moveToKey(61, C_MAJOR, null)).toBe(61);
    expect(moveToKey(61, C_MAJOR, { ...C_MAJOR })).toBe(61);
  });

  it("reads pentatonic keys as their seven-note scale", () => {
    expect(moveToKey(64, { root: 0, scale: "majorPentatonic" }, D_MAJOR)).toBe(66);
  });

  it("goes there and back exactly between keys of the same scale", () => {
    for (let p = 40; p < 90; p++) expect(moveToKey(moveToKey(p, C_MAJOR, D_MAJOR), D_MAJOR, C_MAJOR)).toBe(p);
  });
});

describe("a loop's notes", () => {
  it("play in the key at each note, and as written with no loop key", () => {
    const p = loop([60, 64, 67, 72], C_MAJOR);
    const at = (t: number) => (t >= 2 * PPQ ? D_MAJOR : C_MAJOR);
    expect(notesInKey(p, at).map((n) => n.pitch)).toEqual([60, 64, 69, 74]);
    expect(notesInKey(loop([60, 64]), () => D_MAJOR).map((n) => n.pitch)).toEqual([60, 64]);
  });

  it("stay inside MIDI range", () => {
    expect(notesInKey(loop([127], C_MAJOR), () => { return { root: 5, scale: "major" }; })[0].pitch).toBe(127);
  });

  it("can be rewritten in another key without changing how they sound", () => {
    const p: Project = { ...createDemoProject(), patterns: { pat: loop([60, 64, 67], C_MAJOR) } };
    const after = produce(p, (d) => rehomePattern(d, "pat", D_MAJOR));
    expect(after.patterns.pat.key).toEqual(D_MAJOR);
    expect(after.patterns.pat.notes.map((n) => n.pitch)).toEqual([62, 66, 69]);
    // Played back in C major, they're what they were.
    expect(notesInKey(after.patterns.pat, () => C_MAJOR).map((n) => n.pitch)).toEqual([60, 64, 67]);
    // A loop with no key just takes it.
    const fresh = produce({ ...p, patterns: { pat: loop([61]) } }, (d) => rehomePattern(d, "pat", D_MAJOR));
    expect(fresh.patterns.pat).toMatchObject({ key: D_MAJOR, notes: [{ pitch: 61 }] });
  });

  it("are shown in a key as a copy, leaving the stored loop alone", () => {
    const p = loop([60], C_MAJOR);
    const shown = patternInKey(p, D_MAJOR);
    expect(shown.notes[0].pitch).toBe(62);
    expect(p.notes[0].pitch).toBe(60);
    expect(patternInKey(p, C_MAJOR)).toBe(p);
  });
});

describe("loops in a song", () => {
  it("take the key where they first play, but not on drum tracks", () => {
    const p = createDemoProject();
    const drumClip = p.clips.find((c) => p.tracks.find((t) => t.id === c.trackId)!.isDrum)!;
    expect(bass(p).pattern.key).toEqual(A_MINOR);
    expect(p.patterns[drumClip.patternId].key).toBeUndefined();
  });

  it("follow a key change", () => {
    const p = createDemoProject();
    const { clip, pattern } = bass(p);
    const before = clipNotes(clip, pattern, p).map((n) => n.pitch);
    // A minor → B minor from the start: every note up a tone, in degrees.
    const moved = produce(p, (d) => setSongKey(d, 0, { root: 11, scale: "minor" }));
    const after = clipNotes(clip, moved.patterns[clip.patternId], moved).map((n) => n.pitch);
    expect(after).toEqual(before.map((pitch) => moveToKey(pitch, A_MINOR, { root: 11, scale: "minor" })));
    expect(after).not.toEqual(before);
  });

  it("pick up a key set later, then follow its changes", () => {
    const base = createDemoProject();
    const p = produce(base, (d) => {
      d.key = null;
      for (const pat of Object.values(d.patterns)) delete pat.key;
    });
    const withKey = produce(p, (d) => setSongKey(d, 0, C_MAJOR));
    const { clip } = bass(withKey);
    const asWritten = clipNotes(clip, withKey.patterns[clip.patternId], withKey).map((n) => n.pitch);
    expect(asWritten).toEqual(clipNotes(clip, p.patterns[clip.patternId], p).map((n) => n.pitch));
    const changed = produce(withKey, (d) => setSongKey(d, 0, D_MAJOR));
    expect(clipNotes(clip, changed.patterns[clip.patternId], changed).map((n) => n.pitch)).toEqual(asWritten.map((x) => moveToKey(x, C_MAJOR, D_MAJOR)));
  });

  it("don't move drum notes, even with a loop key", () => {
    const p = produce(createDemoProject(), (d) => {
      const drum = d.tracks.find((t) => t.isDrum)!;
      const clip = d.clips.find((c) => c.trackId === drum.id)!;
      d.patterns[clip.patternId].key = C_MAJOR;
    });
    const drum = p.tracks.findIndex((t) => t.isDrum);
    const before = compileProject(p).tracks[drum].notes;
    const after = compileProject(produce(p, (d) => setSongKey(d, 0, D_MAJOR))).tracks[drum].notes;
    expect(after).toEqual(before);
  });

  it("adopting twice changes nothing", () => {
    const p = createDemoProject();
    expect(produce(p, (d) => adoptLoopKeys(d))).toBe(p);
  });
});

describe("the project file", () => {
  it("saves a loop's key and loads it back", () => {
    const p = createDemoProject();
    const back = parseProject(serializeProject(p));
    expect(bass(back).pattern.key).toEqual(A_MINOR);
  });

  it("ignores a loop key it can't trust", () => {
    const p = createDemoProject();
    const id = bass(p).pattern.id;
    for (const key of [{ root: 2.5, scale: "major" }, { root: 3, scale: "__proto__" }, { root: 3, scale: "nope" }, "C", null]) {
      const data = JSON.parse(serializeProject(p));
      data.project.songs[0].patterns[id].key = key;
      expect(parseProject(JSON.stringify(data)).patterns[id].key).toBeUndefined();
    }
  });
});

describe("using a found key", () => {
  it("makes it the song's key where the loop plays, and the loop sounds the same", () => {
    const p = createDemoProject();
    const { clip, pattern } = bass(p);
    const before = clipNotes(clip, pattern, p).map((n) => n.pitch);
    const done = produce(p, (d) => keyFromLoop(d, pattern.id, clip.startTick, D_MAJOR));
    expect(keyAt(done, clip.startTick)).toEqual(D_MAJOR);
    expect(done.patterns[pattern.id].key).toEqual(D_MAJOR);
    expect(clipNotes(clip, done.patterns[pattern.id], done).map((n) => n.pitch)).toEqual(before);
  });

  it("labels a loop with no key, and gives a song with no key one", () => {
    const p = produce(createDemoProject(), (d) => {
      d.key = null;
      d.keyChanges = [];
      for (const pat of Object.values(d.patterns)) delete pat.key;
    });
    const { clip, pattern } = bass(p);
    const before = clipNotes(clip, pattern, p).map((n) => n.pitch);
    const done = produce(p, (d) => keyFromLoop(d, pattern.id, clip.startTick, C_MINOR));
    expect(keyAt(done, clip.startTick)).toEqual(C_MINOR);
    expect(clipNotes(clip, done.patterns[pattern.id], done).map((n) => n.pitch)).toEqual(before);
  });
});

