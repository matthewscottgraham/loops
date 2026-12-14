// What an export plays: the song (or a stretch of it) as a PlaybackModel
// starting at tick 0. MIDI and audio export both use it, so they pick the
// same notes.

import { compileProject } from "../model/compile";
import { barToTick, bpmAt, meterAtBar, tickToBar } from "../model/time";
import type { MeterChange, Project, TempoChange } from "../model/types";
import type { MasterControl, PlaybackControl, PlaybackModel } from "../engine/types";

/** A stretch of the song, in ticks; exported starting at tick 0. */
export interface ExportRange {
  startTick: number;
  endTick: number;
}

/**
 * The song, or just `range` of it moved to start at 0, played once through
 * (no loop region). Notes are cut at the range's end; mute and solo are kept
 * for the caller to apply.
 */
export function exportModel(project: Project, range?: ExportRange): PlaybackModel {
  const model = compileProject(range ? sliceMaps(project, range) : project);
  model.loopRegion = null;
  if (range) {
    const { startTick: a, endTick: b } = range;
    for (const t of model.tracks) {
      t.notes = t.notes
        .filter((n) => n.tick >= a && n.tick < b)
        .map((n) => ({ ...n, tick: n.tick - a, duration: Math.min(n.duration, b - n.tick) }));
      if (t.controls?.length) t.controls = sliceControls(t.controls, a, b);
    }
    if (model.masterControls?.length) model.masterControls = sliceMasterControls(model.masterControls, a, b);
    model.endTick = b - a;
  }
  return model;
}

/** Controls inside [a, b) moved to start at 0, each controller starting at its value at `a`. */
export function sliceControls(controls: PlaybackControl[], a: number, b: number): PlaybackControl[] {
  const start = new Map<number, number>();
  for (const c of controls) if (c.tick <= a) start.set(c.controller, c.value);
  const out: PlaybackControl[] = [...start].map(([controller, value]) => ({ tick: 0, controller, value }));
  for (const c of controls) if (c.tick > a && c.tick < b) out.push({ ...c, tick: c.tick - a });
  return out;
}

/** Master controls inside [a, b) moved to start at 0, each filter starting at its value at `a`. */
export function sliceMasterControls(controls: MasterControl[], a: number, b: number): MasterControl[] {
  const start = new Map<MasterControl["param"], number>();
  for (const c of controls) if (c.tick <= a) start.set(c.param, c.value);
  const out: MasterControl[] = [...start].map(([param, value]) => ({ tick: 0, param, value }));
  for (const c of controls) if (c.tick > a && c.tick < b) out.push({ ...c, tick: c.tick - a });
  return out;
}

/**
 * The project with its tempo and meter maps cut to start at `range.startTick`
 * (clips are left alone; the caller shifts the notes).
 */
export function sliceMaps(project: Project, { startTick, endTick }: ExportRange): Project {
  const { ppq, meterMap, tempoMap } = project;
  const tempo: TempoChange[] = [{ tick: 0, bpm: bpmAt(tempoMap, startTick) }];
  for (const t of tempoMap) if (t.tick > startTick && t.tick < endTick) tempo.push({ tick: t.tick - startTick, bpm: t.bpm });
  const startBar = tickToBar(ppq, meterMap, startTick);
  const first = meterAtBar(meterMap, startBar);
  const meter: MeterChange[] = [{ bar: 0, num: first.num, den: first.den }];
  for (const m of meterMap) if (m.bar > startBar && barToTick(ppq, meterMap, m.bar) < endTick) meter.push({ ...m, bar: m.bar - startBar });
  return { ...project, tempoMap: tempo, meterMap: meter };
}
