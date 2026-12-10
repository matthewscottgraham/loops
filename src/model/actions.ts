// Edit recipes: pure functions that mutate an Immer draft of the project.
// Use via `store.edit(label, draft => action(draft, ...))`.

import { barToTick, normalizeMeterMap, normalizeTempoMap } from "./time";
import type { Project, Track } from "./types";

export const MIN_BPM = 20;
export const MAX_BPM = 400;
const VALID_DENS = [1, 2, 4, 8, 16, 32];

const clampBpm = (bpm: number) => Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));

export function isValidMeter(num: number, den: number) {
  return Number.isInteger(num) && num >= 1 && num <= 32 && VALID_DENS.includes(den);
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

export type TrackMixPatch = Partial<Pick<Track, "volume" | "pan" | "mute" | "solo">>;

export function updateTrack(p: Project, trackId: string, patch: TrackMixPatch) {
  const t = p.tracks.find((t) => t.id === trackId);
  if (!t) return;
  if (patch.volume !== undefined) t.volume = Math.min(1, Math.max(0, patch.volume));
  if (patch.pan !== undefined) t.pan = Math.min(1, Math.max(-1, patch.pan));
  if (patch.mute !== undefined) t.mute = patch.mute;
  if (patch.solo !== undefined) t.solo = patch.solo;
}

export function setMasterVolume(p: Project, volume: number) {
  p.master.volume = Math.min(1, Math.max(0, volume));
}
