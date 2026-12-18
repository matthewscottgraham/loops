// Localisation: t() and its placeholders, the setting, and coverage. Every
// English string the UI passes to t(), tn() or msg() must have Spanish with
// the same placeholders, and no English may be written straight into the UI.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chordName } from "../model/chords";
import { GM_DRUM_NAMES, GM_FAMILIES } from "../model/gm";
import { keyName, pitchName } from "../model/scales";
import { es } from "./es";
import { msg, setLanguage, t, tn, useLanguage } from ".";

const SRC = join(__dirname, "..");

function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name) && name !== "screenshots.ts" ? [path] : [];
  });
}

const FILES = sources().map((path) => ({ path: relative(SRC, path), text: readFileSync(path, "utf8") }));

/** A string literal's value: "…", '…' or a template with no ${}. */
const LITERAL = String.raw`"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\x60([^\x60$\\]*)\x60`;
const unescape = (s: string) => JSON.parse(`"${s.replace(/\\'/g, "'").replace(/"/g, '\\"').replace(/\\\\"/g, '\\"')}"`) as string;

/** Every English string given to t(), tn() or msg(). */
function keys(): { key: string; where: string }[] {
  const found: { key: string; where: string }[] = [];
  const call = new RegExp(String.raw`\b(?:t|tn|msg)\(\s*(?:${LITERAL})(?:\s*,\s*(?:${LITERAL}))?`, "g");
  for (const f of FILES) {
    for (const m of f.text.matchAll(call)) {
      const where = `${f.path}:${f.text.slice(0, m.index).split("\n").length}`;
      const first = m[1] ?? m[2] ?? m[3];
      found.push({ key: unescape(first), where });
      // tn("one", "other", n): the plural too.
      const second = m[4] ?? m[5] ?? m[6];
      if (m[0].startsWith("tn(") && second !== undefined) found.push({ key: unescape(second), where });
    }
  }
  return found;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Text that's fine as it is in any language: names, symbols, codes. */
const UNTRANSLATED = new Set(["Crusty Loops", "English", "Español", "MIDI", "SoundFont", "GeneralUser GS", "A", "M", "S", "FX", "BPM", "bpm", "Hz", "dB", "OK"]);

/** English written straight into the UI: JSX text, and text in the attributes and fields people see or hear. */
function untranslated(): string[] {
  const found: string[] = [];
  const attribute = /\b(?:aria-label|aria-valuetext|aria-description|title|placeholder|alt|label)=(?:"([^"]*)"|\{\s*`([^`]*)`\s*\})/g;
  const field = /\b(?:label|title|hint|description|message|aside|placeholder)\s*:\s*(?:"([^"]*)"|`([^`]*)`)/g;
  const jsxText = />([^<>{}]*)</g;
  const words = (s: string) => s.replace(/\$\{[^}]*\}/g, "").replace(/&[a-z]+;/g, "").trim();
  const english = (s: string) => /[A-Za-z]{2}/.test(s) && !UNTRANSLATED.has(s);
  for (const f of FILES) {
    if (f.path.startsWith("i18n/")) continue;
    const note = (index: number, text: string) => found.push(`${f.path}:${f.text.slice(0, index).split("\n").length} ${text}`);
    for (const m of f.text.matchAll(field)) {
      const text = words(m[1] ?? m[2]);
      if (english(text)) note(m.index, text);
    }
    if (!f.path.endsWith(".tsx")) continue;
    for (const m of f.text.matchAll(attribute)) {
      const text = words(m[1] ?? m[2]);
      if (english(text)) note(m.index, text);
    }
    for (const m of f.text.matchAll(jsxText)) {
      const text = words(m[1]);
      // Skip TS generics and arrows that look like JSX text: code has these characters, prose rarely does.
      if (!english(text) || /[;=()[\]|&]|=>|\bconst\b|\breturn\b|\w\.\w/.test(text)) continue;
      note(m.index, text);
    }
  }
  return found;
}

describe("t()", () => {
  afterEach(() => setLanguage("en"));

  it("shows English as written, and Spanish from the table", () => {
    setLanguage("en");
    expect(t("Settings")).toBe("Settings");
    expect(t("No such text")).toBe("No such text");
    setLanguage("es");
    expect(useLanguage.getState()).toMatchObject({ setting: "es", language: "es" });
    expect(t("Settings")).toBe(es["Settings"]);
    expect(t("No such text")).toBe("No such text");
  });

  it("fills in placeholders and picks plurals", () => {
    expect(t("{a} and {b}", { a: 1, b: "two" })).toBe("1 and two");
    expect(t("{a} and {missing}", { a: 1 })).toBe("1 and {missing}");
    expect(tn("{n} track", "{n} tracks", 1)).toBe("1 track");
    expect(tn("{n} track", "{n} tracks", 3)).toBe("3 tracks");
    expect(msg("kept")).toBe("kept");
    expect(t("Chorus|section")).toBe("Chorus");
  });

  it("names notes, keys and chords in the chosen language", () => {
    setLanguage("en");
    expect([keyName({ root: 7, scale: "minor" }), pitchName(60), chordName(2, "m7")]).toEqual(["G minor", "C4", "Dm7"]);
    setLanguage("es");
    expect([keyName({ root: 7, scale: "minor" }), pitchName(60), chordName(2, "m7")]).toEqual(["Sol menor", "Do4", "Rem7"]);
  });

  it("ignores unknown settings and follows the system for System", () => {
    setLanguage("fr" as never);
    expect(useLanguage.getState().setting).toBe("en");
    setLanguage("system");
    expect(["en", "es"]).toContain(useLanguage.getState().language);
  });
});

describe("coverage", () => {
  // Shown through t() from lists: instrument families and drum sound names.
  const lists = [...GM_FAMILIES, ...Object.values(GM_DRUM_NAMES)].map((key) => ({ key, where: "model/gm.ts" }));
  const all = [...keys(), ...lists];

  it("finds the UI's text", () => {
    expect(all.length).toBeGreaterThan(50);
  });

  it("has Spanish for every English string, with the same placeholders", () => {
    const missing = [...new Set(all.filter((k) => !(k.key in es)).map((k) => `${k.where} ${JSON.stringify(k.key)}`))];
    expect(missing).toEqual([]);
    const mismatched = Object.entries(es).filter(([en, sp]) => placeholders(en).join() !== placeholders(sp).join());
    expect(mismatched).toEqual([]);
  });

  it("has no Spanish the UI no longer uses", () => {
    const used = new Set(all.map((k) => k.key));
    expect(Object.keys(es).filter((k) => !used.has(k))).toEqual([]);
  });

  it("leaves no English written straight into the UI", () => {
    expect(untranslated()).toEqual([]);
  });
});
