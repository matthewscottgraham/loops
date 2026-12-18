// Bringing tracks and loops over from another Loops project (File → Import
// from Project…). Everything comes in as a copy: editing it never touches the
// other file. A loop keeps its key, so its notes keep their scale degrees and
// follow this song's keys, as loops moved between keys always do.
//
// A copied track brings its instrument, mix and effects; with its clips, also
// its clips at the same places, the loops they play and its automation. A
// loop on its own goes onto a chosen track (or a new one set up like the
// track it came from), from the playhead or after the clips already there,
// so nothing in this song is overwritten. Loops only exist while a clip
// plays them, so an imported loop is always placed somewhere.

import { canAddMelodic, nextColor, uniqueName } from "./actions";
import { loopHash } from "./songs";
import { barToTick, tickToBar } from "./time";
import { newId, type Automation, type Pattern, type Project, type Track } from "./types";
import { t } from "../i18n";

export interface SourceLoop {
  id: string;
  name: string;
  lengthTicks: number;
  isDrum: boolean;
  /** Clips that play it in the other project. */
  uses: number;
}

export interface SourceTrack {
  id: string;
  name: string;
  isDrum: boolean;
  program: number;
  color: string;
  clips: number;
  /** Loops this track plays first (a loop on several tracks is listed under the first). */
  loops: SourceLoop[];
}

/** The other project's tracks, each with the loops it plays, in track order. */
export function describeSource(src: Project): SourceTrack[] {
  const listed = new Set<string>();
  const byStart = [...src.clips].sort((a, b) => a.startTick - b.startTick);
  return src.tracks.map((t) => {
    const clips = byStart.filter((c) => c.trackId === t.id);
    const loops: SourceLoop[] = [];
    for (const c of clips) {
      const pattern = src.patterns[c.patternId];
      if (!pattern || listed.has(pattern.id)) continue;
      listed.add(pattern.id);
      loops.push({ id: pattern.id, name: pattern.name, lengthTicks: pattern.lengthTicks, isDrum: t.isDrum, uses: src.clips.filter((x) => x.patternId === pattern.id).length });
    }
    return { id: t.id, name: t.name, isDrum: t.isDrum, program: t.program, color: t.color, clips: clips.length, loops };
  });
}

export interface ImportPlan {
  /** Other-project track ids to copy. */
  tracks: string[];
  /** Copied tracks bring their clips (with the loops they play) and automation. */
  withClips: boolean;
  /** Other-project loop ids to place on their own. */
  loops: string[];
  /** This project's track for those loops; null puts each on a new track set up like the one it came from. */
  target: string | null;
  /** Where placing loops starts (moved on past any clips already on the track). */
  at: number;
  /** The source is this song of the same project: copied loops link back to it, for Update from source. */
  linkSongId?: string;
}

export interface ImportOutcome {
  tracks: number;
  loops: number;
  /** What couldn't come over, for telling the user. */
  skipped: string[];
}

/** Whether a loop from a drum (or pitched) track can go on `target`: drum loops only on drum tracks, and the reverse. */
export const fitsTrack = (loop: SourceLoop, target: Track) => loop.isDrum === target.isDrum;

/**
 * Copy what `plan` picks from `src` into `p` (an Immer draft). Ticks are
 * rescaled if the projects' resolutions differ.
 */
export function importFromProject(p: Project, src: Project, plan: ImportPlan): ImportOutcome {
  const scale = p.ppq / src.ppq;
  const sc = (t: number) => Math.max(0, Math.round(t * scale));
  const outcome: ImportOutcome = { tracks: 0, loops: 0, skipped: [] };
  const patternCopies = new Map<string, string>();
  /** Other-project track id → the track made for it here. */
  const trackCopies = new Map<string, string>();

  const copyPattern = (id: string): string | null => {
    const known = patternCopies.get(id);
    if (known) return known;
    const from = src.patterns[id];
    if (!from) return null;
    const copy: Pattern = {
      ...structuredClone(from),
      id: newId("pat"),
      name: uniqueLoopName(p, from.name),
      lengthTicks: Math.max(1, sc(from.lengthTicks)),
      notes: from.notes.map((n) => ({ ...n, id: newId("n"), startTick: sc(n.startTick), durationTicks: Math.max(1, sc(n.durationTicks)) })),
    };
    if (from.chords) copy.chords = from.chords.map((c) => ({ ...c, id: newId("chord"), startTick: sc(c.startTick), lengthTicks: Math.max(1, sc(c.lengthTicks)) }));
    if (from.chordRhythm) copy.chordRhythm = { ...from.chordRhythm, hits: from.chordRhythm.hits.map((h) => ({ ...h, tick: sc(h.tick) })) };
    // A link only means something inside one project.
    delete copy.source;
    if (plan.linkSongId) copy.source = { songId: plan.linkSongId, patternId: from.id, hash: loopHash(from, src.ppq) };
    p.patterns[copy.id] = copy;
    patternCopies.set(id, copy.id);
    return copy.id;
  };

  /** A track here set up like `from` (instrument, mix, effects); automation only when asked. Null when no channel is free. */
  const makeTrack = (from: Track, automation: boolean): Track | null => {
    if (!from.isDrum && !canAddMelodic(p)) {
      outcome.skipped.push(t("{track}: there's no room for another instrument track.", { track: from.name }));
      return null;
    }
    const used = new Set(p.tracks.map((t) => t.color));
    const track: Track = {
      ...structuredClone(from),
      id: newId("trk"),
      name: uniqueName(p, from.name),
      color: used.has(from.color) ? nextColor(p) : from.color,
      mute: false,
      solo: false,
    };
    delete track.automation;
    if (automation && from.automation) track.automation = scaleAutomation(from.automation, sc);
    p.tracks.push(track);
    trackCopies.set(from.id, track.id);
    return track;
  };

  for (const from of src.tracks.filter((t) => plan.tracks.includes(t.id))) {
    const track = makeTrack(from, plan.withClips);
    if (!track) continue;
    outcome.tracks++;
    if (!plan.withClips) continue;
    for (const c of src.clips.filter((x) => x.trackId === from.id)) {
      const patternId = copyPattern(c.patternId);
      if (!patternId) continue;
      p.clips.push({ ...c, id: newId("clip"), trackId: track.id, patternId, startTick: sc(c.startTick), lengthTicks: Math.max(1, sc(c.lengthTicks)), offsetTicks: sc(c.offsetTicks) });
    }
  }

  const sources = describeSource(src);
  const target = plan.target ? p.tracks.find((t) => t.id === plan.target) : undefined;
  if (plan.target && !target) {
    if (plan.loops.length) outcome.skipped.push(t("The track chosen for the loops isn't there any more."));
    return outcome;
  }
  /** Where the next loop goes on each track here. */
  const next = new Map<string, number>();
  const startOn = (trackId: string) => {
    const known = next.get(trackId);
    if (known !== undefined) return known;
    const end = p.clips.filter((c) => c.trackId === trackId).reduce((m, c) => Math.max(m, c.startTick + c.lengthTicks), 0);
    return ceilToBar(p, Math.max(plan.at, end));
  };

  for (const st of sources) {
    for (const loop of st.loops.filter((l) => plan.loops.includes(l.id))) {
      let home: Track | undefined = target;
      if (target && !fitsTrack(loop, target)) {
        outcome.skipped.push(loop.isDrum ? t("{loop}: drum loops only go on drum tracks.", { loop: loop.name }) : t("{loop}: only drum loops go on a drum track.", { loop: loop.name }));
        continue;
      }
      if (!home) {
        const made = trackCopies.get(st.id);
        home = made ? p.tracks.find((t) => t.id === made) : undefined;
        if (!home) {
          const from = src.tracks.find((t) => t.id === st.id)!;
          home = makeTrack(from, false) ?? undefined;
          if (!home) continue;
        }
      }
      const patternId = copyPattern(loop.id);
      if (!patternId) continue;
      const length = p.patterns[patternId].lengthTicks;
      const start = startOn(home.id);
      p.clips.push({ id: newId("clip"), trackId: home.id, patternId, startTick: start, lengthTicks: length, offsetTicks: 0 });
      next.set(home.id, ceilToBar(p, start + length));
      outcome.loops++;
    }
  }
  return outcome;
}

/** The first bar line at or after `tick`. */
function ceilToBar(p: Project, tick: number): number {
  const bar = tickToBar(p.ppq, p.meterMap, tick);
  const at = barToTick(p.ppq, p.meterMap, bar);
  return at >= tick ? at : barToTick(p.ppq, p.meterMap, bar + 1);
}

function uniqueLoopName(p: Project, base: string): string {
  const names = new Set(Object.values(p.patterns).map((x) => x.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

function scaleAutomation(a: Automation, sc: (t: number) => number): Automation {
  const out: Automation = {};
  for (const [param, points] of Object.entries(a) as [keyof Automation, Automation[keyof Automation]][]) {
    if (points?.length) out[param] = points.map((pt) => ({ ...pt, tick: sc(pt.tick) }));
  }
  return out;
}
