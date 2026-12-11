// Dragging something out of a side panel (a loop, a chord) onto an editor,
// with a finger as well as a mouse. HTML drag and drop doesn't work on an
// iPhone, so this follows the pointer itself and floats a label under it.
//
// The panels scroll with one finger, so on touch the drag only starts when
// the finger moves sideways (towards the editor); moving along the panel
// scrolls it as usual (the item needs `touch-action: pan-y`). A finger held
// still still opens the item's menu (touch.ts turns it into a right-click).

import { holdTouchScroll } from "./touch";

const START_PX = 8;

export interface DragOutOptions {
  /** Text on the floating label. */
  label: string;
  /** Accent for the label's edge (a track colour). */
  color?: string;
  /** The label is about to show; return false to refuse the drag. */
  onStart?: () => boolean | void;
  /** The pointer moved while dragging (client coordinates). */
  onMove: (x: number, y: number) => void;
  /** Released while dragging. */
  onDrop: (x: number, y: number) => void;
  /** The drag ended without a drop (cancelled by the system or Esc). */
  onCancel: () => void;
}

/** Call from the item's pointerdown. Does nothing until the pointer moves far enough. */
export function startDragOut(e: React.PointerEvent, opts: DragOutOptions) {
  if (e.button !== 0) return;
  const id = e.pointerId;
  const touch = e.pointerType !== "mouse";
  const x0 = e.clientX;
  const y0 = e.clientY;
  let ghost: HTMLDivElement | null = null;
  let done = false;

  const place = (x: number, y: number) => {
    if (ghost) ghost.style.transform = `translate(${x}px, ${y}px) translate(-50%, ${touch ? "-150%" : "-130%"})`;
  };

  const finish = () => {
    done = true;
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    ghost?.remove();
    if (ghost) {
      holdTouchScroll(false);
      // The release also sends a click to whatever is under it; it isn't one.
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, true);
      setTimeout(() => window.removeEventListener("click", swallow, true), 400);
    }
  };

  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id || done) return;
    if (!ghost) {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (Math.hypot(dx, dy) < START_PX) return;
      // Along the panel: a scroll, not a drag.
      if (touch && Math.abs(dy) > Math.abs(dx)) return finish();
      if (opts.onStart?.() === false) return finish();
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.textContent = opts.label;
      if (opts.color) ghost.style.borderLeftColor = opts.color;
      document.body.appendChild(ghost);
      holdTouchScroll(true);
    }
    ev.preventDefault();
    place(ev.clientX, ev.clientY);
    opts.onMove(ev.clientX, ev.clientY);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    const dragging = !!ghost;
    finish();
    if (dragging) opts.onDrop(ev.clientX, ev.clientY);
  };
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    const dragging = !!ghost;
    finish();
    if (dragging) opts.onCancel();
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !ghost) return;
    ev.stopPropagation();
    finish();
    opts.onCancel();
  };

  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
}

/**
 * Where drags can land. The editors register themselves while they're on
 * screen; the panels look here to show and make the drop.
 */
export const dropTargets: {
  /** The arrangement's track lanes: a loop. */
  loop: LoopDropTarget | null;
  /** The piano roll's grid: a chord. */
  chord: ChordDropTarget | null;
  /** The Chords view's chord lane: a chord. */
  chordPart: ChordPartDropTarget | null;
} = { loop: null, chord: null, chordPart: null };

export interface ChordPartDropTarget {
  /** The tick (in the pattern) under the point, or null if it isn't over the chord lane. */
  at(x: number, y: number): number | null;
  /** Show where the chord would go, or clear it. */
  preview(part: import("./model/types").ChordPart | null): void;
}

export interface LoopDropTarget {
  /** Show where the loop would land (null: not over a lane). Returns whether it's over one. */
  hover(x: number, y: number, patternId: string | null): boolean;
  /** Place the loop at the point; false if it isn't over a lane. */
  drop(x: number, y: number, patternId: string): boolean;
}

export interface ChordDropTarget {
  /** The tick (in the pattern) and pitch under the point, or null if it isn't over the grid. */
  at(x: number, y: number): { tick: number; pitch: number } | null;
  /** Show notes (pattern ticks) as a preview, or clear it. */
  preview(notes: { pitch: number; startTick: number; durationTicks: number; velocity: number }[] | null): void;
}
