import { describe, expect, it } from "vitest";
import { emptyProject } from "../../files/projectFile";
import { suggestSectionName } from "./SectionLane";

describe("section names", () => {
  it("suggests the next common name not used yet, then numbers", () => {
    const p = emptyProject();
    expect(suggestSectionName(p)).toBe("Intro");
    p.sections = ["Intro", "Verse", "Chorus", "Bridge", "Outro"].map((name, i) => ({ id: `s${i}`, tick: i * 3840, name }));
    expect(suggestSectionName({ ...p, sections: p.sections.filter((s) => s.name !== "Chorus") })).toBe("Chorus");
    expect(suggestSectionName(p)).toBe("Section 6");
  });
});
