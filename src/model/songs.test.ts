import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { createDemoProject } from "./demoProject";
import { describeSource, importFromProject } from "./importProject";
import { dropDeadSources, loopHash, nextSongName, singleSongDocument, sourceChanged, sourceOf, uniqueSongName, updateFromSource } from "./songs";
import { PPQ, type LoopsDocument, type Project } from "./types";
import { emptyProject, parseDocument, parseProject, serializeDocument, serializeProject } from "../files/projectFile";

const loopNamed = (p: Project, name: string) => Object.values(p.patterns).find((x) => x.name === name)!;

/** Song A (the demo) and song B with Melody imported from A. */
function linkedPair(): LoopsDocument {
  const a = createDemoProject();
  const melody = loopNamed(a, "Melody");
  const b = produce(emptyProject("B"), (d) => {
    importFromProject(d, a, { tracks: [], withClips: true, loops: [melody.id], target: null, at: 0, linkSongId: "song-a" });
  });
  return { songs: [{ id: "song-a", name: "A", project: a }, { id: "song-b", name: "B", project: b }], activeSongId: "song-b" };
}

describe("songs in a project file", () => {
  it("saves every song and the one being edited, and reads them back", () => {
    const doc = linkedPair();
    const back = parseDocument(serializeDocument(doc), "File");
    expect(back.activeSongId).toBe("song-b");
    expect(back.songs.map((s) => [s.id, s.name])).toEqual([["song-a", "A"], ["song-b", "B"]]);
    // A song's project carries the song's name.
    expect(back.songs[0].project).toEqual({ ...doc.songs[0].project, name: "A" });
    expect(back.songs[1].project).toEqual(doc.songs[1].project);
    // parseProject gives the song the file was left on.
    expect(parseProject(serializeDocument(doc))).toEqual(doc.songs[1].project);
  });

  it("opens a file from before songs as one song", () => {
    const p = createDemoProject();
    const old = JSON.parse(serializeProject(p));
    old.format = 6;
    old.project = old.project.songs[0];
    const back = parseDocument(JSON.stringify(old), "Demo");
    expect(back.songs).toHaveLength(1);
    expect(back.songs[0].name).toBe("Demo");
    expect(back.songs[0].project).toEqual(p);
  });

  it("checks songs: unique ids, names, a valid active song, at least one song", () => {
    const raw = JSON.parse(serializeDocument(linkedPair()));
    raw.project.songs[1].id = "song-a";
    raw.project.songs[1].name = "   ";
    raw.project.activeSong = "nope";
    raw.project.songs.push("junk", 7);
    const back = parseDocument(JSON.stringify(raw));
    expect(back.songs).toHaveLength(2);
    expect(back.songs[1].id).not.toBe("song-a");
    expect(back.songs[1].name).toBe("Song 2");
    expect(back.activeSongId).toBe("song-a");
    raw.project.songs = [];
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(/no songs/);
  });

  it("drops links to songs that aren't there, and junk links", () => {
    const doc = linkedPair();
    const raw = JSON.parse(serializeDocument(doc));
    const copyId = Object.keys(doc.songs[1].project.patterns)[0];
    raw.project.songs.splice(0, 1);
    expect(parseDocument(JSON.stringify(raw)).songs[0].project.patterns[copyId].source).toBeUndefined();
    const junk = JSON.parse(serializeDocument(doc));
    junk.project.songs[1].patterns[copyId].source = { songId: "song-a", patternId: 5, hash: "x" };
    expect(parseDocument(JSON.stringify(junk)).songs[1].project.patterns[copyId].source).toBeUndefined();
    expect(dropDeadSources({ ...doc, songs: [doc.songs[1]] }).songs[0].project.patterns[copyId].source).toBeUndefined();
  });

  it("names new songs without clashing", () => {
    expect(uniqueSongName([{ name: "Song" }, { name: "Song 2" }], "Song")).toBe("Song 3");
    expect(uniqueSongName([], "Verse")).toBe("Verse");
    expect(singleSongDocument(emptyProject("X")).songs[0].name).toBe("X");
  });
});

describe("loops imported from another song", () => {
  it("link back to their source when imported from a song of the project, not from a file", () => {
    const doc = linkedPair();
    const copy = Object.values(doc.songs[1].project.patterns)[0];
    const melody = loopNamed(doc.songs[0].project, "Melody");
    expect(copy.source).toEqual({ songId: "song-a", patternId: melody.id, hash: loopHash(melody, PPQ) });
    expect(sourceOf(doc.songs, copy)?.pattern).toBe(melody);
    const fromFile = produce(emptyProject(), (d) => void importFromProject(d, doc.songs[1].project, { tracks: [], withClips: true, loops: [copy.id], target: null, at: 0 }));
    expect(Object.values(fromFile.patterns)[0].source).toBeUndefined();
  });

  it("fingerprint what plays, not ids, names or resolution", () => {
    const p = loopNamed(createDemoProject(), "Melody");
    const renamed = { ...p, name: "Other", id: "x", notes: [...p.notes].reverse().map((n) => ({ ...n, id: n.id + "y" })) };
    expect(loopHash(renamed, PPQ)).toBe(loopHash(p, PPQ));
    const half = { ...p, lengthTicks: p.lengthTicks / 2, notes: p.notes.map((n) => ({ ...n, startTick: n.startTick / 2, durationTicks: n.durationTicks / 2 })) };
    expect(loopHash(half, PPQ / 2)).toBe(loopHash(p, PPQ));
    const moved = { ...p, notes: p.notes.map((n, i) => (i === 0 ? { ...n, pitch: n.pitch + 1 } : n)) };
    expect(loopHash(moved, PPQ)).not.toBe(loopHash(p, PPQ));
  });

  it("notice when the source changes, and update to it in place", () => {
    const doc = linkedPair();
    const [a, b] = doc.songs;
    const copyId = Object.keys(b.project.patterns)[0];
    expect(sourceChanged(doc.songs, b.project.patterns[copyId])).toBe(false);
    // Editing the copy doesn't count; editing the source does.
    const editedCopy = produce(b.project, (d) => void d.patterns[copyId].notes.pop());
    expect(sourceChanged([a, { ...b, project: editedCopy }], editedCopy.patterns[copyId])).toBe(false);
    const melodyId = loopNamed(a.project, "Melody").id;
    const editedA = produce(a.project, (d) => {
      d.patterns[melodyId].notes[0].pitch += 2;
      d.patterns[melodyId].lengthTicks *= 2;
    });
    const songs = [{ ...a, project: editedA }, { ...b, project: editedCopy }];
    expect(sourceChanged(songs, editedCopy.patterns[copyId])).toBe(true);

    const updated = produce(editedCopy, (d) => void updateFromSource(d, copyId, songs));
    const copy = updated.patterns[copyId];
    expect(copy.lengthTicks).toBe(editedA.patterns[melodyId].lengthTicks);
    expect(copy.notes.map((n) => [n.pitch, n.startTick])).toEqual(editedA.patterns[melodyId].notes.map((n) => [n.pitch, n.startTick]));
    expect(copy.name).toBe(b.project.patterns[copyId].name);
    expect(sourceChanged(songs.map((s) => (s.id === "song-b" ? { ...s, project: updated } : s)), copy)).toBe(false);
    // Clips that play it stay put.
    expect(updated.clips).toEqual(editedCopy.clips);
  });

  it("can't update once the source is gone", () => {
    const doc = linkedPair();
    const copyId = Object.keys(doc.songs[1].project.patterns)[0];
    let ok = true;
    produce(doc.songs[1].project, (d) => void (ok = updateFromSource(d, copyId, [doc.songs[1]])));
    expect(ok).toBe(false);
    expect(describeSource(doc.songs[1].project)[0].loops).toHaveLength(1);
  });
});

describe("nextSongName", () => {
  it("numbers from the song count up, skipping names in use", () => {
    expect(nextSongName([{ name: "Song 1" }])).toBe("Song 2");
    expect(nextSongName([{ name: "Verse idea" }, { name: "Song 3" }])).toBe("Song 4");
    expect(nextSongName([{ name: "Song 2" }])).toBe("Song 3");
  });
});
