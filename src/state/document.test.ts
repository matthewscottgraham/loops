import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Recovered } from "../files/io/types";

const io = vi.hoisted(() => ({
  log: [] as string[],
  fail: false,
  recovered: null as Recovered | null,
  /** The project's file as it is on disk. */
  disk: { version: "v1", text: "" },
  reload: true,
  exported: [] as string[],
}));
/** Fires the window's focus event: coming back to the app. */
let focus = async () => {};
vi.stubGlobal("window", { addEventListener: (_: string, f: () => Promise<void>) => void (focus = f) });
vi.mock("../files/io", async () => ({
  ChangedOutsideError: (await import("../files/io/types")).ChangedOutsideError,
  shareInsteadOfSave: false, // the Mac
  exportFile: async (kind: string, name: string) => void io.exported.push(`${kind} ${name}`),
  fileIO: {
    canSaveInPlace: true,
    saveFile: async (_kind: string, path: string | null, _name: string, _bytes: Uint8Array, replaces?: string | null) => {
      if (replaces && replaces !== io.disk.version) throw new (await import("../files/io/types")).ChangedOutsideError();
      io.log.push(`save ${path}`);
      if (io.fail) throw new Error("Disk full");
      return { path, version: io.disk.version };
    },
    makesPackages: true,
    savePackage: async (asked: string | null, name: string, files: Record<string, string>) => {
      const path = asked ?? `/${name}`;
      io.log.push(`save ${path}: ${Object.keys(files).filter((n) => n.startsWith("songs/"))}`);
      io.disk.text = JSON.stringify(files);
      return { path, version: io.disk.version };
    },
    readIfChanged: async (path: string, known: string) =>
      known === io.disk.version ? null : { path, name: "song", version: io.disk.version, package: io.disk.text.includes("project.json"), bytes: new TextEncoder().encode(io.disk.text) },
    takeOpenedFile: async () => null,
    askUnsaved: async () => (io.log.push("ask"), "cancel"),
    showMessage: async (title: string, message: string) => void io.log.push(`${title}: ${message}`),
    ask: async (title: string) => {
      if (!title.includes("outside")) return true;
      io.log.push("reload?");
      return !io.reload; // the question is whether to save over it
    },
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
const { packageFiles } = await import("../files/projectPackage");

const rename = (name: string) => useProject.getState().edit("Rename", (d) => void (d.tracks[0].name = name));

describe("autosave", () => {
  vi.useFakeTimers();
  // The last session crashed with changes to a project that has a file.
  io.recovered = { name: "Song", path: "/song.loops", version: "v1", savedAt: 0, bytes: new TextEncoder().encode(serializeDocument(singleSongDocument(createDemoProject(), "A"))) };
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

  describe("when git changes the file", () => {
    const track = () => useProject.getState().project.tracks[0].name;
    /** The file now has this first track name, under a new version. */
    const changeOutside = (version: string, name: string) => {
      const p = structuredClone(createDemoProject());
      p.tracks[0].name = name;
      io.disk = { version, text: serializeDocument(singleSongDocument(p, "A")) };
    };
    beforeEach(async () => {
      useDocument.setState({ version: io.disk.version });
      rename("Saved");
      await vi.runAllTimersAsync();
      io.log.length = 0;
    });

    it("reloads on coming back to the app", async () => {
      changeOutside("v2", "Theirs");
      await focus();
      expect(track()).toBe("Theirs");
      expect(isDirty()).toBe(false);
      expect(io.log).toEqual([]);
    });

    it("asks before saving over it, and can reload instead", async () => {
      io.reload = true;
      changeOutside("v3", "Theirs");
      rename("Mine");
      await vi.runAllTimersAsync();
      expect(io.log).toEqual(["reload?"]);
      expect(track()).toBe("Theirs");
      expect(isDirty()).toBe(false);
    });

    it("saves over it when told to, and then doesn't ask again", async () => {
      io.reload = false;
      changeOutside("v4", "Theirs");
      rename("Mine");
      await vi.runAllTimersAsync();
      rename("Mine too");
      await vi.runAllTimersAsync();
      expect(io.log).toEqual(["reload?", "save /song.loops", "save /song.loops"]);
      expect(track()).toBe("Mine too");
    });

    it("keeps the project when the file can't be read, until it can", async () => {
      io.disk = { version: "v5", text: "<<<<<<< HEAD" };
      await focus();
      expect(track()).toBe("Saved");
      io.reload = true;
      rename("Mine");
      await vi.runAllTimersAsync();
      expect(io.log).toEqual(["reload?", expect.stringContaining("Couldn't reload the project"), "keep copy"]);
      expect(track()).toBe("Mine");
      expect(isDirty()).toBe(true);
    });
  });

  it("saves a package as a package, with each song in the file it had", async () => {
    const { files } = packageFiles(singleSongDocument(createDemoProject(), "Title", "s1"), {});
    files["songs/old-name.json"] = files["songs/title.json"];
    delete files["songs/title.json"];
    files["project.json"] = files["project.json"].replace("title", "old-name");
    io.disk = { version: "v9", text: JSON.stringify(files) };
    useDocument.setState({ saved: currentDocument() });
    await focus();
    expect(useDocument.getState().songFiles).toEqual({ s1: "old-name" });
    io.log.length = 0;
    rename("Kit");
    await vi.runAllTimersAsync();
    expect(io.log).toEqual(["save /song.loops: songs/old-name.json"]);
    expect(io.disk.text).toContain("Kit");
    expect(isDirty()).toBe(false);
  });

  it("makes new projects and Save As copies packages", async () => {
    await fileCommands.newProject();
    expect(io.log).toEqual(["save /Untitled.loops: songs/song-1.json"]);
    expect(useDocument.getState()).toMatchObject({ path: "/Untitled.loops", name: "Untitled", songFiles: expect.anything() });
    io.log.length = 0;
    loadDocument(singleSongDocument(createDemoProject(), "Old", "s1"));
    useDocument.setState({ path: "/old.loops", songFiles: null, name: "old", saved: currentDocument() });
    await fileCommands.save();
    await fileCommands.saveAs();
    expect(io.log).toEqual(["save /old.loops", "save /old.loops: songs/old.json"]);
    expect(useDocument.getState().songFiles).toEqual({ s1: "old" });
  });

  it("exports a package as one file, and stays in the package", async () => {
    const before = useDocument.getState();
    await fileCommands.exportProject();
    expect(io.exported).toEqual(["projectCopy old (single file).loops"]);
    expect(useDocument.getState()).toEqual(before);
  });

  it("leaves a project with no file to Save, keeping a recovery copy", async () => {
    loadDocument(singleSongDocument(createDemoProject(), "B"));
    useDocument.setState({ path: null, songFiles: null, name: "New", saved: currentDocument() });
    await vi.runAllTimersAsync();
    io.log.length = 0;
    rename("Three");
    await vi.runAllTimersAsync();
    await fileCommands.quit();
    expect(io.log).toEqual(["keep copy", "ask"]);
  });
});
