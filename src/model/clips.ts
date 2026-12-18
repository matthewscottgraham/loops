// Clip edit recipes (pure functions on an Immer draft of the project).
//
// Clips on a track never overlap: whenever clips are placed, whatever they
// land on is trimmed, split or removed ("overwrite", as in most DAWs).

import { clearSpan, laySpan, liftSpan, mergeSpans, type LiftedSpan } from "./automation";
import { clipNotes } from "./compile";
import { keyAt } from "./keys";
import { MIN_NOTE_TICKS } from "./notes";
import { MAX_TRANSPOSE, newId, type AutoParam, type Clip, type Pattern, type Project } from "./types";
import { t } from "../i18n";

const clipEnd = (c: Clip) => c.startTick + c.lengthTicks;

/** Whether clip moves, copies and pastes take the automation under them. */
export const automationFollows = (p: Project) => p.view?.automationFollows !== false;

/** Automation lifted from under some clips, by track, with each span's start. */
type LiftedAutomation = { trackId: string; start: number; lifted: LiftedSpan }[];

/** Lift the automation under `clips` (touching clips on a track make one span). */
function liftUnder(p: Project, clips: Clip[]): LiftedAutomation {
  const out: LiftedAutomation = [];
  for (const t of p.tracks) {
    const spans = mergeSpans(clips.filter((c) => c.trackId === t.id).map((c) => ({ start: c.startTick, end: clipEnd(c) })));
    for (const s of spans) {
      const lifted = liftSpan(t, s);
      if (lifted) out.push({ trackId: t.id, start: s.start, lifted });
    }
  }
  return out;
}

/**
 * Carry the automation under `clips` (as they were) by `dTick` and
 * `dTrack`; `keep` leaves the source as it is (a copy). Everything is lifted
 * before anything is laid down, so a move onto its own old place works.
 */
function carryAutomation(p: Project, clips: Clip[], dTick: number, dTrack: number, keep: boolean) {
  if (!automationFollows(p)) return;
  const lifted = liftUnder(p, clips);
  if (!keep) {
    for (const l of lifted) {
      const t = p.tracks.find((x) => x.id === l.trackId);
      if (t) clearSpan(t, { start: l.start, end: l.start + l.lifted.length }, Object.keys(l.lifted.lanes) as AutoParam[]);
    }
  }
  for (const l of lifted) {
    const t = p.tracks.find((x) => x.id === shiftTrack(p, l.trackId, dTrack));
    if (t) laySpan(t, l.lifted, l.start + dTick);
  }
}

const mod = (a: number, n: number) => (n > 0 ? ((a % n) + n) % n : 0);

function normaliseOffset(p: Project, c: Clip) {
  const pat = p.patterns[c.patternId];
  if (pat) c.offsetTicks = mod(c.offsetTicks, pat.lengthTicks);
}

const isDrumClip = (p: Project, c: Clip) => p.tracks.find((t) => t.id === c.trackId)?.isDrum ?? false;

/**
 * Move each clip (not on a drum track) by `semitones` from where it is,
 * within ±MAX_TRANSPOSE; `null` puts them back to 0. Returns true if any changed.
 */
export function transposeClips(p: Project, ids: string[], semitones: number | null): boolean {
  let changed = false;
  for (const c of p.clips) {
    if (!ids.includes(c.id) || isDrumClip(p, c)) continue;
    const now = c.transpose ?? 0;
    const next = semitones === null ? 0 : Math.max(-MAX_TRANSPOSE, Math.min(MAX_TRANSPOSE, now + Math.round(semitones)));
    if (next === now) continue;
    if (next) c.transpose = next;
    else delete c.transpose;
    changed = true;
  }
  return changed;
}

/** "+5", "−12" (a real minus sign), or "0". */
export const formatTranspose = (semitones: number) => (semitones > 0 ? `+${semitones}` : semitones < 0 ? `−${-semitones}` : "0");

/** Mute the clips if any of them plays; otherwise unmute them all. */
export function toggleClipsMuted(p: Project, ids: string[]) {
  const sel = p.clips.filter((c) => ids.includes(c.id));
  const mute = sel.some((c) => !c.muted);
  for (const c of sel) {
    if (mute) c.muted = true;
    else delete c.muted;
  }
}

/** Remove patterns that no clip uses. */
export function prunePatterns(p: Project) {
  const used = new Set(p.clips.map((c) => c.patternId));
  for (const id of Object.keys(p.patterns)) if (!used.has(id)) delete p.patterns[id];
}

function nextLoopName(p: Project): string {
  const names = new Set(Object.values(p.patterns).map((x) => x.name));
  for (let i = 1; ; i++) if (!names.has(t("Loop {n}", { n: i }))) return t("Loop {n}", { n: i });
}

/**
 * Make room for `keepIds`: any other clip on the same track that overlaps
 * one of them is trimmed, split in two, or removed.
 */
export function resolveOverlaps(p: Project, keepIds: Iterable<string>) {
  const keep = new Set(keepIds);
  for (const k of p.clips.filter((c) => keep.has(c.id))) {
    const ks = k.startTick;
    const ke = clipEnd(k);
    const out: Clip[] = [];
    for (const c of p.clips) {
      if (keep.has(c.id) || c.trackId !== k.trackId || c.startTick >= ke || clipEnd(c) <= ks) {
        out.push(c);
        continue;
      }
      const cs = c.startTick;
      const ce = clipEnd(c);
      if (cs >= ks && ce <= ke) continue; // fully covered: removed
      if (cs < ks && ce > ke) {
        // k sits inside c: split c around it.
        const tail: Clip = { ...c, id: newId("clip"), startTick: ke, lengthTicks: ce - ke, offsetTicks: c.offsetTicks + (ke - cs) };
        normaliseOffset(p, tail);
        c.lengthTicks = ks - cs;
        out.push(c, tail);
      } else if (cs < ks) {
        c.lengthTicks = ks - cs; // overlaps k's start: trim c's end
        out.push(c);
      } else {
        const d = ke - cs; // overlaps k's end: trim c's start
        c.startTick = ke;
        c.lengthTicks -= d;
        c.offsetTicks += d;
        normaliseOffset(p, c);
        out.push(c);
      }
    }
    p.clips = out;
  }
  prunePatterns(p);
}

/** New empty loop on a track. Returns the clip id. */
export function createClip(p: Project, trackId: string, startTick: number, lengthTicks: number, ids: { clip?: string; pattern?: string } = {}): string {
  const pattern: Pattern = { id: ids.pattern ?? newId("pat"), name: nextLoopName(p), lengthTicks, notes: [] };
  const clip: Clip = { id: ids.clip ?? newId("clip"), trackId, patternId: pattern.id, startTick: Math.max(0, startTick), lengthTicks, offsetTicks: 0 };
  p.patterns[pattern.id] = pattern;
  p.clips.push(clip);
  resolveOverlaps(p, [clip.id]);
  return clip.id;
}

export function deleteClips(p: Project, ids: Iterable<string>) {
  const del = new Set(ids);
  p.clips = p.clips.filter((c) => !del.has(c.id));
  prunePatterns(p);
}

/** Shift a track index by `delta`, clamped to existing tracks. */
function shiftTrack(p: Project, trackId: string, delta: number): string {
  const i = p.tracks.findIndex((t) => t.id === trackId);
  const j = Math.max(0, Math.min(p.tracks.length - 1, i + delta));
  return p.tracks[j]?.id ?? trackId;
}

/** Clamp a move so no clip starts before 0 or leaves the track list. */
export function clampMove(p: Project, ids: string[], deltaTick: number, deltaTrack: number) {
  const sel = p.clips.filter((c) => ids.includes(c.id));
  if (!sel.length) return { deltaTick: 0, deltaTrack: 0 };
  const minStart = Math.min(...sel.map((c) => c.startTick));
  const idx = sel.map((c) => p.tracks.findIndex((t) => t.id === c.trackId));
  const lo = -Math.min(...idx);
  const hi = p.tracks.length - 1 - Math.max(...idx);
  return { deltaTick: Math.max(deltaTick, -minStart), deltaTrack: Math.max(lo, Math.min(hi, deltaTrack)) };
}

export function moveClips(p: Project, ids: string[], deltaTick: number, deltaTrack: number) {
  const d = clampMove(p, ids, deltaTick, deltaTrack);
  if (d.deltaTick === 0 && d.deltaTrack === 0) return;
  carryAutomation(p, p.clips.filter((c) => ids.includes(c.id)).map((c) => ({ ...c })), d.deltaTick, d.deltaTrack, false);
  for (const c of p.clips) {
    if (!ids.includes(c.id)) continue;
    c.startTick += d.deltaTick;
    c.trackId = shiftTrack(p, c.trackId, d.deltaTrack);
  }
  resolveOverlaps(p, ids);
}

/** Linked copies of `ids`, offset by the deltas. Returns the new clip ids. */
export function copyClips(p: Project, ids: string[], deltaTick: number, deltaTrack: number, newIds?: string[]): string[] {
  const d = clampMove(p, ids, deltaTick, deltaTrack);
  carryAutomation(p, p.clips.filter((c) => ids.includes(c.id)).map((c) => ({ ...c })), d.deltaTick, d.deltaTrack, true);
  const created: string[] = [];
  p.clips
    .filter((c) => ids.includes(c.id))
    .forEach((c, i) => {
      const id = newIds?.[i] ?? newId("clip");
      p.clips.push({ ...c, id, startTick: c.startTick + d.deltaTick, trackId: shiftTrack(p, c.trackId, d.deltaTrack) });
      created.push(id);
    });
  resolveOverlaps(p, created);
  return created;
}

/** Linked copies placed straight after the selection. Returns the new ids. */
export function duplicateClips(p: Project, ids: string[], newIds?: string[]): string[] {
  const sel = p.clips.filter((c) => ids.includes(c.id));
  if (!sel.length) return [];
  const span = Math.max(...sel.map(clipEnd)) - Math.min(...sel.map((c) => c.startTick));
  return copyClips(p, ids, span, 0, newIds);
}

/**
 * Clips grown at their ends on `trackIds`: push the ones after along, only as
 * far as they must go, so none overlap. Their automation goes with them if it follows.
 */
function pushAlong(p: Project, trackIds: Set<string>) {
  const moves: { from: Clip; to: Clip }[] = [];
  for (const trackId of trackIds) {
    let free = 0;
    for (const c of p.clips.filter((x) => x.trackId === trackId).sort((x, y) => x.startTick - y.startTick)) {
      if (c.startTick < free) {
        const from = { ...c };
        c.startTick = free;
        moves.push({ from, to: c });
      }
      free = clipEnd(c);
    }
  }
  if (!automationFollows(p)) return;
  // Lift everything before laying anything down, as clips can land where others were.
  const carried = moves.flatMap(({ from, to }) => liftUnder(p, [from]).map((l) => ({ ...l, at: to.startTick })));
  const track = (id: string) => p.tracks.find((t) => t.id === id)!;
  for (const l of carried) clearSpan(track(l.trackId), { start: l.start, end: l.start + l.lifted.length }, Object.keys(l.lifted.lanes) as AutoParam[]);
  for (const l of carried) laySpan(track(l.trackId), l.lifted, l.at);
}

/**
 * Change a loop's length: notes past a shorter end are hidden, not deleted.
 * Clips that play to the loop's end follow it, pushing later clips along as
 * they grow; a clip that starts past the new end has nothing left to play and goes.
 */
export function setPatternLength(p: Project, patternId: string, lengthTicks: number) {
  const pat = p.patterns[patternId];
  if (!pat) return;
  const old = pat.lengthTicks;
  const len = Math.max(MIN_NOTE_TICKS, Math.round(lengthTicks));
  if (len === old) return;
  pat.lengthTicks = len;
  const linked = p.clips.filter((c) => c.patternId === patternId);
  for (const c of linked) {
    const shownTo = c.offsetTicks + c.lengthTicks;
    if (shownTo >= old || shownTo > len) c.lengthTicks = len - c.offsetTicks;
  }
  pushAlong(p, new Set(linked.map((c) => c.trackId)));
  const gone = linked.filter((c) => c.lengthTicks <= 0).map((c) => c.id);
  if (gone.length) deleteClips(p, gone);
}

/** More passes than any real song: a limit for damaged files. */
const MAX_PASSES = 4096;

/**
 * Clips from older projects could be longer than their loop and repeat it.
 * Each pass becomes a linked clip of its own, so no clip outlasts its loop.
 */
export function splitRepeats(clips: Clip[], patterns: Project["patterns"]): Clip[] {
  return clips.flatMap((c) => {
    const L = patterns[c.patternId].lengthTicks;
    const offset = mod(c.offsetTicks, L);
    const out: Clip[] = [{ ...c, offsetTicks: offset, lengthTicks: Math.min(c.lengthTicks, L - offset) }];
    for (let at = clipEnd(out[0]); out.length < MAX_PASSES && clipEnd(c) - at >= MIN_NOTE_TICKS; at += L) {
      out.push({ ...c, id: newId("clip"), startTick: at, offsetTicks: 0, lengthTicks: Math.min(L, clipEnd(c) - at) });
    }
    return out;
  });
}

/**
 * Move a clip's end to `tick`. That's the loop's end too: moving it changes
 * the loop's length, for every linked clip. A clip that stops short of the
 * loop's end shows more or less of it first. Later clips are pushed along.
 */
export function resizeClip(p: Project, id: string, tick: number, minLength: number) {
  const c = p.clips.find((c) => c.id === id);
  const pat = c && p.patterns[c.patternId];
  if (!c || !pat) return;
  const length = Math.max(minLength, Math.round(tick) - c.startTick);
  if (length === c.lengthTicks) return;
  const loopEnd = c.offsetTicks + length;
  if (c.offsetTicks + c.lengthTicks >= pat.lengthTicks || loopEnd > pat.lengthTicks) {
    c.lengthTicks = pat.lengthTicks - c.offsetTicks; // at the loop's end, so it follows
    setPatternLength(p, pat.id, loopEnd);
  } else {
    c.lengthTicks = length;
    pushAlong(p, new Set([c.trackId]));
  }
}

/** Split clips that span `tick` into two linked halves. Returns the new right-hand ids. */
export function splitClips(p: Project, ids: string[], tick: number): string[] {
  const created: string[] = [];
  for (const c of [...p.clips]) {
    if (!ids.includes(c.id) || tick <= c.startTick || tick >= clipEnd(c)) continue;
    const left = tick - c.startTick;
    const right: Clip = { ...c, id: newId("clip"), startTick: tick, lengthTicks: c.lengthTicks - left, offsetTicks: c.offsetTicks + left };
    normaliseOffset(p, right);
    c.lengthTicks = left;
    p.clips.push(right);
    created.push(right.id);
  }
  return created;
}

/** Give each clip its own copy of its loop, breaking links. */
export function makeUnique(p: Project, ids: string[]) {
  for (const c of p.clips) {
    if (!ids.includes(c.id)) continue;
    const users = p.clips.filter((o) => o.patternId === c.patternId).length;
    if (users < 2) continue;
    const src = p.patterns[c.patternId];
    const id = newId("pat");
    p.patterns[id] = {
      ...src,
      id,
      name: `${src.name} (copy)`,
      notes: src.notes.map((n) => ({ ...n })),
      chords: src.chords?.map((c) => ({ ...c })),
      chordRhythm: src.chordRhythm && { ...src.chordRhythm, hits: src.chordRhythm.hits.map((h) => ({ ...h })) },
    };
    c.patternId = id;
  }
}

export function renamePattern(p: Project, patternId: string, name: string) {
  const pat = p.patterns[patternId];
  const trimmed = name.trim();
  if (pat && trimmed) pat.name = trimmed.slice(0, 40);
}

// ── Clipboard ────────────────────────────────────────────────────────────

export interface ClipboardData {
  /** Clips relative to the first clip's start and track. */
  clips: { clip: Clip; trackOffset: number; tickOffset: number }[];
  /** Pattern snapshots, used if the original loop was deleted meanwhile. */
  patterns: Record<string, Pattern>;
  /** The automation under the clips, by the same track and tick offsets. */
  automation?: { trackOffset: number; tickOffset: number; lifted: LiftedSpan }[];
}

export function copyToClipboard(p: Project, ids: string[]): ClipboardData | null {
  const sel = p.clips.filter((c) => ids.includes(c.id));
  if (!sel.length) return null;
  const idx = (c: Clip) => p.tracks.findIndex((t) => t.id === c.trackId);
  const start = Math.min(...sel.map((c) => c.startTick));
  const topTrack = Math.min(...sel.map(idx));
  return {
    clips: sel.map((c) => ({ clip: structuredClone(c), trackOffset: idx(c) - topTrack, tickOffset: c.startTick - start })),
    patterns: Object.fromEntries(sel.map((c) => [c.patternId, structuredClone(p.patterns[c.patternId])])),
    automation: liftUnder(p, sel).map((l) => ({
      trackOffset: p.tracks.findIndex((t) => t.id === l.trackId) - topTrack,
      tickOffset: l.start - start,
      lifted: structuredClone(l.lifted),
    })),
  };
}

/** Paste as linked copies at `tick`, with the top clip on `trackId`. Returns the new ids. */
export function pasteClipboard(p: Project, data: ClipboardData, trackId: string, tick: number, newIds?: string[]): string[] {
  const base = Math.max(0, p.tracks.findIndex((t) => t.id === trackId));
  const created: string[] = [];
  data.clips.forEach(({ clip, trackOffset, tickOffset }, i) => {
    const track = p.tracks[Math.min(p.tracks.length - 1, base + trackOffset)];
    if (!track) return;
    if (!p.patterns[clip.patternId]) p.patterns[clip.patternId] = structuredClone(data.patterns[clip.patternId]);
    const id = newIds?.[i] ?? newId("clip");
    p.clips.push({ ...clip, id, trackId: track.id, startTick: Math.max(0, Math.round(tick + tickOffset)) });
    created.push(id);
  });
  if (automationFollows(p)) {
    for (const a of data.automation ?? []) {
      const track = p.tracks[Math.min(p.tracks.length - 1, base + a.trackOffset)];
      if (track) laySpan(track, a.lifted, Math.max(0, Math.round(tick + a.tickOffset)));
    }
  }
  resolveOverlaps(p, created);
  return created;
}

// ── Extract loop ─────────────────────────────────────────────────────────

/**
 * Cut the part of each clip inside [startTick, endTick) out into a loop of
 * its own (a new pattern holding just those notes, exactly that long). The
 * rest of the clip is left where it was. Returns the new clips' ids.
 */
export function extractLoop(p: Project, ids: string[], startTick: number, endTick: number, names: (pattern: Pattern) => string, newIds?: string[]): string[] {
  const created: string[] = [];
  const sources = p.clips.filter((c) => ids.includes(c.id));
  sources.forEach((c, i) => {
    const a = Math.max(startTick, c.startTick);
    const b = Math.min(endTick, clipEnd(c));
    const src = p.patterns[c.patternId];
    if (b <= a || !src) return;
    const notes = clipNotes(c, src, p, isDrumClip(p, c))
      .filter((n) => n.tick >= a && n.tick < b)
      .map((n) => ({ id: newId("n"), pitch: n.pitch, velocity: n.velocity, startTick: n.tick - a, durationTicks: Math.min(n.duration, b - n.tick) }));
    const patternId = newId("pat");
    // createClip trims or splits whatever is underneath, leaving the rest of the source in place.
    const id = createClip(p, c.trackId, a, b - a, { clip: newIds?.[i], pattern: patternId });
    const pat = p.patterns[patternId];
    pat.name = names(src);
    pat.notes = notes; // already transposed, so the new clip plays at 0
    // Written as they sounded, so in the key where the extract starts.
    const key = isDrumClip(p, c) ? null : keyAt(p, a);
    if (key) pat.key = { ...key };
    if (c.muted) p.clips.find((x) => x.id === id)!.muted = true;
    created.push(id);
  });
  return created;
}
