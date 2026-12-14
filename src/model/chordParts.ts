// A loop's chord part (the piano roll's Chords view): chords laid out in
// time, and one rhythm of hits that plays whichever chord is sounding. The
// notes are worked out when the loop plays (patternNotes), so chords stay
// chords: change one, move it or change the rhythm and the notes follow.
//
// With no hits set, each chord is held for its whole length. With hits, each
// hit plays the chord under it (all its notes, or the next arpeggio note)
// until the next hit or the chord's end.
//
// Chords are scale degrees (I, IV, vi…): each takes its notes from the key
// where it plays, so a loop follows the song's key changes.

import { arpSequence, chordPitches, resolveDegree } from "./chords";
import { keyAt, type SongKeys } from "./keys";
import { notesInKey } from "./loopKeys";
import type { Key } from "./scales";
import type { ChordPart, ChordRhythm, Note, Pattern, Project } from "./types";

/** The key at a tick of the loop. */
export type LoopKey = (patternTick: number) => Key | null;

/** Keys for a pass of the loop that starts `songTick` into the song. */
export const loopKeyAt = (p: SongKeys, songTick: number): LoopKey => (t) => keyAt(p, songTick + t);

/** A chord part's pitches where it plays. */
export function chordPartPitches(c: ChordPart, key: Key | null): number[] {
  const { root, typeId } = resolveDegree(key, c);
  return chordPitches(root, typeId, c.octave, c.inversion);
}

export const DEFAULT_RHYTHM: ChordRhythm = { hits: [], style: "block", arpPattern: "up", arpRange: 1 };

/** A short gap so a chord struck again is heard as a new hit. */
const REARTICULATE = 12;

const rhythmOf = (p: Pattern): ChordRhythm => p.chordRhythm ?? DEFAULT_RHYTHM;

/** The chord part's notes (ids `chord:…`), within the loop. */
export function chordPartNotes(p: Pattern, keyFor: LoopKey): Note[] {
  const parts = [...(p.chords ?? [])].filter((c) => c.startTick < p.lengthTicks).sort((a, b) => a.startTick - b.startTick);
  if (!parts.length) return [];
  const r = rhythmOf(p);
  const L = p.lengthTicks;
  const out: Note[] = [];
  const end = (c: ChordPart) => Math.min(c.startTick + c.lengthTicks, L);

  if (!r.hits.length) {
    for (const c of parts) {
      const pitches = chordPartPitches(c, keyFor(c.startTick));
      for (const pitch of pitches) out.push({ id: `chord:${c.id}:${pitch}`, pitch, startTick: c.startTick, durationTicks: end(c) - c.startTick, velocity: 100 });
    }
    return out;
  }

  const hits = [...r.hits].filter((h) => h.tick >= 0 && h.tick < L).sort((a, b) => a.tick - b.tick);
  const counts = new Map<string, number>();
  hits.forEach((h, i) => {
    const c = parts.find((x) => h.tick >= x.startTick && h.tick < end(x));
    if (!c) return;
    const next = hits[i + 1]?.tick ?? Infinity;
    const until = Math.min(end(c), next);
    const dur = Math.max(10, until - h.tick - (until === next ? REARTICULATE : 0));
    const pitches = chordPartPitches(c, keyFor(c.startTick));
    if (r.style === "arp") {
      const seq = arpSequence(pitches, r.arpPattern, r.arpRange);
      const k = counts.get(c.id) ?? 0;
      counts.set(c.id, k + 1);
      const pitch = seq[k % seq.length];
      out.push({ id: `chord:${c.id}:${h.tick}`, pitch, startTick: h.tick, durationTicks: dur, velocity: h.velocity });
    } else {
      for (const pitch of pitches) out.push({ id: `chord:${c.id}:${h.tick}:${pitch}`, pitch, startTick: h.tick, durationTicks: dur, velocity: h.velocity });
    }
  });
  return out;
}

/** Everything a loop plays: its own notes (in the key where each plays, unless on drums) and its chord part's. */
export function patternNotes(p: Pattern, keyFor: LoopKey, isDrum = false): Note[] {
  const own = isDrum ? p.notes : notesInKey(p, keyFor);
  return p.chords?.length ? [...own, ...chordPartNotes(p, keyFor)] : own;
}

// ── Edits (immer drafts) ───────────────────────────────────────────────────

const pat = (p: Project, id: string) => p.patterns[id];

/** Chords don't overlap: the one being placed wins, others are trimmed or removed. */
function resolve(pt: Pattern, keepId: string) {
  const keep = pt.chords!.find((c) => c.id === keepId);
  if (!keep) return;
  const ks = keep.startTick;
  const ke = keep.startTick + keep.lengthTicks;
  const out: ChordPart[] = [];
  for (const c of pt.chords!) {
    if (c.id === keepId) {
      out.push(c);
      continue;
    }
    const cs = c.startTick;
    const ce = c.startTick + c.lengthTicks;
    if (ce <= ks || cs >= ke) out.push(c);
    else if (cs < ks) {
      // Starts before: keep its head (and its tail too, if it ran past).
      out.push({ ...c, lengthTicks: ks - cs });
      if (ce > ke) out.push({ ...c, id: `${c.id}~${ke}`, startTick: ke, lengthTicks: ce - ke });
    } else if (ce > ke) out.push({ ...c, startTick: ke, lengthTicks: ce - ke });
  }
  pt.chords = out.sort((a, b) => a.startTick - b.startTick);
}

export function addChordPart(p: Project, patternId: string, part: ChordPart) {
  const pt = pat(p, patternId);
  if (!pt) return;
  pt.chords = [...(pt.chords ?? []), { ...part, startTick: Math.max(0, Math.round(part.startTick)), lengthTicks: Math.max(10, Math.round(part.lengthTicks)) }];
  resolve(pt, part.id);
}

export function updateChordPart(p: Project, patternId: string, id: string, patch: Partial<Omit<ChordPart, "id">>) {
  const pt = pat(p, patternId);
  const c = pt?.chords?.find((x) => x.id === id);
  if (!pt || !c) return;
  Object.assign(c, patch);
  c.startTick = Math.max(0, Math.round(c.startTick));
  c.lengthTicks = Math.max(10, Math.round(c.lengthTicks));
  if (patch.startTick !== undefined || patch.lengthTicks !== undefined) resolve(pt, id);
}

export function deleteChordParts(p: Project, patternId: string, ids: string[]) {
  const pt = pat(p, patternId);
  if (pt?.chords) pt.chords = pt.chords.filter((c) => !ids.includes(c.id));
}

/** Copies of chords straight after the last of them (linked to nothing). */
export function duplicateChordParts(p: Project, patternId: string, ids: string[], newIds: string[]) {
  const pt = pat(p, patternId);
  const sel = (pt?.chords ?? []).filter((c) => ids.includes(c.id));
  if (!pt || !sel.length) return;
  const start = Math.min(...sel.map((c) => c.startTick));
  const span = Math.max(...sel.map((c) => c.startTick + c.lengthTicks)) - start;
  sel.forEach((c, i) => addChordPart(p, patternId, { ...c, id: newIds[i], startTick: c.startTick + span }));
}

/** Chords copied from a chord part, their starts relative to the earliest. */
export type ChordClipboard = { chords: Omit<ChordPart, "id">[] };

/** Copy chords for pasting elsewhere (null if none of `ids` are there). */
export function copyChordParts(pattern: Pattern, ids: string[]): ChordClipboard | null {
  const sel = (pattern.chords ?? []).filter((c) => ids.includes(c.id));
  if (!sel.length) return null;
  const start = Math.min(...sel.map((c) => c.startTick));
  return { chords: sel.map(({ id: _id, ...c }) => ({ ...c, startTick: c.startTick - start })) };
}

/**
 * Paste copied chords from `at` (pattern ticks), keeping their spacing; any
 * that would start past the loop's end are left out. Returns the new ids.
 */
export function pasteChordParts(p: Project, patternId: string, data: ChordClipboard, at: number, newIds: string[]): string[] {
  const pt = pat(p, patternId);
  if (!pt) return [];
  const created: string[] = [];
  data.chords.forEach((c, i) => {
    const startTick = Math.max(0, Math.round(at)) + c.startTick;
    if (startTick >= pt.lengthTicks) return;
    addChordPart(p, patternId, { ...c, id: newIds[i], startTick });
    created.push(newIds[i]);
  });
  return created;
}

export function setChordRhythm(p: Project, patternId: string, patch: Partial<ChordRhythm>) {
  const pt = pat(p, patternId);
  if (!pt) return;
  pt.chordRhythm = { ...rhythmOf(pt), ...patch };
}

/** Turn a hit on (at `velocity`) or off. */
export function setHit(p: Project, patternId: string, tick: number, velocity: number | null) {
  const pt = pat(p, patternId);
  if (!pt) return;
  const r = rhythmOf(pt);
  const hits = r.hits.filter((h) => h.tick !== tick);
  if (velocity !== null) hits.push({ tick, velocity });
  pt.chordRhythm = { ...r, hits: hits.sort((a, b) => a.tick - b.tick) };
}

/** Write the chord part out as ordinary notes (in the keys `keyFor` gives), and remove it. */
export function chordPartToNotes(p: Project, patternId: string, ids: string[], keyFor: LoopKey) {
  const pt = pat(p, patternId);
  if (!pt?.chords?.length) return;
  const made = chordPartNotes(pt, keyFor);
  pt.notes.push(...made.map((n, i) => ({ ...n, id: ids[i] ?? `${n.id}~${i}` })));
  pt.chords = [];
  pt.chordRhythm = undefined;
}
