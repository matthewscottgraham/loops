import { describe, expect, it } from "vitest";
import { linkText, parseInline, parseNotes } from "./updateNotes";

const t = (text: string) => ({ kind: "text", text });

describe("release notes", () => {
  it("reads GitHub's generated notes", () => {
    const notes = [
      "<!-- Release notes generated using configuration in .github/release.yml -->",
      "",
      "## What's Changed",
      "* Master filters by @someone in https://github.com/o/r/pull/12",
      "* Import from project in https://github.com/o/r/pull/13",
      "",
      "",
      "**Full Changelog**: https://github.com/o/r/compare/v1.1.0...v1.2.0",
    ].join("\r\n");
    expect(parseNotes(notes)).toEqual([
      { kind: "heading", level: 2, content: [t("What's Changed")] },
      { kind: "list", ordered: false, items: [[t("Master filters by @someone in #12")], [t("Import from project in #13")]] },
      { kind: "paragraph", content: [{ kind: "strong", children: [t("Full Changelog")] }, t(": v1.1.0...v1.2.0")] },
    ]);
  });

  it("keeps lists, paragraphs and code apart", () => {
    const blocks = parseNotes("Intro line\ncontinues here.\n- one\n  wrapped\n- two\n\n1. first\n2. second\n\n```\nlet x = 1;\n```\n---\nEnd");
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "list", "list", "code", "paragraph"]);
    expect(blocks[0]).toEqual({ kind: "paragraph", content: [t("Intro line continues here.")] });
    expect(blocks[1]).toEqual({ kind: "list", ordered: false, items: [[t("one wrapped")], [t("two")]] });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
    expect(blocks[3]).toEqual({ kind: "code", text: "let x = 1;" });
  });

  it("formats inline text", () => {
    expect(parseInline("A **bold** and *em* and _em_ with `code`")).toEqual([
      t("A "),
      { kind: "strong", children: [t("bold")] },
      t(" and "),
      { kind: "em", children: [t("em")] },
      t(" and "),
      { kind: "em", children: [t("em")] },
      t(" with "),
      { kind: "code", text: "code" },
    ]);
    expect(parseInline("See [the docs](https://example.com/x) and <https://example.com/y>.")).toEqual([t("See "), t("the docs"), t(" and https://example.com/y.")]);
    expect(parseInline("snake_case_name stays, 2 * 3 too")).toEqual([t("snake_case_name stays, 2 * 3 too")]);
    expect(parseInline("\\*not em\\*")).toEqual([t("*not em*")]);
  });

  it("never passes HTML through and survives notes cut short", () => {
    expect(parseInline("a <img src=x onerror=alert(1)> b <script>c</script>")).toEqual([t("a  b c")]);
    expect(parseInline("unclosed **bold and `code")).toEqual([t("unclosed **bold and `code")]);
    expect(parseNotes("<!-- cut off comment")).toEqual([]);
  });

  it("shortens GitHub links", () => {
    expect(linkText("https://github.com/o/r/pull/7")).toBe("#7");
    expect(linkText("https://github.com/o/r/issues/8")).toBe("#8");
    expect(linkText("https://example.com")).toBe("https://example.com");
  });
});
