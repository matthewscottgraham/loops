import { describe, expect, it } from "vitest";
import { arpeggio, arpSequence, blockChord, chordName, chordPitches, degreeLabel, diatonicChords, resolveDegree, toDegreeChord } from "./chords";

describe("chords", () => {
  it("builds chords and inversions", () => {
    expect(chordPitches(0, "maj", 4)).toEqual([60, 64, 67]);
    expect(chordPitches(9, "m7", 3)).toEqual([57, 60, 64, 67]);
    expect(chordPitches(0, "maj", 4, 1)).toEqual([64, 67, 72]);
    expect(chordPitches(0, "maj", 4, 2)).toEqual([67, 72, 76]);
    expect(chordPitches(0, "maj", 4, 3)).toEqual([60, 64, 67]); // wraps
    expect(chordName(10, "maj7")).toBe("B♭maj7");
  });

  it("finds the chords in a key", () => {
    const triads = diatonicChords({ root: 0, scale: "major" }, false);
    expect(triads.map((c) => c.label)).toEqual(["I", "ii", "iii", "IV", "V", "vi", "vii°"]);
    expect(triads.map((c) => chordName(c.root, c.typeId))).toEqual(["C", "Dm", "Em", "F", "G", "Am", "B°"]);
    const sevenths = diatonicChords({ root: 7, scale: "major" }, true);
    expect(sevenths.map((c) => chordName(c.root, c.typeId))).toEqual(["Gmaj7", "Am7", "Bm7", "Cmaj7", "D7", "Em7", "F♯ø7"]);
    expect(sevenths.map((c) => c.label)).toEqual(["Imaj7", "ii7", "iii7", "IVmaj7", "V7", "vi7", "viiø7"]);
    const harmonic = diatonicChords({ root: 9, scale: "harmonicMinor" }, false);
    expect(harmonic.map((c) => c.label)).toEqual(["i", "ii°", "III+", "iv", "V", "VI", "vii°"]);
    expect(diatonicChords({ root: 0, scale: "blues" }, false)).toEqual([]);
  });

  it("orders arpeggios", () => {
    const c = [60, 64, 67];
    expect(arpSequence(c, "up")).toEqual([60, 64, 67]);
    expect(arpSequence(c, "down")).toEqual([67, 64, 60]);
    expect(arpSequence(c, "upDown")).toEqual([60, 64, 67, 64]);
    expect(arpSequence(c, "downUp")).toEqual([67, 64, 60, 64]);
    expect(arpSequence(c, "up", 2)).toEqual([60, 64, 67, 72, 76, 79]);
  });

  it("lays out notes", () => {
    expect(blockChord([60, 64], 1920, 90)).toEqual([
      { pitch: 60, startTick: 0, durationTicks: 1920, velocity: 90 },
      { pitch: 64, startTick: 0, durationTicks: 1920, velocity: 90 },
    ]);
    const arp = arpeggio([60, 64, 67, 64], 240, 1920, 100, 0.5);
    expect(arp).toHaveLength(8);
    expect(arp.map((n) => n.pitch)).toEqual([60, 64, 67, 64, 60, 64, 67, 64]);
    expect(arp[7]).toEqual({ pitch: 64, startTick: 1680, durationTicks: 120, velocity: 100 });
    // Triplets fill the length exactly.
    expect(arpeggio([60], 160, 960, 100)).toHaveLength(6);
  });
});

describe("degree chords", () => {
  const C = { root: 0, scale: "major" };
  const Am = { root: 9, scale: "minor" };
  const chord = (degree: number, shift = 0, quality: string | null = null, seventh = false) => ({ degree, shift, quality, seventh });

  it("read as Roman numerals and resolve in the key", () => {
    expect(degreeLabel(C, chord(5))).toBe("vi");
    expect(resolveDegree(C, chord(5))).toEqual({ root: 9, typeId: "min" });
    expect(resolveDegree(Am, chord(5))).toEqual({ root: 5, typeId: "maj" });
    expect(degreeLabel(C, chord(4, 0, null, true))).toBe("V7");
    expect(degreeLabel(C, chord(6, -1))).toBe("♭VII");
    expect(resolveDegree(C, chord(6, -1))).toEqual({ root: 10, typeId: "maj" });
    expect(degreeLabel(C, chord(1, 0, "maj"))).toBe("II");
  });

  it("read pentatonic and missing keys as major or minor", () => {
    expect(resolveDegree({ root: 9, scale: "minorPentatonic" }, chord(0))).toEqual({ root: 9, typeId: "min" });
    expect(resolveDegree(null, chord(3))).toEqual({ root: 5, typeId: "maj" });
  });

  it("come from chords given by their notes", () => {
    expect(toDegreeChord(C, 9, "min")).toEqual(chord(5));
    expect(toDegreeChord(C, 7, "7")).toEqual(chord(4, 0, null, true));
    expect(toDegreeChord(C, 10, "maj")).toEqual(chord(6, -1));
    expect(toDegreeChord(C, 2, "maj")).toEqual(chord(1, 0, "maj"));
  });
});
