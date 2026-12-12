// Pure piano-roll helpers: hit-testing, selection, and what to draw while a
// gesture is in progress. No DOM or store access, so they can be tested alone.

import { produce } from "immer";
import { coarsePointer } from "../../compact";
import { clipNotes } from "../../model/compile";
import { addNote, copyNotes, moveNotes, resizeNotes } from "../../model/notes";
import type { Note, Project } from "../../model/types";
import type { Drag, Geometry, GhostNote, Hit } from "./types";

export const pitchAtY = (y: number, g: Geometry) => Math.max(0, Math.min(127, 127 - Math.floor(y / g.rowH)));

/** Shortest note a gesture may leave behind. */
export const minLength = (g: Geometry) => Math.max(10, Math.min(g.gridT, g.ppq / 8));

/** The note under content point (x, y), and which part of it: the topmost wins. */
export function hitTest(notes: Note[], x: number, y: number, g: Geometry, coarse = coarsePointer): Hit | null {
  const pitch = pitchAtY(y, g);
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.pitch !== pitch) continue;
    const x0 = n.startTick * g.ppt;
    const x1 = (n.startTick + n.durationTicks) * g.ppt;
    if (x < x0 || x >= x1) continue;
    const w = x1 - x0;
    // Fingers get wider edge zones (still leaving the middle to move the note).
    const z = coarse ? 2 : 1;
    if (w >= 14 * z && x >= x1 - 6 * z) return { note: n, zone: "end" };
    if (w >= 14 * z && x < x0 + 4 * z) return { note: n, zone: "start" };
    if (w >= 8 && w < 14 * z && x >= x0 + w / 2) return { note: n, zone: "end" };
    return { note: n, zone: "body" };
  }
  return null;
}

/**
 * Notes other tracks play while this clip's loop plays its first pass (and
 * `spanTicks` on), in pattern ticks. Drum loops see other drum tracks;
 * instrument loops see other instruments. Muted tracks are left out.
 */
export function otherTrackNotes(project: Project, clipId: string, spanTicks: number): GhostNote[] {
  const clip = project.clips.find((c) => c.id === clipId);
  const pattern = clip && project.patterns[clip.patternId];
  const self = clip && project.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !pattern || !self || pattern.lengthTicks <= 0) return [];
  const passStart = clip.startTick - (clip.offsetTicks % pattern.lengthTicks);
  const out: GhostNote[] = [];
  for (const t of project.tracks) {
    if (t.id === self.id || t.mute || t.isDrum !== self.isDrum) continue;
    for (const c of project.clips) {
      if (c.trackId !== t.id || c.muted || c.startTick >= passStart + spanTicks || c.startTick + c.lengthTicks <= passStart) continue;
      const pat = project.patterns[c.patternId];
      if (!pat) continue;
      for (const n of clipNotes(c, pat, project, t.isDrum)) {
        const rel = n.tick - passStart;
        if (rel + n.duration <= 0 || rel >= spanTicks) continue;
        out.push({ startTick: rel, durationTicks: n.duration, pitch: n.pitch, color: t.color });
      }
    }
  }
  return out;
}

/** The pattern's notes with an in-progress drag applied. */
export function displayNotes(project: Project, patternId: string, drag: Drag | null): Note[] {
  const base = project.patterns[patternId]?.notes ?? [];
  if (!drag) return base;
  switch (drag.kind) {
    case "move":
      return produce(project, (d) => {
        if (drag.copy) copyNotes(d, patternId, drag.ids, drag.dTick, drag.dPitch, drag.ids.map((id) => `${id}~copy`));
        else moveNotes(d, patternId, drag.ids, drag.dTick, drag.dPitch);
      }).patterns[patternId].notes;
    case "resize":
      return produce(project, (d) => resizeNotes(d, patternId, drag.ids, drag.edge, drag.dTick)).patterns[patternId].notes;
    case "draw":
      return produce(project, (d) => void addNote(d, patternId, drag.note, drag.note.id)).patterns[patternId].notes;
    case "erase":
      return base.filter((n) => !drag.ids.has(n.id));
    case "velocity":
      return base.map((n) => (n.id in drag.values ? { ...n, velocity: drag.values[n.id] } : n));
    case "chord":
      return [...base, ...drag.notes];
    default:
      return base;
  }
}

/** Which notes to draw as selected while a drag is in progress. */
export function selectionWithDrag(selected: string[], drag: Drag | null): Set<string> {
  if (drag?.kind === "move" && drag.copy) return new Set(drag.ids.map((id) => `${id}~copy`));
  if (drag?.kind === "draw") return new Set([drag.note.id]);
  if (drag?.kind === "chord") return new Set(drag.notes.map((n) => n.id));
  return new Set(selected);
}

export function marqueeSelection(notes: Note[], m: { x0: number; y0: number; x1: number; y1: number; base: string[] }, g: Geometry): string[] {
  const [l, r] = [Math.min(m.x0, m.x1), Math.max(m.x0, m.x1)];
  const [t, b] = [Math.min(m.y0, m.y1), Math.max(m.y0, m.y1)];
  const hits = notes.filter((n) => {
    const x0 = n.startTick * g.ppt;
    const x1 = (n.startTick + n.durationTicks) * g.ppt;
    const y0 = (127 - n.pitch) * g.rowH;
    return x1 > l && x0 < r && y0 + g.rowH > t && y0 < b;
  });
  return [...new Set([...m.base, ...hits.map((n) => n.id)])];
}
