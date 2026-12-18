// Canvas drawing for the piano roll: the note grid, keyboard, ruler and
// velocity lane. Each function redraws its whole canvas from the values given.

import { GM_DRUM_NAMES } from "../../model/gm";
import { drumName } from "../../model/drumKit";
import { inScale, isBlackKey, pitchName, type Key } from "../../model/scales";
import type { Note } from "../../model/types";
import type { RollTarget } from "../../state/roll";
import { rollColors } from "./colors";
import { RULER_H, VEL_H, type Drag, type Geometry, type GhostNote } from "./types";

function prepare(canvas: HTMLCanvasElement | null, w: number, h: number) {
  if (!canvas || w <= 0 || h <= 0) return null;
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}


function verticalLines(ctx: CanvasRenderingContext2D, w: number, h: number, sx: number, g: Geometry) {
  const COLORS = rollColors();
  const step = g.gridT > 1 && g.gridT * g.ppt >= 5 ? g.gridT : g.beatT * g.ppt >= 5 ? g.beatT : g.barT;
  const first = Math.floor(sx / g.ppt / step) * step;
  for (let t = first; t * g.ppt - sx < w; t += step) {
    const x = Math.round(t * g.ppt - sx) + 0.5;
    ctx.strokeStyle = t % g.barT === 0 ? COLORS.barLine : t % g.beatT === 0 ? COLORS.beatLine : COLORS.gridLine;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
}

/** Everything the note grid shows in one frame. */
export interface GridScene {
  /** Canvas size in CSS pixels. */
  size: { w: number; h: number };
  scrollX: number;
  scrollY: number;
  geo: Geometry;
  target: RollTarget;
  /** The pattern's notes, with any drag applied. */
  notes: Note[];
  selected: Set<string>;
  key: Key | null;
  drag: Drag | null;
  playTick: number | null;
  insertTick: number;
  /** Other tracks' notes, drawn faintly behind. */
  ghosts: GhostNote[];
  /** What the Chord tool would add at the insert marker: dashed outlines over the notes. */
  pending: GhostNote[];
}

export function drawGrid(canvas: HTMLCanvasElement | null, scene: GridScene) {
  const COLORS = rollColors();
  const { size: s, scrollX: sx, scrollY: sy, geo: g, target: t, notes, selected, key, drag, playTick, insertTick, ghosts, pending } = scene;
  const ctx = prepare(canvas, s.w, s.h);
  if (!ctx) return;
  const top = Math.max(0, Math.floor(sy / g.rowH));
  const bottom = Math.min(127, Math.ceil((sy + s.h) / g.rowH));
  // Rows.
  for (let row = top; row <= bottom; row++) {
    const pitch = 127 - row;
    const y = row * g.rowH - sy;
    const scaleRow = key ? inScale(pitch, key) : false;
    ctx.fillStyle = key && !scaleRow ? COLORS.outOfScale : isBlackKey(pitch) ? COLORS.black : COLORS.white;
    ctx.fillRect(0, y, s.w, g.rowH);
    if (scaleRow) {
      // In the key: a shade lighter, so the scale reads at a glance.
      ctx.fillStyle = COLORS.inScale;
      ctx.fillRect(0, y, s.w, g.rowH);
    }
    if (key && (((pitch - key.root) % 12) + 12) % 12 === 0) {
      ctx.fillStyle = COLORS.root;
      ctx.fillRect(0, y, s.w, g.rowH);
    }
    ctx.fillStyle = pitch % 12 === 0 ? COLORS.octave : COLORS.rowLine;
    ctx.fillRect(0, y + g.rowH - 1, s.w, 1);
  }
  ctx.lineWidth = 1;
  verticalLines(ctx, s.w, s.h, sx, g);

  // Outside the loop.
  const loopX = (drag?.kind === "length" ? drag.tick : g.L) * g.ppt - sx;
  if (loopX < s.w) {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(Math.max(0, loopX), 0, s.w, s.h);
    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(Math.round(loopX) - 1, 0, 2, s.h);
  }

  // Other tracks, faintly, behind this loop's notes.
  for (const n of ghosts) {
    const x = n.startTick * g.ppt - sx;
    const w = Math.max(2, n.durationTicks * g.ppt - 1);
    if (x > s.w || x + w < 0) continue;
    const y = (127 - n.pitch) * g.rowH - sy;
    if (y > s.h || y + g.rowH < 0) continue;
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = n.color;
    ctx.fillRect(x, y + 2, w, g.rowH - 4);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = n.color;
    ctx.strokeRect(Math.round(x) + 0.5, Math.round(y + 2) + 0.5, Math.max(1, Math.round(w) - 1), g.rowH - 5);
  }
  ctx.globalAlpha = 1;

  // Notes.
  const color = t.track.color;
  ctx.font = "11px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  const L = drag?.kind === "length" ? drag.tick : g.L;
  for (const n of notes) {
    const x = n.startTick * g.ppt - sx;
    const w = Math.max(2, n.durationTicks * g.ppt - 1);
    if (x > s.w || x + w < 0) continue;
    const y = (127 - n.pitch) * g.rowH - sy;
    if (y > s.h || y + g.rowH < 0) continue;
    const sel = selected.has(n.id);
    const outside = n.startTick >= L;
    ctx.globalAlpha = outside ? 0.3 : 0.45 + (0.55 * n.velocity) / 127;
    ctx.fillStyle = sel ? lighten(color) : color;
    ctx.fillRect(x, y + 1, w, g.rowH - 2);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = sel ? COLORS.playhead : "rgba(0,0,0,0.45)";
    ctx.strokeRect(Math.round(x) + 0.5, Math.round(y + 1) + 0.5, Math.max(1, Math.round(w) - 1), g.rowH - 3);
    if (w > 30 && g.rowH >= 12) {
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillText(t.track.isDrum ? (GM_DRUM_NAMES[n.pitch] ? drumName(n.pitch) : pitchName(n.pitch)) : pitchName(n.pitch), x + 3, y + g.rowH / 2, w - 5);
    }
  }

  // The Chord tool's chord or arpeggio, where Add would put it (not while one is being dragged in).
  if (drag?.kind !== "chord" && pending.length) {
    ctx.setLineDash([3, 2]);
    for (const n of pending) {
      const x = n.startTick * g.ppt - sx;
      const w = Math.max(2, n.durationTicks * g.ppt - 1);
      if (x > s.w || x + w < 0) continue;
      const y = (127 - n.pitch) * g.rowH - sy;
      if (y > s.h || y + g.rowH < 0) continue;
      ctx.globalAlpha = 0.2;
      ctx.fillStyle = n.color;
      ctx.fillRect(x, y + 1, w, g.rowH - 2);
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = n.color;
      ctx.strokeRect(Math.round(x) + 0.5, Math.round(y + 1) + 0.5, Math.max(1, Math.round(w) - 1), g.rowH - 3);
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  // Selection box.
  if (drag?.kind === "marquee") {
    ctx.fillStyle = COLORS.accentSoft;
    ctx.strokeStyle = COLORS.accent;
    const x = Math.min(drag.x0, drag.x1) - sx;
    const y = Math.min(drag.y0, drag.y1) - sy;
    ctx.fillRect(x, y, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
    ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
  }

  // Paste point and playhead.
  const ix = Math.round(insertTick * g.ppt - sx) + 0.5;
  ctx.strokeStyle = COLORS.insert;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(ix, 0);
  ctx.lineTo(ix, s.h);
  ctx.stroke();
  ctx.setLineDash([]);
  if (playTick !== null) {
    ctx.fillStyle = COLORS.playhead;
    ctx.fillRect(Math.round(playTick * g.ppt - sx), 0, 1.5, s.h);
  }
}

export function drawKeys(canvas: HTMLCanvasElement | null, w: number, h: number, sy: number, g: Geometry, key: Key | null, isDrum: boolean, sounding: number | null) {
  const COLORS = rollColors();
  const ctx = prepare(canvas, w, h);
  if (!ctx) return;
  ctx.font = "11px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  const top = Math.max(0, Math.floor(sy / g.rowH));
  const bottom = Math.min(127, Math.ceil((sy + h) / g.rowH));
  for (let row = top; row <= bottom; row++) {
    const pitch = 127 - row;
    const y = row * g.rowH - sy;
    const black = isBlackKey(pitch);
    if (isDrum) {
      ctx.fillStyle = pitch === sounding ? COLORS.accent : GM_DRUM_NAMES[pitch] ? COLORS.drumRow : COLORS.drumRowEmpty;
      ctx.fillRect(0, y, w, g.rowH);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(0, y + g.rowH - 1, w, 1);
      if (g.rowH >= 11 && GM_DRUM_NAMES[pitch]) {
        ctx.fillStyle = COLORS.text;
        ctx.fillText(drumName(pitch), 4, y + g.rowH / 2, w - 8);
      }
      continue;
    }
    ctx.fillStyle = pitch === sounding ? COLORS.accent : black ? COLORS.keyBlack : key && !inScale(pitch, key) ? COLORS.keyWhiteOut : COLORS.keyWhite;
    ctx.fillRect(0, y, black ? w * 0.62 : w, g.rowH);
    if (black) {
      ctx.fillStyle = key && !inScale(pitch, key) ? COLORS.keyWhiteOut : COLORS.keyWhite;
      ctx.fillRect(w * 0.62, y, w * 0.38, g.rowH);
    }
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.fillRect(0, y + g.rowH - 1, w, 1);
    if (pitch % 12 === 0 && g.rowH >= 11) {
      ctx.fillStyle = COLORS.keyBlack;
      ctx.fillText(pitchName(pitch), w - 26, y + g.rowH / 2);
    }
  }
}

export function drawRuler(canvas: HTMLCanvasElement | null, w: number, sx: number, g: Geometry, L: number, insertTick: number, playTick: number | null) {
  const COLORS = rollColors();
  const ctx = prepare(canvas, w, RULER_H);
  if (!ctx) return;
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, 0, w, RULER_H);
  ctx.font = "11px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "top";
  const beatPx = g.beatT * g.ppt;
  const step = beatPx >= 6 ? g.beatT : g.barT;
  const first = Math.floor(sx / g.ppt / step) * step;
  for (let t = first; t * g.ppt - sx < w; t += step) {
    const x = Math.round(t * g.ppt - sx) + 0.5;
    const isBar = t % g.barT === 0;
    ctx.strokeStyle = isBar ? COLORS.rulerBar : COLORS.rulerTick;
    ctx.beginPath();
    ctx.moveTo(x, isBar ? 0 : RULER_H - 6);
    ctx.lineTo(x, RULER_H);
    ctx.stroke();
    if (isBar) {
      ctx.fillStyle = t >= L ? COLORS.muted : COLORS.text;
      ctx.fillText(String(t / g.barT + 1), x + 3, 3);
    }
  }
  const lx = L * g.ppt - sx;
  if (lx < w) {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(Math.max(0, lx), 0, w, RULER_H);
  }
  // Loop-end marker.
  ctx.fillStyle = COLORS.accent;
  ctx.beginPath();
  ctx.moveTo(lx, 0);
  ctx.lineTo(lx, RULER_H);
  ctx.lineTo(lx - 7, RULER_H);
  ctx.lineTo(lx - 7, RULER_H - 7);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(lx - 1, 0, 2, RULER_H);
  // Paste point.
  const ix = insertTick * g.ppt - sx;
  ctx.fillStyle = COLORS.insert;
  ctx.beginPath();
  ctx.moveTo(ix - 4, RULER_H - 6);
  ctx.lineTo(ix + 4, RULER_H - 6);
  ctx.lineTo(ix, RULER_H);
  ctx.closePath();
  ctx.fill();
  if (playTick !== null) {
    ctx.fillStyle = COLORS.playhead;
    ctx.fillRect(Math.round(playTick * g.ppt - sx), 0, 1.5, RULER_H);
  }
}

export function drawVelocity(canvas: HTMLCanvasElement | null, w: number, sx: number, g: Geometry, notes: Note[], selected: Set<string>, color: string) {
  const COLORS = rollColors();
  const H = canvas?.clientHeight || VEL_H; // shorter in the compact layout
  const ctx = prepare(canvas, w, H);
  if (!ctx) return;
  ctx.fillStyle = COLORS.velBg;
  ctx.fillRect(0, 0, w, H);
  ctx.lineWidth = 1;
  verticalLines(ctx, w, H, sx, g);
  ctx.fillStyle = COLORS.velGuide;
  ctx.fillRect(0, H - 3 - ((H - 8) * 100) / 127, w, 1);
  const ordered = [...notes].sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
  for (const n of ordered) {
    const x = Math.round(n.startTick * g.ppt - sx);
    if (x < -4 || x > w + 4) continue;
    const top = H - 3 - ((H - 8) * n.velocity) / 127;
    const sel = selected.has(n.id);
    ctx.fillStyle = sel ? COLORS.playhead : color;
    ctx.fillRect(x, top, 2, H - top);
    ctx.fillRect(x - 2, top - 1, 6, 3);
  }
}

function lighten(hex: string): string {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  const ch = (shift: number) => Math.round(((v >> shift) & 255) + (255 - ((v >> shift) & 255)) * 0.45);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}
