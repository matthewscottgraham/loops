import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Recovered } from "../files/io/types";

const io = vi.hoisted(() => ({
  log: [] as string[],
  fail: false,
  recovered: null as Recovered | null,
}));
vi.mock("../files/io", () => ({
  shareInsteadOfSave: false, // the Mac
  exportFile: async () => {},
  fileIO: {
    canSaveInPlace: true,
    saveFile: async (_kind: string, path: string | null) => {
      io.log.push(`save ${path}`);
      if (io.fail) throw new Error("Disk full");
      return path;
    },
    takeOpenedFile: async () => null,
    askUnsaved: async () => (io.log.push("ask"), "cancel"),
    showMessage: async (title: string, message: string) => void io.log.push(`${title}: ${message}`),
    ask: async () => true,
    setDocument: async () => {},
    exitApp: async () => void io.log.push("quit"),
    writeRecovery: async () => void io.log.push("keep copy"),
    clearRecovery: async () => void io.log.push("clear copy"),
    takeRecovery: async () => io.recovered,
  },
}));
vi.mock("../engine/api", () => ({ engine: { seek: async () => {}, stop: async () => {}, auditionStop: async () => {}, onTransport: () => {} } }));

const { fileCommands, initDocument, isDirty, useDocument } = await import("./document");
const { currentDocument, loadDocument } = await import("./songs");
const { useProject } = await import("./project");
const { singleSongDocument } = await import("../model/songs");
const { createDemoProject } = await import("../model/demoProject");
const { serializeDocument } = await import("../files/projectFile");

const rename = (name: string) => useProject.getState().edit("Rename", (d) => void (d.tracks[0].name = name));

describe("autosave", () => {
  vi.useFakeTimers();
  // The last session crashed with changes to a project that has a file.
  io.recovered = { name: "Song", path: "/song.loops", savedAt: 0, bytes: new TextEncoder().encode(serializeDocument(singleSongDocument(createDemoProject(), "A"))) };
  initDocument();

  beforeEach(() => void (io.fail = false));
  afterEach(() => void (io.log.length = 0));

  it("saves recovered changes to their file and removes the recovery copy", async () => {
    await vi.runAllTimersAsync();
    expect(io.log).toEqual(["save /song.loops", "clear copy"]);
    expect(isDirty()).toBe(false);
  });

  it("writes edits, and undoing them, to the project's file", async () => {
    rename("Kit");
    await vi.runAllTimersAsync();
    useProject.getState().undo();
    await vi.runAllTimersAsync();
    expect(io.log).toEqual(["save /song.loops", "save /song.loops"]);
    expect(isDirty()).toBe(false);
  });

  it("saves before quitting instead of asking", async () => {
    rename("Bass");
    await fileCommands.quit();
    expect(io.log).toEqual(["save /song.loops", "quit"]);
  });

  it("says once when it can't save, and asks before quitting", async () => {
    io.fail = true;
    rename("One");
    await vi.runAllTimersAsync();
    rename("Two");
    await vi.runAllTimersAsync();
    expect(io.log.filter((l) => l.startsWith("Couldn't"))).toEqual(["Couldn't save “song”: Disk full"]);
    expect(io.log).toContain("keep copy");
    expect(isDirty()).toBe(true);
    io.log.length = 0;
    await fileCommands.quit();
    expect(io.log).toEqual(["save /song.loops", "ask"]);
  });

  it("leaves a project with no file to Save, keeping a recovery copy", async () => {
    loadDocument(singleSongDocument(createDemoProject(), "B"));
    useDocument.setState({ path: null, name: "New", saved: currentDocument() });
    await vi.runAllTimersAsync();
    io.log.length = 0;
    rename("Three");
    await vi.runAllTimersAsync();
    await fileCommands.quit();
    expect(io.log).toEqual(["keep copy", "ask"]);
  });
});
