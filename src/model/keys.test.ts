import { produce } from "immer";
import { describe, expect, it } from "vitest";
import { deleteSection, duplicateSection, addSection } from "./arrange";
import { createDemoProject } from "./demoProject";
import { keyAt, keyStartAt, setKeyAt } from "./keys";
import { PPQ, type Project } from "./types";

const BAR = PPQ * 4;
const A_MINOR = { root: 9, scale: "minor" };
const C_MAJOR = { root: 0, scale: "major" };
const D_DORIAN = { root: 2, scale: "dorian" };

/** The demo song (A minor), changing to C major at bar 3. */
const song = (): Project => produce(createDemoProject(), (d) => setKeyAt(d, 2 * BAR, C_MAJOR));

describe("key changes", () => {
  it("give the key in effect at any tick", () => {
    const p = song();
    expect(keyAt(p, 0)).toEqual(A_MINOR);
    expect(keyAt(p, 2 * BAR - 1)).toEqual(A_MINOR);
    expect(keyAt(p, 2 * BAR)).toEqual(C_MAJOR);
    expect(keyStartAt(p, 3 * BAR)).toBe(2 * BAR);
    expect(keyStartAt(p, BAR)).toBe(0);
  });

  it("drop a change that repeats the key before it, and remove with null", () => {
    let p = produce(song(), (d) => setKeyAt(d, 4 * BAR, C_MAJOR));
    expect(p.keyChanges).toHaveLength(1);
    p = produce(p, (d) => setKeyAt(d, 2 * BAR, null));
    expect(p.keyChanges).toEqual([]);
    expect(keyAt(p, 5 * BAR)).toEqual(A_MINOR);
  });

  it("follow duplicated and deleted sections", () => {
    let p = produce(song(), (d) => {
      d.sections = [];
      addSection(d, 0, "Intro", "intro");
      addSection(d, 2 * BAR, "Verse", "verse");
      addSection(d, 4 * BAR, "Chorus", "chorus");
      setKeyAt(d, 4 * BAR, D_DORIAN);
    });
    p = produce(p, (d) => void duplicateSection(d, "verse"));
    // Verse (C) is repeated in bars 5-6; the chorus, now at bar 7, keeps D dorian.
    expect(keyAt(p, 4 * BAR)).toEqual(C_MAJOR);
    expect(keyAt(p, 6 * BAR)).toEqual(D_DORIAN);
    p = produce(p, (d) => deleteSection(d, "intro"));
    expect(keyAt(p, 0)).toEqual(C_MAJOR);
    expect(keyAt(p, 4 * BAR)).toEqual(D_DORIAN);
  });
});
