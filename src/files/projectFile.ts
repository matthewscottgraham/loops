// The .loops project file (.17t before the app was renamed): the Project as JSON in a small envelope, checked
// on load so a damaged or foreign file gives a clear message.

import { DEFAULT_KEY } from "../model/scales";
import { CHORD_TYPES, toDegreeChord } from "../model/chords";
import { keyAt } from "../model/keys";
import { SCALES } from "../model/scales";
import { normalizeMeterMap, normalizeTempoMap } from "../model/time";
import { MASTER_PARAMS, normalizePoints, PARAM_ORDER, paramsFor } from "../model/automation";
import { ECHO_DEFAULT, ECHO_LIMITS, MASTER_ID, MAX_BUSES, type Bus, MAX_TRANSPOSE, PPQ, type AutoParam, type Automation, type ChordPart, type ChordRhythm, type Clip, type Master, type Note, type Pattern, type Project, type ProjectView, type Section, type SectionEnd, type Track } from "../model/types";
import { cleanDrumRows } from "../model/drumKit";
import { splitRepeats } from "../model/clips";
import { dropDeadSources, MAX_SONGS, singleSongDocument } from "../model/songs";
import { newId, type LoopsDocument, type Song } from "../model/types";
import { liveMappings, readMappings, readParameters } from "../model/parameters";
import { liveSignals, readSignals } from "../model/signals";
import { addTrack } from "../model/actions";
import { msg, t } from "../i18n";

/**
 * Each bump means an older Loops would play the file wrong, so it refuses it.
 * 2: clips can be transposed and muted. 3: tracks can have automation lanes.
 * 4: automation segments can curve. 5: loops have a key, and their notes follow key changes.
 * 6: the master has low-pass and high-pass filter lanes.
 * 7: a project holds several songs, and loops can link to their source in another.
 */
export const FILE_FORMAT = 7;
// The app's name in saved files. It stays "Loops" through the rename to Crusty Loops,
// so files open in older versions and back.
const APP = "Loops";
/** Projects saved before the app was renamed. */
const OLD_APP_NAMES = ["17t Looper"];

export class ProjectFileError extends Error {}

/** The document as saved: each song is its Project's fields with its own id and name. */
export function documentData(doc: LoopsDocument) {
  const parameters = doc.parameters ?? [];
  const songs = doc.songs.map((s) => {
    // Mappings of a removed parameter or track do nothing: leave them out.
    const paramMappings = liveMappings(s.project, parameters);
    const { paramMappings: _all, ...rest } = s.project;
    return { ...rest, ...(paramMappings.length ? { paramMappings } : {}), id: s.id, name: s.name };
  });
  const signals = liveSignals(doc);
  return {
    app: APP,
    format: FILE_FORMAT,
    project: { songs, activeSong: doc.activeSongId, ...(parameters.length ? { parameters } : {}), ...(signals.length ? { signals } : {}) },
  };
}

/** The document as the text of a single file. */
export const serializeDocument = (doc: LoopsDocument): string => JSON.stringify(documentData(doc), null, 1);

/** A single song as a one-song file. */
export const serializeProject = (project: Project): string => serializeDocument(singleSongDocument(project));

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const bool = (v: unknown) => v === true;
/** Only `#rrggbb`: colours end up in CSS and canvas styles, so nothing else gets through. */
const color = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The song a file was left on (the only one, before format 7). */
export function parseProject(text: string, fallbackName = t("Untitled")): Project {
  const doc = parseDocument(text, fallbackName);
  return doc.songs.find((s) => s.id === doc.activeSongId)!.project;
}

/** Read and check a .loops file: all its songs. Files from before format 7 hold one. */
export function parseDocument(text: string, fallbackName = t("Untitled")): LoopsDocument {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProjectFileError(t("This file isn't a Crusty Loops project (it isn't valid JSON)."));
  }
  return readDocumentData(data, fallbackName);
}

/** Check a document's parsed contents, whether from one file or a package (projectPackage.ts). */
export function readDocumentData(data: unknown, fallbackName: string): LoopsDocument {
  if (!isObj(data) || (data.app !== APP && !OLD_APP_NAMES.includes(data.app as string)) || !isObj(data.project)) {
    throw new ProjectFileError(t("This file isn't a Crusty Loops project."));
  }
  const format = num(data.format, 0);
  if (format > FILE_FORMAT) {
    throw new ProjectFileError(t("This project was saved by a newer version of Crusty Loops."));
  }
  if (format < 7) {
    const project = migrate(data.project, fallbackName);
    return dropDeadSources(singleSongDocument(project, project.name));
  }
  const raw = data.project;
  const songs: Song[] = [];
  const ids = new Set<string>();
  for (const s of arr(raw.songs).filter(isObj).slice(0, MAX_SONGS)) {
    // Ids must be unique: a link to a song names it by id.
    const id = typeof s.id === "string" && s.id.length <= 100 && !ids.has(s.id) ? s.id : newId("song");
    ids.add(id);
    const name = str(s.name, "").trim().slice(0, 60) || t("Song {n}", { n: songs.length + 1 });
    songs.push({ id, name, project: { ...migrate(s, fallbackName), name } });
  }
  if (!songs.length) throw new ProjectFileError(t("This project has no songs."));
  const active = typeof raw.activeSong === "string" && ids.has(raw.activeSong) ? raw.activeSong : songs[0].id;
  const parameters = readParameters(raw.parameters);
  for (const s of songs) {
    const kept = liveMappings(s.project, parameters);
    if (kept.length) s.project.paramMappings = kept;
    else delete s.project.paramMappings;
  }
  const signals = liveSignals({ songs, parameters, signals: readSignals(raw.signals) });
  return dropDeadSources({ songs, activeSongId: active, ...(parameters.length ? { parameters } : {}), ...(signals.length ? { signals } : {}) });
}

/** A loop's link to the loop it was copied from, in another song. */
function readSource(v: unknown): Pattern["source"] {
  if (!isObj(v)) return undefined;
  const ok = (x: unknown) => typeof x === "string" && x.length > 0 && x.length <= 100;
  return ok(v.songId) && ok(v.patternId) && ok(v.hash) ? { songId: v.songId as string, patternId: v.patternId as string, hash: v.hash as string } : undefined;
}

/** Most points kept per lane: far more than anyone draws, small enough to stay quick. */
const MAX_POINTS = 10_000;

/** A loop's key: a pitch class and a scale we know (unknown scales would read as major). */
function readKey(v: unknown): Pattern["key"] {
  if (!isObj(v) || typeof v.scale !== "string" || !Object.prototype.hasOwnProperty.call(SCALES, v.scale)) return undefined;
  const root = num(v.root, -1, -1, 11);
  return Number.isInteger(root) && root >= 0 ? { root, scale: v.scale } : undefined;
}

/** Automation lanes for `params` (a track's, or the master's), cleaned up; undefined when there are none. */
function readAutomation(v: unknown, params: AutoParam[]): Automation | undefined {
  if (!isObj(v)) return undefined;
  const out: Automation = {};
  for (const param of params) {
    const points = normalizePoints(
      arr(v[param])
        .filter(isObj)
        .slice(0, MAX_POINTS)
        .map((pt) => ({ tick: num(pt.tick, NaN, 0), value: num(pt.value, NaN, 0, 1), step: bool(pt.step), curve: num(pt.curve, 0, -1, 1) })),
    );
    if (points.length) out[param] = points;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Validate field by field, dropping anything unusable. */
function migrate(p: Record<string, unknown>, fallbackName: string): Project {
  const ppq = num(p.ppq, PPQ, 24, 15360);
  const tracks: Track[] = arr(p.tracks)
    .filter(isObj)
    .filter((t) => typeof t.id === "string")
    .map((t) => {
      const track: Track = {
        id: t.id as string,
        name: str(t.name, msg("Track")),
        color: color(t.color, "#38b8a8"),
        program: Math.round(num(t.program, 0, 0, 127)),
        isDrum: bool(t.isDrum),
        volume: num(t.volume, 0.8, 0, 1),
        pan: num(t.pan, 0, -1, 1),
        mute: bool(t.mute),
        solo: bool(t.solo),
        // Projects from before the effect sends used the synth's default reverb.
        reverb: num(t.reverb, 40 / 127, 0, 1),
        chorus: num(t.chorus, 0, 0, 1),
      };
      const automation = readAutomation(t.automation, PARAM_ORDER);
      if (automation) track.automation = automation;
      if (typeof t.busId === "string") track.busId = t.busId;
      return track;
    });
  const trackIds = new Set(tracks.map((t) => t.id));
  const buses = readBuses(p.buses);
  const busIds = new Set(buses.map((b) => b.id));
  // A track's bus must be there, and drum tracks (one shared channel) share the first one's.
  const drumBus = tracks.find((t) => t.isDrum)?.busId;
  for (const t of tracks) {
    const busId = t.isDrum ? drumBus : t.busId;
    if (busId && busIds.has(busId)) t.busId = busId;
    else delete t.busId;
  }

  const patterns: Record<string, Pattern> = {};
  /** Chords saved by root and type (before chords were scale degrees): made degrees once the keys are read. */
  const byNotes: { part: ChordPart; patternId: string; root: number; typeId: string }[] = [];
  const chordTypeId = (v: unknown) => (CHORD_TYPES.some((t) => t.id === v) ? (v as string) : "maj");
  for (const [id, raw] of Object.entries(isObj(p.patterns) ? p.patterns : {})) {
    // Assigning "__proto__" would replace the object's prototype, not add a pattern.
    if (!isObj(raw) || id === "__proto__") continue;
    const notes: Note[] = arr(raw.notes)
      .filter(isObj)
      .filter((n) => typeof n.id === "string")
      .map((n) => ({
        id: n.id as string,
        pitch: Math.round(num(n.pitch, 60, 0, 127)),
        startTick: Math.round(num(n.startTick, 0, 0)),
        durationTicks: Math.round(num(n.durationTicks, ppq / 4, 1)),
        velocity: Math.round(num(n.velocity, 100, 1, 127)),
      }));
    const chords: ChordPart[] = arr(raw.chords)
      .filter(isObj)
      .filter((c) => typeof c.id === "string")
      .map((c) => {
        const part: ChordPart = {
          id: c.id as string,
          startTick: Math.round(num(c.startTick, 0, 0)),
          lengthTicks: Math.round(num(c.lengthTicks, ppq * 4, 10)),
          degree: Math.round(num(c.degree, 0, 0, 6)),
          shift: Math.round(num(c.shift, 0, -1, 1)),
          quality: c.quality == null ? null : chordTypeId(c.quality),
          seventh: bool(c.seventh),
          inversion: Math.round(num(c.inversion, 0, 0, 6)),
          octave: Math.round(num(c.octave, 4, 0, 8)),
        };
        if (typeof c.degree !== "number") byNotes.push({ part, patternId: id, root: Math.round(num(c.root, 0, 0, 11)), typeId: chordTypeId(c.typeId) });
        return part;
      });
    const rr = isObj(raw.chordRhythm) ? raw.chordRhythm : null;
    const chordRhythm: ChordRhythm | undefined = rr
      ? {
          hits: arr(rr.hits)
            .filter(isObj)
            .map((h) => ({ tick: Math.round(num(h.tick, 0, 0)), velocity: Math.round(num(h.velocity, 100, 1, 127)) })),
          style: rr.style === "arp" ? "arp" : "block",
          arpPattern: (["up", "down", "upDown", "downUp"] as const).find((x) => x === rr.arpPattern) ?? "up",
          arpRange: Math.round(num(rr.arpRange, 1, 1, 3)),
        }
      : undefined;
    patterns[id] = { id, name: str(raw.name, msg("Loop")), lengthTicks: Math.round(num(raw.lengthTicks, ppq * 4, 1)), notes };
    const loopKey = readKey(raw.key);
    if (loopKey) patterns[id].key = loopKey;
    if (chords.length) patterns[id].chords = chords;
    if (chordRhythm) patterns[id].chordRhythm = chordRhythm;
    const source = readSource(raw.source);
    if (source) patterns[id].source = source;
  }

  const readClips: Clip[] = arr(p.clips)
    .filter(isObj)
    .filter((c) => typeof c.id === "string" && trackIds.has(c.trackId as string) && typeof c.patternId === "string" && Object.prototype.hasOwnProperty.call(patterns, c.patternId))
    .map((c) => {
      const clip: Clip = {
        id: c.id as string,
        trackId: c.trackId as string,
        patternId: c.patternId as string,
        startTick: Math.round(num(c.startTick, 0, 0)),
        lengthTicks: Math.round(num(c.lengthTicks, ppq * 4, 1)),
        offsetTicks: Math.round(num(c.offsetTicks, 0, 0)),
      };
      const transpose = Math.round(num(c.transpose, 0, -MAX_TRANSPOSE, MAX_TRANSPOSE));
      if (transpose) clip.transpose = transpose;
      if (bool(c.muted)) clip.muted = true;
      return clip;
    });
  const clips = splitRepeats(readClips, patterns);

  const tempoMap = arr(p.tempoMap)
    .filter(isObj)
    .map((t) => ({ tick: Math.round(num(t.tick, 0, 0)), bpm: num(t.bpm, 120, 10, 400) }));
  const meterMap = arr(p.meterMap)
    .filter(isObj)
    .map((m) => ({ bar: Math.round(num(m.bar, 0, 0)), num: Math.round(num(m.num, 4, 1, 32)), den: [1, 2, 4, 8, 16, 32].includes(m.den as number) ? (m.den as number) : 4 }));

  const lr = isObj(p.loopRegion) ? p.loopRegion : null;
  const key = isObj(p.key) ? { root: Math.round(num(p.key.root, 0, 0, 11)), scale: str(p.key.scale, "major") } : null;

  const keyChanges = arr(p.keyChanges)
    .filter(isObj)
    .map((c) => ({ tick: Math.round(num(c.tick, 0, 0)), root: Math.round(num(c.root, 0, 0, 11)), scale: str(c.scale, "major") }))
    .filter((c) => c.tick > 0)
    .sort((a, b) => a.tick - b.tick);
  // Older chords become degrees of the key where their loop first plays.
  for (const { part, patternId, root, typeId } of byNotes) {
    const first = clips.filter((c) => c.patternId === patternId).reduce((m, c) => Math.min(m, c.startTick), Infinity);
    const at = (Number.isFinite(first) ? first : 0) + part.startTick;
    Object.assign(part, toDegreeChord(keyAt({ key, keyChanges }, at), root, typeId));
  }

  const sections = arr(p.sections)
    .filter(isObj)
    .filter((s) => typeof s.id === "string")
    .map((s): Section => ({ id: s.id as string, tick: Math.round(num(s.tick, 0, 0)), name: str(s.name, msg("Section")).slice(0, 40), ...readSectionEnd(s.end) }))
    .sort((a, b) => a.tick - b.tick)
    .filter((s, i, all) => i === 0 || s.tick !== all[i - 1].tick);
  const paramMappings = readMappings(p.paramMappings, new Set(tracks.map((t) => t.id)), busIds);

  // An end may only go to a section that's still there; going to itself is looping.
  const ids = new Set(sections.map((s) => s.id));
  for (const s of sections) {
    if (s.end?.kind !== "goTo") continue;
    if (s.end.sectionId === s.id) s.end = { kind: "loop" };
    else if (!ids.has(s.end.sectionId)) delete s.end;
  }

  return {
    version: 1,
    ppq,
    name: str(p.name, fallbackName),
    tempoMap: normalizeTempoMap(tempoMap.length ? tempoMap : [{ tick: 0, bpm: 120 }]),
    meterMap: normalizeMeterMap(meterMap.length ? meterMap : [{ bar: 0, num: 4, den: 4 }]),
    master: readMaster(p.master),
    tracks,
    ...(buses.length ? { buses } : {}),
    patterns,
    clips,
    loopRegion: lr ? { startTick: Math.round(num(lr.startTick, 0, 0)), endTick: Math.round(num(lr.endTick, 0, 0)), enabled: bool(lr.enabled) } : null,
    key,
    keyChanges,
    sections,
    ...(paramMappings ? { paramMappings } : {}),
    ...readStinger(p),
    ...readView(p.view, tracks, buses),
    ...readDrumSounds(p.drumSounds),
  };
}

/** The master volume, its filter and echo lanes if it has any, and the echo's timing if set. */
function readMaster(v: unknown, volume = 0.8): Master {
  const raw = isObj(v) ? v : {};
  const master: Master = { volume: num(raw.volume, volume, 0, 1) };
  const automation = readAutomation(raw.automation, MASTER_PARAMS);
  if (automation) master.automation = automation;
  if (isObj(raw.echo)) {
    master.echo = {
      quarters: num(raw.echo.quarters, ECHO_DEFAULT.quarters, ECHO_LIMITS.minQuarters, ECHO_LIMITS.maxQuarters),
      feedback: num(raw.echo.feedback, ECHO_DEFAULT.feedback, 0, ECHO_LIMITS.maxFeedback),
    };
  }
  return master;
}

/** The song's buses: at most MAX_BUSES, unique ids, each read like the master (at full volume by default). */
function readBuses(v: unknown): Bus[] {
  const out: Bus[] = [];
  for (const b of arr(v).filter(isObj)) {
    if (out.length >= MAX_BUSES || typeof b.id !== "string" || !b.id || b.id === MASTER_ID || out.some((x) => x.id === b.id)) continue;
    out.push({ id: b.id, name: str(b.name, t("Bus {n}", { n: out.length + 1 })).slice(0, 40), ...readMaster(b, 1) });
  }
  return out;
}

/** How the song plays as a stinger: its hit point and whose tempo. */
function readStinger(p: Record<string, unknown>): Pick<Project, "hitTick" | "keepsTempo"> {
  const hitTick = Math.round(num(p.hitTick, 0, 0));
  return { ...(hitTick > 0 ? { hitTick } : {}), ...(p.keepsTempo === true ? { keepsTempo: true } : {}) };
}

/** The song's drum sounds, if it chose its own. */
function readDrumSounds(v: unknown): Pick<Project, "drumSounds"> {
  const sounds = cleanDrumRows(v);
  return sounds ? { drumSounds: sounds } : {};
}

/** How the project was left on screen: the lanes each track shows (known tracks and parameters only, once each), and the follow toggle. */
function readView(v: unknown, tracks: Track[], buses: Bus[]): Pick<Project, "view"> {
  if (!isObj(v)) return {};
  const view: ProjectView = {};
  const raw = isObj(v.lanes) ? v.lanes : null;
  if (raw) {
    const lanes: Record<string, AutoParam[]> = {};
    const keep = (id: string, params: AutoParam[]) => {
      const shown = arr(raw[id]).filter((p): p is AutoParam => typeof p === "string" && params.includes(p as AutoParam));
      const unique = [...new Set(shown)];
      if (unique.length) lanes[id] = unique;
    };
    for (const t of tracks) keep(t.id, paramsFor(t));
    keep(MASTER_ID, MASTER_PARAMS);
    for (const b of buses) keep(b.id, MASTER_PARAMS);
    if (Object.keys(lanes).length) view.lanes = lanes;
  }
  // Only "off" is worth keeping: on is the default.
  if (v.automationFollows === false) view.automationFollows = false;
  return Object.keys(view).length ? { view } : {};
}

/** A section's end from a file: loop, or go to a section (checked once all are read). */
function readSectionEnd(v: unknown): { end?: SectionEnd } {
  if (!isObj(v)) return {};
  if (v.kind === "loop") return { end: { kind: "loop" } };
  if (v.kind === "goTo" && typeof v.sectionId === "string" && v.sectionId.length <= 100) return { end: { kind: "goTo", sectionId: v.sectionId } };
  return {};
}

/** What File → New makes, and the app opens with: one instrument track, ready for a loop. */
export function newProject(name = t("Untitled")): Project {
  const p = emptyProject(name);
  p.key = { ...DEFAULT_KEY };
  addTrack(p, { isDrum: false });
  return p;
}

/** A fresh, empty project. */
export function emptyProject(name = t("Untitled")): Project {
  return {
    version: 1,
    ppq: PPQ,
    name,
    tempoMap: [{ tick: 0, bpm: 120 }],
    meterMap: [{ bar: 0, num: 4, den: 4 }],
    master: { volume: 0.8 },
    tracks: [],
    patterns: {},
    clips: [],
    loopRegion: null,
    key: null,
    keyChanges: [],
    sections: [],
  };
}
