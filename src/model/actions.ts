// Edit recipes: pure functions that mutate an Immer draft of the project.
// Use via `store.edit(label, draft => action(draft, ...))`.

import { barToTick, normalizeMeterMap, normalizeTempoMap } from "./time";
import { DEFAULT_REVERB, ECHO_DEFAULT, ECHO_LIMITS, newId, type EchoSettings, type Master, type Project, type Track } from "./types";
import { t } from "../i18n";

export const MIN_BPM = 20;
export const MAX_BPM = 400;
/** Note values a time signature can count in. */
export const VALID_DENS = [1, 2, 4, 8, 16, 32];
/** Most beats in a bar. */
export const MAX_BEATS = 32;

const clampBpm = (bpm: number) => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));

export function isValidMeter(num: number, den: number) {
  return Number.isInteger(num) && num >= 1 && num <= MAX_BEATS && VALID_DENS.includes(den);
}

// ── Tempo ────────────────────────────────────────────────────────────────

/** Change the tempo in effect at `tick` (edits that change point). */
export function setTempoAt(p: Project, tick: number, bpm: number) {
  p.tempoMap = normalizeTempoMap(p.tempoMap);
  let idx = 0;
  p.tempoMap.forEach((t, i) => {
    if (t.tick <= tick) idx = i;
  });
  p.tempoMap[idx].bpm = clampBpm(bpm);
}

/** Add (or replace) a tempo change exactly at `tick`. */
export function addTempoChange(p: Project, tick: number, bpm: number) {
  const t = Math.max(0, Math.round(tick));
  p.tempoMap = normalizeTempoMap([...p.tempoMap.filter((c) => c.tick !== t), { tick: t, bpm: clampBpm(bpm) }]);
}

export function removeTempoChange(p: Project, tick: number) {
  if (tick === 0) return; // the initial tempo always exists
  p.tempoMap = p.tempoMap.filter((c) => c.tick !== tick);
}

// ── Meter ────────────────────────────────────────────────────────────────

/** Change the time signature in effect at `bar`. */
export function setMeterAt(p: Project, bar: number, num: number, den: number) {
  if (!isValidMeter(num, den)) return;
  p.meterMap = normalizeMeterMap(p.meterMap);
  let idx = 0;
  p.meterMap.forEach((m, i) => {
    if (m.bar <= bar) idx = i;
  });
  p.meterMap[idx].num = num;
  p.meterMap[idx].den = den;
}

export function addMeterChange(p: Project, bar: number, num: number, den: number) {
  if (!isValidMeter(num, den) || bar < 0) return;
  p.meterMap = normalizeMeterMap([...p.meterMap.filter((m) => m.bar !== bar), { bar, num, den }]);
}

export function removeMeterChange(p: Project, bar: number) {
  if (bar === 0) return;
  p.meterMap = p.meterMap.filter((m) => m.bar !== bar);
}

// ── Loop region ──────────────────────────────────────────────────────────

export function setLoopRegion(p: Project, startTick: number, endTick: number) {
  const [a, b] = startTick <= endTick ? [startTick, endTick] : [endTick, startTick];
  if (b - a <= 0) return;
  p.loopRegion = { startTick: Math.max(0, a), endTick: b, enabled: true };
}

export function toggleLoop(p: Project) {
  if (p.loopRegion) {
    p.loopRegion.enabled = !p.loopRegion.enabled;
  } else {
    // Default to the first 4 bars.
    p.loopRegion = { startTick: 0, endTick: barToTick(p.ppq, p.meterMap, 4), enabled: true };
  }
}

// ── Mixer ────────────────────────────────────────────────────────────────

export type TrackMixPatch = Partial<Pick<Track, "volume" | "pan" | "mute" | "solo" | "reverb" | "chorus">>;

export function updateTrack(p: Project, trackId: string, patch: TrackMixPatch) {
  const t = p.tracks.find((t) => t.id === trackId);
  if (!t) return;
  if (patch.volume !== undefined) t.volume = Math.min(1, Math.max(0, patch.volume));
  if (patch.pan !== undefined) t.pan = Math.min(1, Math.max(-1, patch.pan));
  if (patch.mute !== undefined) t.mute = patch.mute;
  if (patch.solo !== undefined) t.solo = patch.solo;
  if (patch.reverb !== undefined) t.reverb = Math.min(1, Math.max(0, patch.reverb));
  if (patch.chorus !== undefined) t.chorus = Math.min(1, Math.max(0, patch.chorus));
}

export function setMasterVolume(p: Project, volume: number) {
  p.master.volume = Math.min(1, Math.max(0, volume));
}

/** Change the echo's timing of the master or a bus (values clamped to what the engine accepts; non-numbers ignored). */
export function setEcho(owner: Master, change: Partial<EchoSettings>) {
  const echo = { ...ECHO_DEFAULT, ...owner.echo };
  if (typeof change.quarters === "number" && Number.isFinite(change.quarters)) echo.quarters = Math.min(ECHO_LIMITS.maxQuarters, Math.max(ECHO_LIMITS.minQuarters, change.quarters));
  if (typeof change.feedback === "number" && Number.isFinite(change.feedback)) echo.feedback = Math.min(ECHO_LIMITS.maxFeedback, Math.max(0, change.feedback));
  owner.echo = echo;
}

// ── Tracks ───────────────────────────────────────────────────────────────

/** Melodic tracks each need their own MIDI channel (16 minus the drum channel). */
export const MAX_MELODIC_TRACKS = 15;

export const TRACK_COLORS = ["#e2b33d", "#4f97ef", "#6fbf5f", "#a979e6", "#e8615c", "#38b8a8", "#ec8a3f", "#d9679f", "#8790f0", "#a3b24a"];

export const melodicCount = (p: Project) => p.tracks.filter((t) => !t.isDrum).length;
export const canAddMelodic = (p: Project) => melodicCount(p) < MAX_MELODIC_TRACKS;

export function nextColor(p: Project): string {
  const used = new Set(p.tracks.map((t) => t.color));
  return TRACK_COLORS.find((c) => !used.has(c)) ?? TRACK_COLORS[p.tracks.length % TRACK_COLORS.length];
}

export function uniqueName(p: Project, base: string): string {
  const names = new Set(p.tracks.map((t) => t.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Adds a track after `afterId` (or at the end). Returns its id, or null if no channel is free. */
export function addTrack(p: Project, opts: { isDrum: boolean; afterId?: string; id?: string; program?: number; name?: string }): string | null {
  if (!opts.isDrum && !canAddMelodic(p)) return null;
  const track: Track = {
    id: opts.id ?? newId("trk"),
    name: uniqueName(p, opts.name ?? (opts.isDrum ? t("Drums") : t("Track {n}", { n: p.tracks.length + 1 }))),
    color: nextColor(p),
    program: opts.program ?? 0,
    isDrum: opts.isDrum,
    volume: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    reverb: DEFAULT_REVERB,
    chorus: 0,
  };
  const idx = opts.afterId ? p.tracks.findIndex((t) => t.id === opts.afterId) : -1;
  p.tracks.splice(idx >= 0 ? idx + 1 : p.tracks.length, 0, track);
  return track.id;
}

/** Removes a track, its clips, and patterns nothing else uses. */
export function removeTrack(p: Project, trackId: string) {
  p.tracks = p.tracks.filter((t) => t.id !== trackId);
  p.clips = p.clips.filter((c) => c.trackId !== trackId);
  const used = new Set(p.clips.map((c) => c.patternId));
  for (const id of Object.keys(p.patterns)) if (!used.has(id)) delete p.patterns[id];
}

/** Copies a track and its clips. Clip contents become independent copies. */
export function duplicateTrack(p: Project, trackId: string): string | null {
  const src = p.tracks.find((t) => t.id === trackId);
  if (!src || (!src.isDrum && !canAddMelodic(p))) return null;
  const id = newId("trk");
  const idx = p.tracks.findIndex((t) => t.id === trackId);
  p.tracks.splice(idx + 1, 0, { ...src, id, name: uniqueName(p, `${src.name} copy`), color: nextColor(p), solo: false });
  const copies = new Map<string, string>();
  for (const c of p.clips.filter((c) => c.trackId === trackId)) {
    let patId = copies.get(c.patternId);
    if (!patId) {
      const pat = p.patterns[c.patternId];
      patId = newId("pat");
      p.patterns[patId] = { ...pat, id: patId, notes: pat.notes.map((n) => ({ ...n, id: newId("n") })) };
      copies.set(c.patternId, patId);
    }
    p.clips.push({ ...c, id: newId("clip"), trackId: id, patternId: patId });
  }
  return id;
}

export function renameTrack(p: Project, trackId: string, name: string) {
  const t = p.tracks.find((t) => t.id === trackId);
  const trimmed = name.trim();
  if (t && trimmed) t.name = trimmed.slice(0, 40);
}

export function setTrackProgram(p: Project, trackId: string, program: number) {
  const t = p.tracks.find((t) => t.id === trackId);
  if (t && Number.isInteger(program) && program >= 0 && program <= 127) t.program = program;
}

/** Switch a track between drum kit and melodic instrument. */
export function setTrackDrum(p: Project, trackId: string, isDrum: boolean) {
  const t = p.tracks.find((t) => t.id === trackId);
  if (!t || t.isDrum === isDrum) return;
  if (!isDrum && !canAddMelodic(p)) return;
  t.isDrum = isDrum;
  t.program = 0;
}

/** Give a track a drum kit or a melodic program, switching its kind if needed (not past the instrument limit). */
export function setTrackInstrument(p: Project, trackId: string, isDrum: boolean, program: number) {
  setTrackDrum(p, trackId, isDrum);
  if (p.tracks.find((t) => t.id === trackId)?.isDrum === isDrum) setTrackProgram(p, trackId, program);
}

export function setTrackColor(p: Project, trackId: string, color: string) {
  const t = p.tracks.find((t) => t.id === trackId);
  if (t) t.color = color;
}

/** Move a track by `delta` places (clamped). */
export function moveTrack(p: Project, trackId: string, delta: number) {
  const i = p.tracks.findIndex((t) => t.id === trackId);
  if (i < 0) return;
  const j = Math.max(0, Math.min(p.tracks.length - 1, i + delta));
  if (i === j) return;
  const [t] = p.tracks.splice(i, 1);
  p.tracks.splice(j, 0, t);
}
