// Track automation: lanes of points that change a mixer value over the song
// (volume, pan, the effect sends, vibrato). The compiler turns each lane into
// MIDI CC events for the engine and the MIDI export; drum tracks, which share
// channel 10, get their volume lane as note velocities instead.

import type { PlaybackControl } from "../engine/types";
import type { AutoParam, AutoPoint, Track } from "./types";

export interface ParamInfo {
  label: string;
  /** MIDI controller the lane sends. */
  cc: number;
  /** Readout for a 0–1 lane value. */
  format: (v: number) => string;
  /** What the lane rests at with no points: the track's own value, or neutral. */
  rest: (t: Track) => number;
  /** The track control the lane replaces while it has points (volume multiplies instead). */
  replaces?: "pan" | "reverb" | "chorus";
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

/** Lane values are 0–1; pan's 0.5 is the centre. */
export function formatPanValue(v: number): string {
  const p = Math.round((v * 2 - 1) * 100);
  return p === 0 ? "C" : p < 0 ? `L${-p}` : `R${p}`;
}

export const AUTO_PARAMS: Record<AutoParam, ParamInfo> = {
  volume: { label: "Volume", cc: 11, format: percent, rest: () => 1 },
  pan: { label: "Pan", cc: 10, format: formatPanValue, rest: (t) => (t.pan + 1) / 2, replaces: "pan" },
  reverb: { label: "Reverb", cc: 91, format: percent, rest: (t) => t.reverb, replaces: "reverb" },
  chorus: { label: "Chorus", cc: 93, format: percent, rest: (t) => t.chorus, replaces: "chorus" },
  vibrato: { label: "Vibrato", cc: 1, format: percent, rest: () => 0 },
};

export const PARAM_ORDER: AutoParam[] = ["volume", "pan", "reverb", "chorus", "vibrato"];

/** Drum tracks share channel 10, so only their volume (as velocity) can follow a lane. */
export const paramsFor = (t: Track): AutoParam[] => (t.isDrum ? ["volume"] : PARAM_ORDER);

export const lanePoints = (t: Track, p: AutoParam): AutoPoint[] => t.automation?.[p] ?? [];

/** True while a lane with points drives this parameter. */
export const isAutomated = (t: Track, p: AutoParam) => paramsFor(t).includes(p) && lanePoints(t, p).length > 0;

/**
 * The lane's value at `tick`: held before the first point and after the last,
 * a straight line between points, or held until the next point after a step.
 */
export function valueAt(points: AutoPoint[], tick: number): number {
  if (!points.length) return 0;
  if (tick <= points[0].tick) return points[0].value;
  // Last point at or before the tick.
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].tick <= tick) lo = mid;
    else hi = mid - 1;
  }
  const a = points[lo];
  const b = points[lo + 1];
  if (!b || a.step || b.tick === a.tick) return a.value;
  return a.value + ((b.value - a.value) * (tick - a.tick)) / (b.tick - a.tick);
}

const to7 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 127);

/**
 * The lane as CC events from tick 0 to `endTick`: the value at 0, then a
 * message each time the 7-bit value changes, at most every 64th note along a
 * ramp. A ramp changes at most 127 times, so long fades stay small.
 */
export function laneControls(points: AutoPoint[], cc: number, endTick: number, ppq: number): PlaybackControl[] {
  if (!points.length) return [];
  const out: PlaybackControl[] = [];
  let last = -1;
  const emit = (tick: number, v: number) => {
    const value = to7(v);
    if (value === last) return;
    out.push({ tick: Math.round(tick), controller: cc, value });
    last = value;
  };
  emit(0, points[0].value);
  const step = Math.max(1, Math.round(ppq / 16));
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    if (a.tick >= endTick) break;
    emit(a.tick, a.value);
    const b = points[i + 1];
    if (!b || a.step || b.value === a.value) continue;
    const stop = Math.min(b.tick, endTick);
    for (let t = a.tick + step; t < stop; t += step) emit(t, valueAt(points, t));
  }
  return out;
}

/** CC events for a track's lanes (pitched tracks only; drums use velocity). */
export function trackControls(t: Track, endTick: number, ppq: number): PlaybackControl[] {
  if (t.isDrum || !t.automation) return [];
  return PARAM_ORDER.flatMap((p) => laneControls(lanePoints(t, p), AUTO_PARAMS[p].cc, endTick, ppq)).sort((a, b) => a.tick - b.tick);
}

// ── Edits (on an Immer draft) ─────────────────────────────────────────────

/** Points sorted by tick, values in 0–1, one point per tick (the last wins). */
export function normalizePoints(points: AutoPoint[]): AutoPoint[] {
  const sorted = points
    .filter((p) => Number.isFinite(p.tick) && Number.isFinite(p.value))
    .map((p) => {
      const q: AutoPoint = { tick: Math.max(0, Math.round(p.tick)), value: Math.min(1, Math.max(0, p.value)) };
      if (p.step) q.step = true;
      return q;
    })
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.tick - b.p.tick || a.i - b.i)
    .map(({ p }) => p);
  return sorted.filter((p, i) => i === sorted.length - 1 || sorted[i + 1].tick !== p.tick);
}

function setLane(t: Track, param: AutoParam, points: AutoPoint[]) {
  const auto = { ...(t.automation ?? {}) };
  if (points.length) auto[param] = normalizePoints(points);
  else delete auto[param];
  t.automation = Object.keys(auto).length ? auto : undefined;
  if (!t.automation) delete t.automation;
}

/** Add (or replace, at the same tick) a point. Returns its index after sorting. */
export function addPoint(t: Track, param: AutoParam, point: AutoPoint): number {
  setLane(t, param, [...lanePoints(t, param), point]);
  return lanePoints(t, param).findIndex((p) => p.tick === Math.max(0, Math.round(point.tick)));
}

/** Move point `index` to `to`. Returns its new index (it may pass its neighbours). */
export function movePoint(t: Track, param: AutoParam, index: number, to: { tick: number; value: number }): number {
  const pts = lanePoints(t, param).map((p) => ({ ...p }));
  if (!pts[index]) return index;
  const moved = { ...pts[index], tick: to.tick, value: to.value };
  pts.splice(index, 1);
  setLane(t, param, [...pts, moved]);
  return lanePoints(t, param).findIndex((p) => p.tick === Math.max(0, Math.round(to.tick)));
}

export function deletePoints(t: Track, param: AutoParam, indices: number[]) {
  setLane(
    t,
    param,
    lanePoints(t, param).filter((_, i) => !indices.includes(i)),
  );
}

export function setPointStep(t: Track, param: AutoParam, index: number, step: boolean) {
  setLane(
    t,
    param,
    lanePoints(t, param).map((p, i) => (i === index ? { ...p, step } : p)),
  );
}

export const clearLane = (t: Track, param: AutoParam) => setLane(t, param, []);

/**
 * Bars were inserted at `at` (`delta` > 0) or removed from [at, at − delta):
 * points after move with the music; removed ones go, and the lane keeps the
 * value it had at the cut so nothing jumps.
 */
export function shiftAutomation(t: Track, at: number, delta: number) {
  if (!t.automation) return;
  for (const param of PARAM_ORDER) {
    const pts = lanePoints(t, param);
    if (!pts.length) continue;
    if (delta >= 0) {
      setLane(t, param, pts.map((p) => (p.tick >= at ? { ...p, tick: p.tick + delta } : p)));
    } else {
      const end = at - delta;
      // Pin the values either side of the cut, so what's before plays as it
      // did and what's after starts where it used to.
      const pins = [
        { tick: at - 1, value: valueAt(pts, at - 1) },
        { tick: at, value: valueAt(pts, end) },
      ].filter((p) => p.tick >= 0);
      const kept = pts.filter((p) => p.tick < at || p.tick >= end).map((p) => (p.tick >= end ? { ...p, tick: p.tick + delta } : p));
      const taken = new Set(kept.map((p) => p.tick));
      setLane(t, param, [...kept, ...pins.filter((p) => !taken.has(p.tick))]);
    }
  }
}

/**
 * A section [from, to) was duplicated straight after itself: points after it
 * move on by its length and its points are copied into the gap. Values are
 * pinned at both edges of the original and the copy (from the points as they
 * were), so each plays exactly as the section did.
 */
export function duplicateAutomation(t: Track, from: number, to: number) {
  if (!t.automation || to <= from) return;
  const len = to - from;
  for (const param of PARAM_ORDER) {
    const pts = lanePoints(t, param);
    if (!pts.length) continue;
    const moved = [
      ...pts.filter((p) => p.tick < to),
      ...pts.filter((p) => p.tick >= from && p.tick < to).map((p) => ({ ...p, tick: p.tick + len })),
      ...pts.filter((p) => p.tick >= to).map((p) => ({ ...p, tick: p.tick + len })),
    ];
    const pins = [
      { tick: to - 1, value: valueAt(pts, to - 1) },
      { tick: to, value: valueAt(pts, from) },
      { tick: to + len - 1, value: valueAt(pts, to - 1) },
      { tick: to + len, value: valueAt(pts, to) },
    ];
    const taken = new Set(moved.map((p) => p.tick));
    setLane(t, param, [...moved, ...pins.filter((p) => !taken.has(p.tick))]);
  }
}

/** Velocity for a drum hit at `tick` under the track's volume lane. */
export function drumVelocity(t: Track, tick: number, velocity: number): number {
  const pts = lanePoints(t, "volume");
  if (!pts.length) return velocity;
  return Math.max(1, Math.min(127, Math.round(velocity * valueAt(pts, tick))));
}
