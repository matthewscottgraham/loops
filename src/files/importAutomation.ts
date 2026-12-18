// MIDI import: a channel's controller changes → the track's mixer settings
// and automation lanes. A controller that never changes sets the track's
// slider; one that changes becomes a lane. MIDI values hold until the next
// change, so a value held for a while and then left becomes a held point (a
// jump stays a jump); closely spaced changes are a ramp, thinned to the few
// points that stay within one controller step of it.

import { normalizePoints } from "../model/automation";
import { DEFAULT_REVERB, PPQ, type AutoParam, type AutoPoint, type Track } from "../model/types";
import { panFrom7bit } from "./importCommon";

/** A controller change at PPQ 960. */
export interface ControlEvent {
  tick: number;
  controller: number;
  value: number;
}

export interface ImportedMix {
  volume: number;
  pan: number;
  reverb?: number;
  chorus?: number;
  automation?: Track["automation"];
  /** Changing controllers a drum track can't follow (they share channel 10). */
  drumLosses: AutoParam[];
  /** Lanes too dense to keep. */
  dropped: AutoParam[];
}

/** Longer than this between changes, a value counts as held (a 32nd note). */
const HOLD = PPQ / 8;
/** How far a thinned ramp may stray from the file's values. */
const TOLERANCE = 1 / 127;
const MAX_POINTS = 10_000;
/** Track volume when the file never sets CC7 (as before automation). */
const DEFAULT_VOLUME = 0.8;

interface Step {
  tick: number;
  value: number;
}

/** One controller's changes: sorted, the last value at a tick wins, repeats dropped. */
export function series(events: ControlEvent[], controller: number): Step[] {
  const sorted = events.filter((e) => e.controller === controller).map((e, i) => ({ ...e, i }));
  sorted.sort((a, b) => a.tick - b.tick || a.i - b.i);
  const out: Step[] = [];
  for (const e of sorted) {
    const v = Math.max(0, Math.min(127, e.value));
    if (out.length && out[out.length - 1].tick === e.tick) out[out.length - 1].value = v;
    else out.push({ tick: e.tick, value: v });
    // A value set back to what it was before this tick is no change.
    if (out.length > 1 && out[out.length - 1].value === out[out.length - 2].value) out.pop();
  }
  return out;
}

/** Reads a step series' held value at rising ticks, in one pass. */
function reader(s: Step[], before: number) {
  let i = 0;
  let v = before;
  return (tick: number) => {
    while (i < s.length && s[i].tick <= tick) v = s[i++].value;
    return v;
  };
}

/**
 * A step series (values 0–1, the first at tick 0) as lane points: a value
 * held past HOLD before a jump of more than one step becomes a held point;
 * runs of ramp points are thinned.
 */
export function stepsToPoints(s: Step[]): AutoPoint[] {
  const raw: AutoPoint[] = s.map((p, i) => {
    const next = s[i + 1];
    const step = !!next && next.tick - p.tick > HOLD && Math.abs(next.value - p.value) > 1.5 / 127;
    return step ? { tick: p.tick, value: p.value, step } : { tick: p.tick, value: p.value };
  });
  // Thin each run of ramp points; a held point ends a run.
  const out: AutoPoint[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].step || i === raw.length - 1) {
      out.push(...thin(raw.slice(start, i + 1)));
      start = i + 1;
    }
  }
  return out;
}

/** Ramer–Douglas–Peucker on a ramp, measured vertically; keeps both ends. */
function thin(run: AutoPoint[]): AutoPoint[] {
  if (run.length <= 2) return run;
  const keep = new Uint8Array(run.length);
  keep[0] = keep[run.length - 1] = 1;
  const stack: [number, number][] = [[0, run.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = run[a];
    const pb = run[b];
    let worst = -1;
    let far = TOLERANCE;
    for (let i = a + 1; i < b; i++) {
      const line = pa.value + ((pb.value - pa.value) * (run[i].tick - pa.tick)) / (pb.tick - pa.tick);
      const d = Math.abs(run[i].value - line);
      if (d > far) {
        far = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return run.filter((_, i) => keep[i]);
}

/** Start a lane at tick 0 with the controller's default if the file changes it only later. */
function fromZero(s: Step[], def: number): Step[] {
  return s.length && s[0].tick > 0 ? [{ tick: 0, value: def }, ...s] : s;
}

const LANE_FOR: [number, AutoParam, number][] = [
  [10, "pan", 64],
  [91, "reverb", Math.round(DEFAULT_REVERB * 127)],
  [93, "chorus", 0],
  [1, "vibrato", 0],
];

export function mixFromControls(events: ControlEvent[], isDrum: boolean): ImportedMix {
  const automation: Partial<Record<AutoParam, AutoPoint[]>> = {};
  const drumLosses: AutoParam[] = [];
  const dropped: AutoParam[] = [];
  const setLane = (param: AutoParam, s: Step[]) => {
    const points = normalizePoints(stepsToPoints(s));
    if (points.length > MAX_POINTS) dropped.push(param);
    else automation[param] = points;
  };

  // Pan, the sends and modulation: a lane if they change, else the setting.
  const settings: Partial<Record<AutoParam, number>> = {};
  for (const [cc, param, def] of LANE_FOR) {
    const s = series(events, cc);
    if (!s.length) continue;
    settings[param] = s[0].value;
    const changes = s.length > 1 || (param === "vibrato" && s[0].value > 0);
    if (!changes) continue;
    if (isDrum) {
      if (param !== "vibrato") drumLosses.push(param);
      continue;
    }
    setLane(param, fromZero(s, def).map((p) => ({ tick: p.tick, value: p.value / 127 })));
  }

  // Volume: the loudest CC7 sets the track, the lane is CC7 relative to it
  // times CC11 expression. A level that never changes folds into the track.
  const cc7 = series(events, 7);
  const cc11 = series(events, 11);
  const before7 = DEFAULT_VOLUME * 127;
  // Before the first CC7 the default level plays, unless the first is at tick 0.
  const max7 = cc7.reduce((m, p) => Math.max(m, p.value), cc7[0]?.tick === 0 ? 0 : before7);
  let volume = max7 / 127;
  if (max7 > 0) {
    const ticks = [...new Set([0, ...cc7.map((p) => p.tick), ...cc11.map((p) => p.tick)])].sort((a, b) => a - b);
    const at7 = reader(cc7, before7);
    const at11 = reader(cc11, 127);
    const level: Step[] = [];
    for (const tick of ticks) {
      const value = (at7(tick) / max7) * (at11(tick) / 127);
      if (!level.length || Math.abs(level[level.length - 1].value - value) > 1e-9) level.push({ tick, value });
    }
    if (level.length === 1) volume *= level[0].value;
    else setLane("volume", level);
  }

  return {
    volume,
    pan: settings.pan !== undefined ? panFrom7bit(settings.pan) : 0,
    reverb: settings.reverb !== undefined ? settings.reverb / 127 : undefined,
    chorus: settings.chorus !== undefined ? settings.chorus / 127 : undefined,
    automation: Object.keys(automation).length ? automation : undefined,
    drumLosses,
    dropped,
  };
}
