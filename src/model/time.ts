// Conversions between ticks, bars/beats and seconds using the tempo and meter maps.

import type { MeterChange, TempoChange } from "./types";

export interface Meter {
  num: number;
  den: number;
}

export const beatTicks = (ppq: number, den: number) => (ppq * 4) / den;
export const barTicksFor = (ppq: number, m: Meter) => m.num * beatTicks(ppq, m.den);

/** Meter map sorted by bar, with a 4/4 default at bar 0 if missing. */
export function normalizeMeterMap(map: MeterChange[]): MeterChange[] {
  const sorted = [...map].sort((a, b) => a.bar - b.bar);
  if (sorted.length === 0 || sorted[0].bar !== 0) sorted.unshift({ bar: 0, num: 4, den: 4 });
  return sorted;
}

export function normalizeTempoMap(map: TempoChange[]): TempoChange[] {
  const sorted = [...map].sort((a, b) => a.tick - b.tick);
  if (sorted.length === 0 || sorted[0].tick !== 0) sorted.unshift({ tick: 0, bpm: sorted[0]?.bpm ?? 120 });
  return sorted;
}

/** One meter segment: from `bar`/`tick` onwards, until the next segment. */
interface Segment {
  bar: number;
  tick: number;
  num: number;
  den: number;
  barTicks: number;
}

function segments(ppq: number, meterMap: MeterChange[]): Segment[] {
  const map = normalizeMeterMap(meterMap);
  const out: Segment[] = [];
  let tick = 0;
  for (let i = 0; i < map.length; i++) {
    const m = map[i];
    if (i > 0) {
      const prev = out[i - 1];
      tick = prev.tick + (m.bar - prev.bar) * prev.barTicks;
    }
    out.push({ bar: m.bar, tick, num: m.num, den: m.den, barTicks: barTicksFor(ppq, m) });
  }
  return out;
}

const segmentForBar = (segs: Segment[], bar: number) => {
  let s = segs[0];
  for (const seg of segs) if (seg.bar <= bar) s = seg;
  return s;
};

const segmentForTick = (segs: Segment[], tick: number) => {
  let s = segs[0];
  for (const seg of segs) if (seg.tick <= tick) s = seg;
  return s;
};

export function barToTick(ppq: number, meterMap: MeterChange[], bar: number): number {
  const s = segmentForBar(segments(ppq, meterMap), bar);
  return s.tick + (bar - s.bar) * s.barTicks;
}

export function meterAtBar(meterMap: MeterChange[], bar: number): Meter {
  const map = normalizeMeterMap(meterMap);
  let m = map[0];
  for (const c of map) if (c.bar <= bar) m = c;
  return { num: m.num, den: m.den };
}

export interface BarPosition {
  bar: number; // 0-based
  beat: number; // 0-based
  tickInBeat: number;
  meter: Meter;
}

export function tickToPosition(ppq: number, meterMap: MeterChange[], tick: number): BarPosition {
  const s = segmentForTick(segments(ppq, meterMap), Math.max(0, tick));
  const rel = Math.max(0, tick) - s.tick;
  const barsIn = Math.floor(rel / s.barTicks);
  const inBar = rel - barsIn * s.barTicks;
  const bt = beatTicks(ppq, s.den);
  const beat = Math.floor(inBar / bt);
  return { bar: s.bar + barsIn, beat, tickInBeat: inBar - beat * bt, meter: { num: s.num, den: s.den } };
}

/** Bar index containing `tick`. */
export const tickToBar = (ppq: number, meterMap: MeterChange[], tick: number) =>
  tickToPosition(ppq, meterMap, tick).bar;

/** Nearest bar line to `tick`. */
export function snapToBar(ppq: number, meterMap: MeterChange[], tick: number): number {
  const bar = tickToBar(ppq, meterMap, tick);
  const a = barToTick(ppq, meterMap, bar);
  const b = barToTick(ppq, meterMap, bar + 1);
  return tick - a < b - tick ? a : b;
}

/** The first `max` beats before `endTick`, from the start. */
export function beatLines(ppq: number, meterMap: MeterChange[], endTick: number, max: number): number[] {
  const out: number[] = [];
  for (let bar = 0; out.length < max; bar++) {
    const start = barToTick(ppq, meterMap, bar);
    const { num, den } = meterAtBar(meterMap, bar);
    for (let b = 0; b < num && out.length < max; b++) {
      const tick = start + b * beatTicks(ppq, den);
      if (tick >= endTick) return out;
      out.push(tick);
    }
  }
  return out;
}

/** Bar lines (with meter) covering [0, endTick]. */
export function barLines(ppq: number, meterMap: MeterChange[], endTick: number) {
  const out: { bar: number; tick: number; meter: Meter }[] = [];
  for (let bar = 0; ; bar++) {
    const tick = barToTick(ppq, meterMap, bar);
    if (tick > endTick) break;
    out.push({ bar, tick, meter: meterAtBar(meterMap, bar) });
  }
  return out;
}

export function bpmAt(tempoMap: TempoChange[], tick: number): number {
  const map = normalizeTempoMap(tempoMap);
  let bpm = map[0].bpm;
  for (const t of map) if (t.tick <= tick) bpm = t.bpm;
  return bpm;
}

export function tickToSeconds(ppq: number, tempoMap: TempoChange[], tick: number): number {
  const map = normalizeTempoMap(tempoMap);
  let secs = 0;
  for (let i = 0; i < map.length; i++) {
    const start = map[i].tick;
    if (start >= tick) break;
    const end = Math.min(tick, map[i + 1]?.tick ?? Infinity);
    secs += ((end - start) / ppq) * (60 / map[i].bpm);
  }
  return secs;
}

export function formatPosition(p: BarPosition, ppq: number): string {
  const sixteenth = Math.floor(p.tickInBeat / (beatTicks(ppq, p.meter.den) / 4));
  return `${p.bar + 1}.${p.beat + 1}.${sixteenth + 1}`;
}

export function formatSeconds(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** Nearest beat (per the meter in effect) to `tick`. */
export function snapToBeat(ppq: number, meterMap: MeterChange[], tick: number): number {
  const p = tickToPosition(ppq, meterMap, tick);
  const bt = beatTicks(ppq, p.meter.den);
  const beatStart = Math.max(0, tick) - p.tickInBeat;
  return p.tickInBeat < bt / 2 ? beatStart : beatStart + bt;
}

export type SnapMode = "bar" | "beat" | "16th" | "off";

/** Grid size in ticks around `tick` for a snap mode (bar length follows the meter). */
export function gridTicks(ppq: number, meterMap: MeterChange[], tick: number, mode: SnapMode): number {
  const p = tickToPosition(ppq, meterMap, tick);
  switch (mode) {
    case "bar":
      return barTicksFor(ppq, p.meter);
    case "beat":
      return beatTicks(ppq, p.meter.den);
    case "16th":
      return ppq / 4;
    case "off":
      return 1;
  }
}

/** Nearest grid line to `tick`, measured from the start of its bar. */
export function snapTick(ppq: number, meterMap: MeterChange[], tick: number, mode: SnapMode): number {
  const t = Math.max(0, tick);
  if (mode === "off") return Math.round(t);
  if (mode === "bar") return snapToBar(ppq, meterMap, t);
  const bar = tickToBar(ppq, meterMap, t);
  const barStart = barToTick(ppq, meterMap, bar);
  const barEnd = barToTick(ppq, meterMap, bar + 1);
  const g = gridTicks(ppq, meterMap, t, mode);
  return Math.min(barEnd, barStart + Math.round((t - barStart) / g) * g);
}
