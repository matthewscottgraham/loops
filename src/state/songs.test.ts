import { describe, expect, it, vi } from "vitest";

vi.mock("../engine/api", () => ({
  engine: {
    status: async () => ({ state: "ready" }),
    presets: async () => [],
    onTransport: () => {},
    play: async () => {},
    stop: async () => {},
    seek: async () => {},
    setPlaybackModel: () => {},
    setMixer: () => {},
    auditionStart: async () => {},
    auditionStop: async () => {},
    auditionUpdate: () => {},
    setMetronome: async () => {},
  },
}));

const songs = await import("./songs");
const { useProject } = await import("./project");
const { singleSongDocument } = await import("../model/songs");
const { createDemoProject } = await import("../model/demoProject");

const tracks = () => useProject.getState().project.tracks.map((t) => t.name);

describe("the project's songs", () => {
  it("switch with each song keeping its own undo history", async () => {
    songs.loadDocument(singleSongDocument(createDemoProject(), "A"));
    useProject.getState().edit("Rename", (d) => void (d.tracks[0].name = "Kit"));
    const b = (await songs.addSong())!;
    expect(songs.useSongs.getState().activeId).toBe(b);
    expect(useProject.getState().past).toHaveLength(0);
    expect(tracks()).toHaveLength(1);
    useProject.getState().edit("Rename", (d) => void (d.tracks[0].name = "Pad"));

    const a = songs.useSongs.getState().entries[0].id;
    await songs.switchSong(a);
    expect(tracks()[0]).toBe("Kit");
    useProject.getState().undo();
    expect(tracks()[0]).toBe("Drums");
    await songs.switchSong(b);
    expect(tracks()).toEqual(["Pad"]);
    expect(useProject.getState().past.map((h) => h.label)).toEqual(["Rename"]);
    // The document has both, the shown one as it is now.
    expect(songs.currentSongs().map((s) => s.project.tracks[0].name)).toEqual(["Drums", "Pad"]);
  });

  it("edit a song that isn't shown, undoable once it is", async () => {
    songs.loadDocument(singleSongDocument(createDemoProject(), "A"));
    const a = songs.useSongs.getState().activeId;
    const b = (await songs.addSong())!;
    await songs.switchSong(a);
    songs.editSong(b, "Add", (d) => void d.tracks.push({ ...d.tracks[0], id: "t2", name: "Extra" }));
    expect(useProject.getState().past).toHaveLength(0);
    await songs.switchSong(b);
    expect(tracks()).toContain("Extra");
    useProject.getState().undo();
    expect(tracks()).not.toContain("Extra");
  });

  it("duplicate, rename, move and delete songs, never the last", async () => {
    songs.loadDocument(singleSongDocument(createDemoProject(), "A"));
    const a = songs.useSongs.getState().activeId;
    const copy = (await songs.duplicateSong(a))!;
    const names = () => songs.useSongs.getState().entries.map((e) => e.name);
    expect(names()).toEqual(["A", "A copy"]);
    songs.renameSong(copy, "  Verse  ");
    songs.moveSong(copy, -1);
    expect(names()).toEqual(["Verse", "A"]);
    await songs.deleteSong(copy);
    expect(names()).toEqual(["A"]);
    expect(songs.useSongs.getState().activeId).toBe(a);
    await songs.deleteSong(a);
    expect(names()).toEqual(["A"]);
  });

  it("start new songs in this song's key, or C major when it has none", async () => {
    const { emptyProject, newProject } = await import("../files/projectFile");
    expect(newProject().key).toEqual({ root: 0, scale: "major" });
    songs.loadDocument(singleSongDocument(createDemoProject(), "A"));
    await songs.addSong();
    expect(useProject.getState().project.key).toEqual({ root: 9, scale: "minor" });
    songs.loadDocument(singleSongDocument(emptyProject("No key"), "B"));
    await songs.addSong();
    expect(useProject.getState().project.key).toEqual({ root: 0, scale: "major" });
  });
});
