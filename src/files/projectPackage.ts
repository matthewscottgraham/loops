// A project as a package: a folder with a file per song, laid out so git and
// other tools can show and merge changes (docs/V2.md §3). This is the text
// of those files; src-tauri/src/package.rs reads and writes the folder.

import { MAX_SONGS } from "../model/songs";
import type { LoopsDocument } from "../model/types";
import { documentData, ProjectFileError, readDocumentData } from "./projectFile";
import { t } from "../i18n";

/** A package's files: text by name ("project.json", "songs/boss-fight.json"). */
export type PackageFiles = Record<string, string>;

/** The name of each song's file, without folder or extension, by song id. A song keeps its file when it's renamed. */
export type SongFiles = Record<string, string>;

const songPath = (file: string) => `songs/${file}.json`;

/** The files to save `doc` as, and what each song's file is called; songs not in `known` get a file named after them. */
export function packageFiles(doc: LoopsDocument, known: SongFiles): { files: PackageFiles; songFiles: SongFiles } {
  const { app, format, project } = documentData(doc);
  const { songs, activeSong, ...shared } = project;
  const songFiles = nameSongFiles(doc.songs, known);
  const files: PackageFiles = {};
  const views = new Map<string, unknown>();
  for (const { view, version: _version, ...song } of songs) {
    if (view) views.set(song.id, view);
    const placed = { ...song, clips: [...song.clips].sort((a, b) => a.startTick - b.startTick || order(a.trackId, b.trackId) || order(a.id, b.id)) };
    const patterns = Object.fromEntries(
      Object.entries(song.patterns).map(([id, p]) => [id, { ...p, notes: [...p.notes].sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch || order(a.id, b.id)) }]),
    );
    files[songPath(songFiles[song.id])] = layOut({ ...placed, patterns });
  }
  files["project.json"] = layOut({ app, format, songs: songs.map((s) => songFiles[s.id]), ...shared });
  files["view.json"] = layOut({ activeSong, views: Object.fromEntries(views) });
  return { files, songFiles };
}

/** Read and check a package's files. Anything that can't be read stops it: opening the rest would let a save drop it. */
export function parsePackage(files: PackageFiles, fallbackName = t("Untitled")): { doc: LoopsDocument; songFiles: SongFiles } {
  const { app, format, songs: listed, ...shared } = readObject(files, "project.json");
  // Packages began with format 7; reading one as anything older would lose its songs.
  if (typeof format !== "number" || format < 7) throw new ProjectFileError(t("{file} isn't from a Crusty Loops project.", { file: "project.json" }));
  const onDisk = Object.keys(files)
    .map((name) => /^songs\/(.+)\.json$/.exec(name)?.[1])
    .filter((f) => f !== undefined);
  // Songs project.json doesn't list go at the end, so a bad merge can't hide one.
  const names = [...new Set([...(Array.isArray(listed) ? listed : []).map(String), ...onDisk.sort(order)])];
  if (names.length > MAX_SONGS) throw new ProjectFileError(t("This project has more than {n} songs.", { n: MAX_SONGS }));
  let view: Record<string, unknown> = {};
  try {
    view = readObject(files, "view.json");
  } catch {
    // Not there (git doesn't keep it) or damaged: only how it was left on screen.
  }
  const views = isObject(view.views) ? view.views : {};
  const songs = names.map((file) => {
    const song = readObject(files, songPath(file));
    const id = String(song.id);
    return { ...song, ...(Object.prototype.hasOwnProperty.call(views, id) ? { view: views[id] } : {}) };
  });
  const doc = readDocumentData({ app, format, project: { ...shared, songs, activeSong: view.activeSong } }, fallbackName);
  return { doc, songFiles: Object.fromEntries(doc.songs.map((s, i) => [s.id, names[i]])) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Plain character order, the same on every computer. */
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function readObject(files: PackageFiles, name: string): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(files, name)) throw new ProjectFileError(t("{file} is missing from this project.", { file: name }));
  const text = files[name];
  if (/^<{7}/m.test(text)) throw new ProjectFileError(t("{file} has merge conflicts to resolve first.", { file: name }));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Said below.
  }
  if (!isObject(value)) throw new ProjectFileError(t("{file} is damaged (it isn't valid JSON).", { file: name }));
  return value;
}

/** Names Windows keeps for itself. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

function nameSongFiles(songs: { id: string; name: string }[], known: SongFiles): SongFiles {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const has = (id: string) => Object.prototype.hasOwnProperty.call(known, id);
  for (const s of songs) {
    if (!has(s.id)) continue;
    out.set(s.id, known[s.id]);
    taken.add(known[s.id].toLowerCase());
  }
  for (const s of songs) {
    if (has(s.id)) continue;
    const plain = s.name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40)
      .replace(/^-+|-+$/g, "");
    const base = !plain || RESERVED.test(plain) ? `song${plain && `-${plain}`}` : plain;
    let file = base;
    for (let n = 2; taken.has(file); n++) file = `${base}-${n}`;
    out.set(s.id, file);
    taken.add(file);
  }
  return Object.fromEntries(out);
}

// --- Layout ------------------------------------------------------------------

/** Lists whose items are spread over lines; items of any other list (notes, clips, points…) take one line each. */
const SPREAD = new Set(["tracks", "buses", "signals"]);
const FIRST = ["app", "format", "id", "name"];

/**
 * JSON with keys in a fixed order and a line for each thing someone would
 * edit, so a small change is a small diff and the same song is always the
 * same text.
 */
export function layOut(value: unknown): string {
  return `${spread(value, "", "")}\n`;
}

const isPlain = (v: unknown) => typeof v !== "object" || v === null;

function entriesOf(v: object): [string, unknown][] {
  const rank = (k: string) => (FIRST.includes(k) ? FIRST.indexOf(k) : FIRST.length);
  return Object.entries(v)
    .filter(([, x]) => x !== undefined)
    .sort(([a], [b]) => rank(a) - rank(b) || order(a, b));
}

/** Fractions (levels, automation) to four decimals: finer than anyone hears, and free of rounding noise. */
const plain = (v: unknown) => JSON.stringify(typeof v === "number" ? Math.round(v * 10_000) / 10_000 : v);

function oneLine(v: unknown): string {
  if (isPlain(v)) return plain(v);
  if (Array.isArray(v)) return `[${v.map(oneLine).join(", ")}]`;
  const items = entriesOf(v as object);
  return items.length ? `{ ${items.map(([k, x]) => `${JSON.stringify(k)}: ${oneLine(x)}`).join(", ")} }` : "{}";
}

function spread(v: unknown, key: string, indent: string): string {
  if (isPlain(v)) return plain(v);
  const inner = `${indent}  `;
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === "number")) return oneLine(v);
    const items = v.map((x) => inner + (SPREAD.has(key) && !isPlain(x) ? block(x as object, inner) : oneLine(x)));
    return `[\n${items.join(",\n")}\n${indent}]`;
  }
  // Small records (a key, the loop region) read best on one line.
  if (indent && Object.values(v as object).every(isPlain)) return oneLine(v);
  return block(v as object, indent);
}

function block(v: object, indent: string): string {
  const inner = `${indent}  `;
  const items = entriesOf(v).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${spread(x, k, inner)}`);
  return items.length ? `{\n${items.join(",\n")}\n${indent}}` : "{}";
}
