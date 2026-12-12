import { describe, expect, it } from "vitest";
import { contrast, ensureContrast, mix, parseHex, pickInk } from "./color";
import { isAppearance } from "./applyTheme";
import { contrastReport, findTheme, PALETTES, THEMES, themeFor } from "./themes";

describe("colour maths", () => {
  it("parses only #rrggbb", () => {
    expect(parseHex("#ff8000")).toEqual([255, 128, 0]);
    expect(() => parseHex("#fff")).toThrow();
    expect(() => parseHex("red")).toThrow();
    expect(() => parseHex("#ff800g")).toThrow();
  });

  it("mixes and measures contrast like WCAG", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
  });

  it("nudges a colour only as far as it needs to", () => {
    expect(ensureContrast("#ffffff", ["#000000"], ["#ffffff"])).toBe("#ffffff");
    const c = ensureContrast("#555555", ["#333333"], ["#ffffff"]);
    expect(contrast(c, "#333333")).toBeGreaterThanOrEqual(4.5);
    expect(c).not.toBe("#ffffff");
  });

  it("picks the first ink that reads, else the strongest", () => {
    expect(pickInk("#ffffff", ["#eeeeee", "#111111"])).toBe("#111111");
    expect(pickInk("#808080", ["#999999", "#7a7a7a"])).toBe("#999999");
  });
});

describe("themes", () => {
  const built = THEMES;

  it("gives every palette a dark and a light theme", () => {
    expect(built).toHaveLength(PALETTES.length * 2);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  });

  it.each(built.map((t) => [t.name, t] as const))("%s keeps text at 4.5:1", (_name, theme) => {
    for (const { pair, ratio } of contrastReport(theme.tokens)) {
      expect(ratio, `${theme.name}: ${pair}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("light themes have light surfaces and dark ones dark", () => {
    for (const t of built) {
      const bgVsText = contrast(t.tokens.bg, "#000000") > contrast(t.tokens.bg, "#ffffff");
      expect(bgVsText, t.name).toBe(t.mode === "light");
    }
  });

  it("has one theme per mode", () => {
    expect(themeFor("dark").id).toBe("lost-century-dark");
    expect(themeFor("light").id).toBe("lost-century-light");
  });

  it("accepts only the three appearance settings", () => {
    for (const ok of ["system", "light", "dark"]) expect(isAppearance(ok)).toBe(true);
    for (const bad of ["", "Dark", "auto", "lost-century-dark", "__proto__", null, 1]) expect(isAppearance(bad)).toBe(false);
  });

  it("only finds known theme ids", () => {
    expect(findTheme("lost-century-light")?.name).toBe("Lost Century Light");
    expect(findTheme("oil-dark")).toBeUndefined();
    expect(findTheme("graphite")).toBeUndefined();
    expect(findTheme("__proto__")).toBeUndefined();
    expect(findTheme("constructor")).toBeUndefined();
    expect(findTheme(42)).toBeUndefined();
    expect(findTheme(null)).toBeUndefined();
  });
});
