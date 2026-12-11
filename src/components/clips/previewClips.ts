// Pure helpers for the track lanes: the clip drag preview, and snapping.

import { clampMove } from "../../model/clips";
import { gridTicks, snapTick, type SnapMode } from "../../model/time";
import type { Clip, Project } from "../../model/types";

/** A clip gesture in progress, drawn as a preview and applied on release. */
export type Drag =
  | { kind: "move"; ids: string[]; dTick: number; dTrack: number; copy: boolean }
  | { kind: "resize"; id: string; edge: "start" | "end"; tick: number };

export interface DisplayClip extends Clip {
  ghost?: boolean;
  dragging?: boolean;
}

/** Clips as they should be drawn, including the live drag preview. */
export function previewClips(p: Project, drag: Drag | null): DisplayClip[] {
  if (!drag) return p.clips;
  if (drag.kind === "resize") {
    return p.clips.map((c) => {
      if (c.id !== drag.id) return c;
      const end = c.startTick + c.lengthTicks;
      if (drag.edge === "end") return { ...c, lengthTicks: Math.max(1, drag.tick - c.startTick), dragging: true };
      const start = Math.min(drag.tick, end - 1);
      return { ...c, startTick: start, lengthTicks: end - start, offsetTicks: c.offsetTicks + (start - c.startTick), dragging: true };
    });
  }
  const d = clampMove(p, drag.ids, drag.dTick, drag.dTrack);
  const shifted = (c: Clip): Clip => {
    const i = p.tracks.findIndex((t) => t.id === c.trackId) + d.deltaTrack;
    return { ...c, startTick: c.startTick + d.deltaTick, trackId: p.tracks[i]?.id ?? c.trackId };
  };
  if (drag.copy) {
    return [...p.clips, ...p.clips.filter((c) => drag.ids.includes(c.id)).map((c) => ({ ...shifted(c), id: `ghost:${c.id}`, ghost: true }))];
  }
  return p.clips.map((c) => (drag.ids.includes(c.id) ? { ...shifted(c), dragging: true } : c));
}

/** The grid position at or before `raw` ticks (the nearest tick with snapping off). */
export function snapAtOrBefore(p: Project, raw: number, mode: SnapMode): number {
  if (mode === "off") return Math.round(raw);
  return snapTick(p.ppq, p.meterMap, raw - gridTicks(p.ppq, p.meterMap, raw, mode) / 2, mode);
}
