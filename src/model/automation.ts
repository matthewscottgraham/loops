// Automation: lanes of points that change a value over the song. A track's
// lanes change its mixer values (volume, pan, the effect sends, vibrato): the
// compiler turns each into MIDI CC events for the engine and the MIDI export,
// and drum tracks, which share channel 10, get their volume lane as note
// velocities instead. The master's lanes move its low-pass and high-pass
// filters and how much goes to its echo: the engine gets them as master
// controls, and MIDI has no way to carry them.

import type { MasterControl, PlaybackControl } from "../engine/types";
import type { AutoParam, AutoPoint, LaneOwner, Master, Track } from "./types";
import { msg, t } from "../i18n";

export interface ParamInfo {
  label: string;
  /** MIDI controller the lane sends (track lanes only). */
  cc?: number;
  /** Readout for a 0–1 lane value. */
  format: (v: number) => string;
  /** What the lane rests at with no points: the track's own value, or neutral. */
  rest: (t: LaneOwner) => number;
  /** The track control the lane replaces while it has points (volume multiplies instead). */
  replaces?: "pan" | "reverb" | "chorus";
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

/** Lane values are 0–1; pan's 0.5 is the centre. */
export function formatPanValue(v: number): string {
  const p = Math.round((v * 2 - 1) * 100);
  return p === 0 ? "C" : p < 0 ? `L${-p}` : `R${p}`;
}

/** A master filter's cutoff for a 0–1 lane value: 20 Hz to 20 kHz, evenly in octaves (as the engine's filter.rs). */
export const cutoffHz = (v: number) => 20 * 1000 ** Math.min(1, Math.max(0, v));

/** Within this of its resting value a filter is off (as the engine judges it). */
const FILTER_REST = 1e-3;

export function formatCutoff(v: number, rest: number): string {
  if (Math.abs(v - rest) < FILTER_REST) return t("Off");
  const hz = cutoffHz(v);
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10_000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}

export const isTrack = (o: LaneOwner): o is Track => "isDrum" in o;

export const AUTO_PARAMS: Record<AutoParam, ParamInfo> = {
  volume: { label: msg("Volume"), cc: 11, format: percent, rest: () => 1 },
  pan: { label: msg("Pan"), cc: 10, format: formatPanValue, rest: (t) => (isTrack(t) ? (t.pan + 1) / 2 : 0.5), replaces: "pan" },
  reverb: { label: msg("Reverb"), cc: 91, format: percent, rest: (t) => (isTrack(t) ? t.reverb : 0), replaces: "reverb" },
  chorus: { label: msg("Chorus"), cc: 93, format: percent, rest: (t) => (isTrack(t) ? t.chorus : 0), replaces: "chorus" },
  vibrato: { label: msg("Vibrato"), cc: 1, format: percent, rest: () => 0 },
  lowpass: { label: msg("Low-pass"), format: (v) => formatCutoff(v, 1), rest: () => 1 },
  highpass: { label: msg("High-pass"), format: (v) => formatCutoff(v, 0), rest: () => 0 },
  echo: { label: msg("Echo"), format: percent, rest: () => 0 },
};

/** A lane's name in the language in use. */
export const autoLabel = (param: AutoParam) => t(AUTO_PARAMS[param].label);

/** A track's lanes. */
export const PARAM_ORDER: AutoParam[] = ["volume", "pan", "reverb", "chorus", "vibrato"];
/** The master's lanes. */
export const MASTER_PARAMS: AutoParam[] = ["lowpass", "highpass", "echo"];
const ALL_PARAMS: AutoParam[] = [...PARAM_ORDER, ...MASTER_PARAMS];

/** Drum tracks share channel 10, so only their volume (as velocity) can follow a lane. The master has its filters and echo. */
export const paramsFor = (o: LaneOwner): AutoParam[] => (isTrack(o) ? (o.isDrum ? ["volume"] : PARAM_ORDER) : MASTER_PARAMS);

export const lanePoints = (t: LaneOwner, p: AutoParam): AutoPoint[] => t.automation?.[p] ?? [];

/** True while a lane with points drives this parameter. */
export const isAutomated = (t: LaneOwner, p: AutoParam) => paramsFor(t).includes(p) && lanePoints(t, p).length > 0;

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
  return a.value + (b.value - a.value) * shape((tick - a.tick) / (b.tick - a.tick), a.curve);
}

// ── Curves ────────────────────────────────────────────────────────────────

/** Strongest bend: a curve of ±1 is x^8 or x^(1/8). */
const CURVE_POWER = 3;

/**
 * How far along a segment the value is at fraction `x` of its time: a power
 * curve, so it keeps both ends, never overshoots, and mirrors for ease out.
 */
export function shape(x: number, curve = 0): number {
  return curve ? x ** 2 ** (CURVE_POWER * curve) : x;
}

/** The curve that puts the segment from `a` to `b` through `mid` at its halfway time. */
export function curveThrough(a: number, b: number, mid: number): number {
  if (Math.abs(b - a) < 1e-6) return 0;
  const f = Math.min(0.995, Math.max(0.005, (mid - a) / (b - a)));
  return clampCurve(Math.log2(Math.log(f) / Math.log(0.5)) / CURVE_POWER);
}

const clampCurve = (c: number) => {
  const r = Math.round(Math.min(1, Math.max(-1, c)) * 1000) / 1000;
  return Math.abs(r) < 0.002 ? 0 : r;
};

/** The curve from (t0, v0) to (t1, v1) that best follows `f` (the old, longer segment), and how far off it is. */
function fitCurve(f: (tick: number) => number, t0: number, v0: number, t1: number, v1: number): { curve: number; error: number } {
  if (t1 <= t0) return { curve: 0, error: 0 };
  const error = (c: number) => {
    let worst = 0;
    for (let i = 1; i < 24; i++) {
      const t = t0 + ((t1 - t0) * i) / 24;
      worst = Math.max(worst, Math.abs(v0 + (v1 - v0) * shape((t - t0) / (t1 - t0), c) - f(t)));
    }
    return worst;
  };
  // The error has one low point along c: narrow in on it.
  let lo = -1;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (error(m1) <= error(m2)) hi = m2;
    else lo = m1;
  }
  const curve = clampCurve((lo + hi) / 2);
  return { curve, error: error(curve) };
}

/** A split curve that strays further than this gets another point. */
const FIT_TOLERANCE = 0.5 / 127;

/**
 * The lane with a point added at each tick that has none, without changing
 * what it plays: on a held segment the point holds too, and a curved segment
 * split in two gets the curve on each side that follows it best.
 */
export function withPins(points: AutoPoint[], ticks: number[]): AutoPoint[] {
  let pts = points.map((p) => ({ ...p }));
  const queue = [...new Set(ticks)].filter((t) => t >= 0).sort((x, y) => x - y);
  // A power curve split in two doesn't always stay one: where a half strays,
  // a point at its middle (at most a few deep) brings it back in line.
  let extra = 0;
  while (queue.length) {
    const tick = queue.shift()!;
    if (!pts.length || pts.some((p) => p.tick === tick)) continue;
    const i = pts.findIndex((p) => p.tick > tick) - 1;
    if (i === -2) {
      pts.push({ tick, value: pts[pts.length - 1].value });
      continue;
    }
    if (i === -1) {
      pts.unshift({ tick, value: pts[0].value });
      continue;
    }
    const a = pts[i];
    const b = pts[i + 1];
    // Values come from the lane as it was: pins never change what plays.
    const pin: AutoPoint = { tick, value: valueAt(points, tick) };
    if (a.step) pin.step = true;
    else if (a.curve) {
      const f = (t: number) => valueAt(points, t);
      const first = fitCurve(f, a.tick, a.value, tick, pin.value);
      const second = fitCurve(f, tick, pin.value, b.tick, b.value);
      pts[i] = withCurve(a, first.curve);
      if (second.curve) pin.curve = second.curve;
      for (const [half, t0, t1] of [[first, a.tick, tick], [second, tick, b.tick]] as const) {
        if (half.error > FIT_TOLERANCE && t1 - t0 > 2 && extra < 16) {
          extra++;
          queue.push(Math.round((t0 + t1) / 2));
        }
      }
    }
    pts = [...pts.slice(0, i + 1), pin, ...pts.slice(i + 1)];
  }
  return pts;
}

function withCurve(p: AutoPoint, curve: number): AutoPoint {
  const q = { ...p };
  if (curve) q.curve = curve;
  else delete q.curve;
  return q;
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
  return PARAM_ORDER.flatMap((p) => laneControls(lanePoints(t, p), AUTO_PARAMS[p].cc!, endTick, ppq)).sort((a, b) => a.tick - b.tick);
}

/** The engine keeps master values at 16 bits: send a change once it's this big. */
const MASTER_STEP = 1 / 65_535;

/**
 * Master filter and echo changes for the engine: each point, and along ramps and
 * curves a value every 64th note when it has moved by a 16-bit step.
 */
export function masterControls(master: Master, endTick: number, ppq: number): MasterControl[] {
  if (!master.automation) return [];
  const step = ppq / 16;
  const out: MasterControl[] = [];
  for (const param of MASTER_PARAMS) {
    const pts = lanePoints(master, param);
    if (!pts.length) continue;
    const add = (tick: number, value: number, force = false) => {
      const last = out.length && out[out.length - 1].param === param ? out[out.length - 1] : null;
      if (force || !last || Math.abs(last.value - value) >= MASTER_STEP) out.push({ tick: Math.round(tick), param: param as MasterControl["param"], value });
    };
    add(0, pts[0].value, true);
    pts.forEach((p, i) => {
      const next = pts[i + 1];
      add(p.tick, p.value, true);
      if (!next || p.step || next.value === p.value) return;
      for (let t = p.tick + step; t < next.tick && t < endTick; t += step) add(t, valueAt(pts, t));
    });
  }
  return out.sort((a, b) => a.tick - b.tick);
}

// ── Edits (on an Immer draft) ─────────────────────────────────────────────

/** Points sorted by tick, values in 0–1, one point per tick (the last wins). */
export function normalizePoints(points: AutoPoint[]): AutoPoint[] {
  const sorted = points
    .filter((p) => Number.isFinite(p.tick) && Number.isFinite(p.value))
    .map((p) => {
      const q: AutoPoint = { tick: Math.max(0, Math.round(p.tick)), value: Math.min(1, Math.max(0, p.value)) };
      if (p.step) q.step = true;
      else if (typeof p.curve === "number" && Number.isFinite(p.curve) && clampCurve(p.curve)) q.curve = clampCurve(p.curve);
      return q;
    })
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.tick - b.p.tick || a.i - b.i)
    .map(({ p }) => p);
  return sorted.filter((p, i) => i === sorted.length - 1 || sorted[i + 1].tick !== p.tick);
}

function setLane(t: LaneOwner, param: AutoParam, points: AutoPoint[]) {
  const auto = { ...(t.automation ?? {}) };
  if (points.length) auto[param] = normalizePoints(points);
  else delete auto[param];
  t.automation = Object.keys(auto).length ? auto : undefined;
  if (!t.automation) delete t.automation;
}

/** Add (or replace, at the same tick) a point. Returns its index after sorting. */
export function addPoint(t: LaneOwner, param: AutoParam, point: AutoPoint): number {
  setLane(t, param, [...lanePoints(t, param), point]);
  return lanePoints(t, param).findIndex((p) => p.tick === Math.max(0, Math.round(point.tick)));
}

/** Move point `index` to `to`. Returns its new index (it may pass its neighbours). */
export function movePoint(t: LaneOwner, param: AutoParam, index: number, to: { tick: number; value: number }): number {
  const pts = lanePoints(t, param).map((p) => ({ ...p }));
  if (!pts[index]) return index;
  const moved = { ...pts[index], tick: to.tick, value: to.value };
  pts.splice(index, 1);
  setLane(t, param, [...pts, moved]);
  return lanePoints(t, param).findIndex((p) => p.tick === Math.max(0, Math.round(to.tick)));
}

export function deletePoints(t: LaneOwner, param: AutoParam, indices: number[]) {
  setLane(
    t,
    param,
    lanePoints(t, param).filter((_, i) => !indices.includes(i)),
  );
}

export function setPointStep(t: LaneOwner, param: AutoParam, index: number, step: boolean) {
  setLane(
    t,
    param,
    lanePoints(t, param).map((p, i) => (i === index ? { ...p, step } : p)),
  );
}

export const clearLane = (t: LaneOwner, param: AutoParam) => setLane(t, param, []);

/** Replace a lane's points (cleaned up); drops the lane when empty. */
export const setLanePoints = (t: LaneOwner, param: AutoParam, points: AutoPoint[]) => setLane(t, param, points);

export function setPointCurve(t: LaneOwner, param: AutoParam, index: number, curve: number) {
  setLane(
    t,
    param,
    lanePoints(t, param).map((p, i) => (i === index ? withCurve({ ...p, step: undefined }, clampCurve(curve)) : p)),
  );
}

/**
 * `points` with those at `indices` moved by `dTick` and `dValue` together,
 * keeping their shape: the move is clamped so no value leaves 0–1 and no
 * tick goes below 0. The block replaces unselected points between its first
 * and last tick. Returns the lane and the moved points' new indices.
 */
export function movedPoints(points: AutoPoint[], indices: number[], dTick: number, dValue: number): { points: AutoPoint[]; indices: number[] } {
  const chosen = new Set(indices.filter((i) => points[i]));
  const sel = points.filter((_, i) => chosen.has(i));
  if (!sel.length) return { points, indices: [] };
  const lo = Math.min(...sel.map((p) => p.value));
  const hi = Math.max(...sel.map((p) => p.value));
  const dv = Math.min(1 - hi, Math.max(-lo, dValue));
  const dt = Math.max(-Math.min(...sel.map((p) => p.tick)), Math.round(dTick));
  const moved = sel.map((p) => ({ ...p, tick: p.tick + dt, value: p.value + dv }));
  const first = moved[0].tick;
  const last = moved[moved.length - 1].tick;
  const rest = points.filter((p, i) => !chosen.has(i) && (p.tick < first || p.tick > last));
  const out = normalizePoints([...rest, ...moved]);
  const ticks = new Set(moved.map((p) => p.tick));
  return { points: out, indices: out.flatMap((p, i) => (ticks.has(p.tick) ? [i] : [])) };
}

/** Copied points with ticks from 0 (the first point's tick). */
export function copyPoints(points: AutoPoint[], indices: number[]): AutoPoint[] {
  const sel = points.filter((_, i) => indices.includes(i));
  if (!sel.length) return [];
  const t0 = sel[0].tick;
  return sel.map((p, i) => {
    const q = { ...p, tick: p.tick - t0 };
    // The last copied point's bend led to a point that isn't copied.
    if (i === sel.length - 1) delete q.curve;
    return q;
  });
}

/**
 * Paste copied points (ticks from 0) at `at`: they replace the points in
 * their span, and the lane is pinned just outside it, so the line before
 * and after carries on as it was. Returns the pasted points' indices.
 */
export function pastePoints(t: LaneOwner, param: AutoParam, clip: AutoPoint[], at: number): number[] {
  if (!clip.length) return [];
  const start = Math.max(0, Math.round(at));
  const end = start + clip[clip.length - 1].tick;
  const pinned = withPins(lanePoints(t, param), [start - 1, end + 1]);
  const pasted = clip.map((p) => ({ ...p, tick: p.tick + start }));
  setLane(t, param, [...pinned.filter((p) => p.tick < start || p.tick > end), ...pasted]);
  const ticks = new Set(pasted.map((p) => p.tick));
  return lanePoints(t, param).flatMap((p, i) => (ticks.has(p.tick) ? [i] : []));
}

/**
 * Bars were inserted at `at` (`delta` > 0) or removed from [at, at − delta):
 * points after move with the music; removed ones go, and the lane keeps the
 * value it had at the cut so nothing jumps.
 */
export function shiftAutomation(t: LaneOwner, at: number, delta: number) {
  if (!t.automation) return;
  for (const param of ALL_PARAMS) {
    const pts = lanePoints(t, param);
    if (!pts.length) continue;
    if (delta >= 0) {
      setLane(t, param, pts.map((p) => (p.tick >= at ? { ...p, tick: p.tick + delta } : p)));
    } else {
      // Pin the values either side of the cut first, so what's before plays
      // as it did and what's after starts where it used to.
      const end = at - delta;
      const pinned = withPins(pts, [at - 1, end]);
      setLane(
        t,
        param,
        pinned.filter((p) => p.tick < at || p.tick >= end).map((p) => (p.tick >= end ? { ...p, tick: p.tick + delta } : p)),
      );
    }
  }
}

/**
 * A section [from, to) was duplicated straight after itself: points after it
 * move on by its length and its points are copied into the gap. The lane is
 * pinned at the section's edges first, so the original and the copy each
 * play exactly as the section did.
 */
export function duplicateAutomation(t: LaneOwner, from: number, to: number) {
  if (!t.automation || to <= from) return;
  const len = to - from;
  for (const param of ALL_PARAMS) {
    const pts = lanePoints(t, param);
    if (!pts.length) continue;
    const pinned = withPins(pts, [from, to - 1, to]);
    setLane(t, param, [
      ...pinned.filter((p) => p.tick < to),
      ...pinned.filter((p) => p.tick >= from && p.tick < to).map((p) => ({ ...p, tick: p.tick + len })),
      ...pinned.filter((p) => p.tick >= to).map((p) => ({ ...p, tick: p.tick + len })),
    ]);
  }
}

/** Velocity for a drum hit at `tick` under the track's volume lane. */
export function drumVelocity(t: Track, tick: number, velocity: number): number {
  const pts = lanePoints(t, "volume");
  if (!pts.length) return velocity;
  return Math.max(1, Math.min(127, Math.round(velocity * valueAt(pts, tick))));
}

// ── Automation under clips ───────────────────────────────────────────────

/** A stretch of the song, [start, end). */
export interface Span {
  start: number;
  end: number;
}

/** The automation lifted out of a span: per lane, points with ticks from the span's start. */
export interface LiftedSpan {
  length: number;
  lanes: Partial<Record<AutoParam, AutoPoint[]>>;
}

/** Spans sorted, with any that overlap or touch joined into one. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/**
 * The automation in `span` of each lane that has a point inside it, pinned
 * at the span's edges so it plays exactly as it did there. Lanes that only
 * pass through the span stay behind. Null when nothing is lifted.
 */
export function liftSpan(t: Track, span: Span): LiftedSpan | null {
  const lanes: LiftedSpan["lanes"] = {};
  for (const param of PARAM_ORDER) {
    const pts = lanePoints(t, param);
    if (!pts.some((p) => p.tick >= span.start && p.tick < span.end)) continue;
    const inside = withPins(pts, [span.start, span.end - 1]).filter((p) => p.tick >= span.start && p.tick < span.end);
    lanes[param] = inside.map((p) => ({ ...p, tick: p.tick - span.start }));
  }
  return Object.keys(lanes).length ? { length: span.end - span.start, lanes } : null;
}

/**
 * Take out the points in `span` of the lanes `lifted` came from: the values
 * just outside are pinned, so the line ramps across as if they were deleted.
 */
export function clearSpan(t: Track, span: Span, params: AutoParam[]) {
  for (const param of params) {
    const pts = lanePoints(t, param);
    if (!pts.length) continue;
    setLane(t, param, withPins(pts, [span.start - 1, span.end]).filter((p) => p.tick < span.start || p.tick >= span.end));
  }
}

/**
 * Lay lifted automation down at `at` on `t`, in the lanes the track has (a
 * drum track takes volume only). It replaces the points in its span, and
 * the values just outside are pinned, so the line before and after plays as
 * it did; an empty lane is pinned at its resting value.
 */
export function laySpan(t: Track, lifted: LiftedSpan, at: number) {
  const start = Math.max(0, Math.round(at));
  const end = start + lifted.length;
  for (const param of paramsFor(t)) {
    const add = lifted.lanes[param];
    if (!add?.length) continue;
    const pts = lanePoints(t, param);
    const around = pts.length
      ? withPins(pts, [start - 1, end]).filter((p) => p.tick < start || p.tick >= end)
      : [...(start > 0 ? [{ tick: start - 1, value: AUTO_PARAMS[param].rest(t) }] : []), { tick: end, value: AUTO_PARAMS[param].rest(t) }];
    setLane(t, param, [...around, ...add.map((p) => ({ ...p, tick: p.tick + start }))]);
  }
}
