import { describe, expect, it } from "vitest";
import { createDemoProject } from "../model/demoProject";
import type { LoopsDocument } from "../model/types";
import { packageFiles, parsePackage } from "./projectPackage";
import { parseDocument, serializeDocument } from "./projectFile";

const song = (id: string, name: string) => ({ id, name, project: { ...structuredClone(createDemoProject()), name } });
/** Two songs, as they'd be after opening. */
const game = (): LoopsDocument =>
  parseDocument(
    serializeDocument({
      songs: [song("s1", "Title Theme"), song("s2", "Boss Fight!")],
      activeSongId: "s2",
      parameters: [{ id: "p1", name: "Intensity", default: 0.5 }],
      signals: [{ id: "g1", name: "Boss", actions: [{ kind: "setParameter", parameterId: "p1", value: 1 }] }],
    }),
  );
/** The lines of `b` that aren't in `a`. */
const changedLines = (a: string, b: string) => b.split("\n").filter((l) => !a.split("\n").includes(l));

describe("a project package", () => {
  it("keeps everything a single file does", () => {
    const doc = game();
    doc.songs[0].project.view = { lanes: { master: ["lowpass"] } };
    const { files, songFiles } = packageFiles(doc, {});
    expect(Object.keys(files).sort()).toEqual(["project.json", "songs/boss-fight.json", "songs/title-theme.json", "view.json"]);
    const back = parsePackage(files);
    expect(back.songFiles).toEqual(songFiles);
    // Only the order clips and notes are listed in may differ.
    const sorted = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
    const listed = (d: LoopsDocument) => {
      const copy = structuredClone(d);
      for (const { project: p } of copy.songs) {
        p.clips = sorted(p.clips);
        for (const pat of Object.values(p.patterns)) pat.notes = sorted(pat.notes);
      }
      return copy;
    };
    expect(listed(back.doc)).toEqual(listed(doc));
    expect(packageFiles(back.doc, back.songFiles).files).toEqual(files);
  });

  it("writes one line per note, whatever order things were edited in", () => {
    const doc = game();
    const before = packageFiles(doc, {}).files["songs/title-theme.json"];
    const pattern = Object.values(doc.songs[0].project.patterns)[0];
    pattern.notes.reverse();
    doc.songs[0].project.clips.reverse();
    expect(packageFiles(doc, {}).files["songs/title-theme.json"]).toBe(before);
    pattern.notes[0] = { ...pattern.notes[0], velocity: 11 };
    const after = packageFiles(doc, {}).files;
    expect(changedLines(before, after["songs/title-theme.json"])).toEqual([expect.stringMatching(/^ +\{ "id": .*"velocity": 11 \},?$/)]);
  });

  it("leaves the shared files alone when only the open song or lanes change", () => {
    const doc = game();
    const a = packageFiles(doc, {}).files;
    const b = packageFiles({ ...doc, activeSongId: "s1" }, {}).files;
    expect(Object.keys(a).filter((n) => a[n] !== b[n])).toEqual(["view.json"]);
  });

  it("keeps a renamed song's file, and gives new songs their own", () => {
    const doc = game();
    const { songFiles } = packageFiles(doc, {});
    doc.songs[0].name = "Menu";
    doc.songs.push(song("s3", "Title theme"), song("s4", "¡Olé!"), song("s5", "音楽"), song("s6", "CON"));
    expect(packageFiles(doc, songFiles).songFiles).toEqual({ s1: "title-theme", s2: "boss-fight", s3: "title-theme-2", s4: "ole", s5: "song", s6: "song-con" });
  });

  it("opens without view.json, as a fresh git clone has none", () => {
    const { files } = packageFiles(game(), {});
    delete files["view.json"];
    expect(parsePackage(files).doc.activeSongId).toBe("s1");
  });

  it("adds a song a merge left out of project.json", () => {
    const { files } = packageFiles(game(), {});
    files["project.json"] = files["project.json"].replace(/\n.*"title-theme",/, "");
    expect(parsePackage(files).doc.songs.map((s) => s.name)).toEqual(["Boss Fight!", "Title Theme"]);
  });

  it("won't open with a song it can't read, and names the file", () => {
    const { files } = packageFiles(game(), {});
    const song = "songs/title-theme.json";
    expect(() => parsePackage({ ...files, [song]: `<<<<<<< HEAD\n${files[song]}` })).toThrow(/title-theme.json has merge conflicts/);
    expect(() => parsePackage({ ...files, [song]: "{" })).toThrow(/title-theme.json is damaged/);
    const { [song]: _gone, ...rest } = files;
    expect(() => parsePackage(rest)).toThrow(/title-theme.json is missing/);
    expect(() => parsePackage({ ...files, "project.json": "{}" })).toThrow(/project.json/);
  });
});
