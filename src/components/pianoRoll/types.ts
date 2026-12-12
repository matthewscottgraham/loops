// Shapes and sizes shared by the piano roll's editor, gestures and drawing.

import type { Note } from "../../model/types";

export const RULER_H = 22;
export const VEL_H = 72;
export const VEL_H_COMPACT = 44;
/** The velocity lane collapsed to its header bar. */
export const VEL_BAR_H = 26;
export const VEL_BAR_H_COMPACT = 32;
/** How long a finger rests on empty space before a drag selects instead of scrolling. */
export const HOLD_MS = 400;
export const DRAG_THRESHOLD = 3;
export const DOUBLE_CLICK_MS = 350;

/** A gesture in progress: drawn as a preview, applied to the project on release. */
export type Drag =
  | { kind: "move"; ids: string[]; dTick: number; dPitch: number; copy: boolean }
  | { kind: "resize"; ids: string[]; edge: "start" | "end"; dTick: number }
  | { kind: "draw"; note: Note }
  | { kind: "marquee"; x0: number; y0: number; x1: number; y1: number; base: string[] }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "velocity"; values: Record<string, number> }
  | { kind: "length"; tick: number }
  | { kind: "chord"; notes: Note[] };

export interface Geometry {
  ppq: number;
  ppt: number; // pixels per tick
  rowH: number;
  barT: number;
  beatT: number;
  gridT: number;
  L: number;
  contentW: number;
  contentH: number;
  keysW: number;
}

export interface Hit {
  note: Note;
  zone: "body" | "start" | "end";
}

/** Another track's note, drawn faintly behind the loop for reference. */
export interface GhostNote {
  startTick: number;
  durationTicks: number;
  pitch: number;
  color: string;
}
