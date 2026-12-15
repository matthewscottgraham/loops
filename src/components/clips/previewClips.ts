// Pure helpers for the track lanes: the clip drag preview, and snapping.

import { produce } from "immer";
import { mergeSpans, type Span } from "../../model/automation";
import { automationFollows, clampMove, resizeClip } from "../../model/clips";
import { gridTicks, snapTick, type SnapMode } from "../../model/time";
import type { Clip, Project } from "../../model/types";

/** A clip gesture in progress, drawn as a preview and applied on release. */
export type Drag =
  | { kind: "move"; ids: string[]; dTick: number; dTrack: number; copy: boolean }
  | { kind: "resize"; id: string; tick: number; min: number };

export interface DisplayClip extends Clip {
  ghost?: boolean;
  dragging?: boolean;
}

export interface Preview {
  clips: DisplayClip[];
  patterns: Project["patterns"];
}

/** The lanes as they should be drawn, including the live drag preview (a resize changes linked clips and the loop too). */
export function previewLanes(p: Project, drag: Drag | null): Preview {
  if (drag?.kind !== "resize") return { clips: previewClips(p, drag), patterns: p.patterns };
  const after = produce(p, (d) => resizeClip(d, drag.id, drag.tick, drag.min));
  return { clips: after.clips.map((c) => (c.id === drag.id ? { ...c, dragging: true } : c)), patterns: after.patterns };
}

function previewClips(p: Project, drag: Exclude<Drag, { kind: "resize" }> | null): DisplayClip[] {
  if (!drag) return p.clips;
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

/** Spans of automation a clip drag will carry, by track: where they come from and where they land. */
export type Carry = { from: Span[]; to: Span[] };

/** For a move or copy drag with "automation follows clips" on: the spans each track's lanes will carry. */
export function carriedSpans(p: Project, drag: Drag | null): Map<string, Carry> {
  const out = new Map<string, Carry>();
  if (drag?.kind !== "move" || !automationFollows(p)) return out;
  const d = clampMove(p, drag.ids, drag.dTick, drag.dTrack);
  if (d.deltaTick === 0) return out;
  for (const t of p.tracks) {
    const from = mergeSpans(p.clips.filter((c) => c.trackId === t.id && drag.ids.includes(c.id)).map((c) => ({ start: c.startTick, end: c.startTick + c.lengthTicks })));
    if (from.length) out.set(t.id, { from, to: from.map((s) => ({ start: s.start + d.deltaTick, end: s.end + d.deltaTick })) });
  }
  return out;
}
