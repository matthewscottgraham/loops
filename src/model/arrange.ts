// Song-level edit recipes: sections (named parts of the song), duplicating
// and deleting a section's bars, and placing an existing loop.

import { prunePatterns, resolveOverlaps, splitClips } from "./clips";
import { duplicateAutomation, shiftAutomation } from "./automation";
import { songEndTick } from "./compile";
import { deleteKeyRange, duplicateKeyRange } from "./keys";
import { barToTick, bpmAt, meterAtBar, normalizeMeterMap, normalizeTempoMap, tickToBar } from "./time";
import { newId, type MeterChange, type Project, type SectionEnd, type TempoChange } from "./types";

// ── Sections ─────────────────────────────────────────────────────────────

const sortSections = (p: Project) => p.sections.sort((a, b) => a.tick - b.tick);

/** Where section `index` ends: the next section, or the song's end (at least one bar on). */
export function sectionEnd(p: Project, index: number): number {
  const s = p.sections[index];
  const next = p.sections[index + 1];
  if (next) return next.tick;
  const oneBar = barToTick(p.ppq, p.meterMap, tickToBar(p.ppq, p.meterMap, s.tick) + 1);
  return Math.max(songEndTick(p), oneBar);
}

/** Start and end of a section, or null if it doesn't exist. */
export function sectionRange(p: Project, id: string): { start: number; end: number } | null {
  const i = p.sections.findIndex((s) => s.id === id);
  return i < 0 ? null : { start: p.sections[i].tick, end: sectionEnd(p, i) };
}

/** Add a section at `tick` (a bar line), or rename the one already there. */
export function addSection(p: Project, tick: number, name: string, id = newId("sec")) {
  const n = name.trim().slice(0, 40);
  if (!n) return;
  const existing = p.sections.find((s) => s.tick === tick);
  if (existing) existing.name = n;
  else p.sections.push({ id, tick: Math.max(0, Math.round(tick)), name: n });
  sortSections(p);
}

export function renameSection(p: Project, id: string, name: string) {
  const s = p.sections.find((s) => s.id === id);
  const n = name.trim().slice(0, 40);
  if (s && n) s.name = n;
}

/** Remove the marker only; the music stays. */
export function removeSection(p: Project, id: string) {
  p.sections = p.sections.filter((s) => s.id !== id);
  forgetSection(p, id);
}

/** What happens at a section's end: null to carry on. Going to itself is looping. */
export function setSectionEnd(p: Project, id: string, end: SectionEnd | null) {
  const s = p.sections.find((x) => x.id === id);
  if (!s) return;
  if (end?.kind === "goTo") {
    const target = end.sectionId;
    if (target === id) end = { kind: "loop" };
    else if (!p.sections.some((x) => x.id === target)) end = null;
  }
  if (end) s.end = end;
  else delete s.end;
}

/** Sections that went to a removed one carry on instead. */
function forgetSection(p: Project, id: string) {
  for (const s of p.sections) if (s.end?.kind === "goTo" && s.end.sectionId === id) delete s.end;
}

/** A name for a copy of `name` that isn't taken ("Verse" → "Verse 2"). */
function copyName(p: Project, name: string): string {
  const base = name.replace(/ \d+$/, "");
  const names = new Set(p.sections.map((s) => s.name));
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

// ── Tempo and meter maps without redundant points ────────────────────────

function tidyTempo(points: Map<number, number>): TempoChange[] {
  const sorted = normalizeTempoMap([...points].map(([tick, bpm]) => ({ tick, bpm })));
  return sorted.filter((t, i) => i === 0 || t.bpm !== sorted[i - 1].bpm);
}

function tidyMeter(points: Map<number, { num: number; den: number }>): MeterChange[] {
  const sorted = normalizeMeterMap([...points].map(([bar, m]) => ({ bar, ...m })));
  return sorted.filter((m, i) => i === 0 || m.num !== sorted[i - 1].num || m.den !== sorted[i - 1].den);
}

/** Split every clip that spans `a` or `b`, so clips lie wholly inside or outside [a, b). */
function cutAt(p: Project, a: number, b: number) {
  splitClips(p, p.clips.map((c) => c.id), a);
  splitClips(p, p.clips.map((c) => c.id), b);
}

/** Where the song's hit lands when it's played as a stinger (0: its start). */
export function setHitTick(p: Project, tick: number) {
  if (tick > 0) p.hitTick = Math.round(tick);
  else delete p.hitTick;
}

/** Whether the song keeps its own tempo as a stinger. */
export function setKeepsTempo(p: Project, on: boolean) {
  if (on) p.keepsTempo = true;
  else delete p.keepsTempo;
}

/**
 * Insert a linked copy of a section's bars straight after it, pushing the
 * rest of the song later. Tempo and time-signature changes inside the
 * section are copied too. Returns the new section's id.
 */
export function duplicateSection(p: Project, id: string, newSectionId = newId("sec")): string | null {
  const i = p.sections.findIndex((s) => s.id === id);
  if (i < 0) return null;
  const sec = p.sections[i];
  const s = sec.tick;
  const e = sectionEnd(p, i);
  const L = e - s;
  if (L <= 0) return null;
  const { ppq } = p;
  const oldTempo = normalizeTempoMap(p.tempoMap);
  const oldMeter = normalizeMeterMap(p.meterMap);
  const sb = tickToBar(ppq, oldMeter, s);
  const eb = tickToBar(ppq, oldMeter, e);
  const nb = eb - sb;

  cutAt(p, s, e);
  const inside = p.clips.filter((c) => c.startTick >= s && c.startTick < e);
  for (const c of p.clips) if (c.startTick >= e) c.startTick += L;
  for (const c of inside) p.clips.push({ ...c, id: newId("clip"), startTick: c.startTick + L });
  for (const t of p.tracks) duplicateAutomation(t, s, e);
  duplicateAutomation(p.master, s, e);
  for (const b of p.buses ?? []) duplicateAutomation(b, s, e);

  const tempo = new Map<number, number>();
  for (const t of oldTempo) if (t.tick < e) tempo.set(t.tick, t.bpm);
  tempo.set(e, bpmAt(oldTempo, s));
  for (const t of oldTempo) if (t.tick >= s && t.tick < e) tempo.set(t.tick + L, t.bpm);
  tempo.set(e + L, bpmAt(oldTempo, e));
  for (const t of oldTempo) if (t.tick >= e) tempo.set(t.tick + L, t.bpm);
  p.tempoMap = tidyTempo(tempo);

  const meter = new Map<number, { num: number; den: number }>();
  for (const m of oldMeter) if (m.bar < eb) meter.set(m.bar, { num: m.num, den: m.den });
  meter.set(eb, meterAtBar(oldMeter, sb));
  for (const m of oldMeter) if (m.bar >= sb && m.bar < eb) meter.set(m.bar + nb, { num: m.num, den: m.den });
  meter.set(eb + nb, meterAtBar(oldMeter, eb));
  for (const m of oldMeter) if (m.bar >= eb) meter.set(m.bar + nb, { num: m.num, den: m.den });
  p.meterMap = tidyMeter(meter);

  duplicateKeyRange(p, s, e, L);

  for (const x of p.sections) if (x.tick >= e) x.tick += L;
  if (p.hitTick !== undefined && p.hitTick >= e) p.hitTick += L;
  p.sections.push({ id: newSectionId, tick: e, name: copyName(p, sec.name) });
  sortSections(p);

  const lr = p.loopRegion;
  if (lr) {
    if (lr.startTick >= e) lr.startTick += L;
    if (lr.endTick > e || (lr.endTick === e && lr.startTick >= e)) lr.endTick += L;
  }
  return newSectionId;
}

/**
 * Remove a section's bars: its clips go, and the rest of the song moves up
 * to close the gap. Tempo and time signature carry on as they were after it.
 */
export function deleteSection(p: Project, id: string) {
  const i = p.sections.findIndex((s) => s.id === id);
  if (i < 0) return;
  const s = p.sections[i].tick;
  const e = sectionEnd(p, i);
  const L = e - s;
  p.sections.splice(i, 1);
  forgetSection(p, id);
  if (L <= 0) return;
  const { ppq } = p;
  const oldTempo = normalizeTempoMap(p.tempoMap);
  const oldMeter = normalizeMeterMap(p.meterMap);
  const sb = tickToBar(ppq, oldMeter, s);
  const eb = tickToBar(ppq, oldMeter, e);
  const nb = eb - sb;

  cutAt(p, s, e);
  p.clips = p.clips.filter((c) => c.startTick < s || c.startTick >= e);
  for (const c of p.clips) if (c.startTick >= e) c.startTick -= L;
  prunePatterns(p);
  for (const t of p.tracks) shiftAutomation(t, s, -L);
  shiftAutomation(p.master, s, -L);
  for (const b of p.buses ?? []) shiftAutomation(b, s, -L);

  const tempo = new Map<number, number>();
  for (const t of oldTempo) if (t.tick < s) tempo.set(t.tick, t.bpm);
  tempo.set(s, bpmAt(oldTempo, e));
  for (const t of oldTempo) if (t.tick > e) tempo.set(t.tick - L, t.bpm);
  p.tempoMap = tidyTempo(tempo);

  const meter = new Map<number, { num: number; den: number }>();
  for (const m of oldMeter) if (m.bar < sb) meter.set(m.bar, { num: m.num, den: m.den });
  meter.set(sb, meterAtBar(oldMeter, eb));
  for (const m of oldMeter) if (m.bar > eb) meter.set(m.bar - nb, { num: m.num, den: m.den });
  p.meterMap = tidyMeter(meter);

  deleteKeyRange(p, s, e);

  for (const x of p.sections) if (x.tick >= e) x.tick -= L;

  const close = (t: number) => (t < s ? t : t < e ? s : t - L);
  if (p.hitTick !== undefined) setHitTick(p, close(p.hitTick));
  const lr = p.loopRegion;
  if (lr) {
    lr.startTick = close(lr.startTick);
    lr.endTick = close(lr.endTick);
    if (lr.endTick <= lr.startTick) p.loopRegion = null;
  }
}

// ── Loops ────────────────────────────────────────────────────────────────

/** Place one pass of an existing loop (a linked clip) on a track. Returns the clip id. */
export function placePattern(p: Project, patternId: string, trackId: string, tick: number, clipId = newId("clip")): string | null {
  const pat = p.patterns[patternId];
  if (!pat || !p.tracks.some((t) => t.id === trackId)) return null;
  p.clips.push({ id: clipId, trackId, patternId, startTick: Math.max(0, Math.round(tick)), lengthTicks: pat.lengthTicks, offsetTicks: 0 });
  resolveOverlaps(p, [clipId]);
  return clipId;
}

/** Delete a loop: every clip that plays it. */
export function deletePattern(p: Project, patternId: string) {
  p.clips = p.clips.filter((c) => c.patternId !== patternId);
  prunePatterns(p);
}
