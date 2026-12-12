// Pointer gestures in the track lanes: select, move (Alt = linked copy),
// resize (right edge repeats the loop, left edge trims) and marquee.
//
// There are no tool modes; the pointer decides. A mouse drag on empty lane
// draws a selection box (the wheel scrolls). A finger scrolls the song (the
// system does it, styles.css lets it): a tap selects a clip, a selected clip
// drags, and a long press opens the clip's menu (touch.ts). On empty lane a
// tap opens the lane's menu, and a finger held still a moment then drags a
// selection box.

import { useRef, useState, type RefObject } from "react";
import { copyClips, moveClips, resizeClip } from "../../model/clips";
import { gridTicks, snapTick } from "../../model/time";
import { newId } from "../../model/types";
import { useProject } from "../../state/project";
import { selectClips, selectTrack, toggleClipSelected, useView } from "../../state/view";
import { claimPress, holdTouchScroll, HOLD_MS } from "../../touch";
import type { Drag } from "./previewClips";

const DRAG_THRESHOLD = 4;

/** Listen until the pointer goes up or is cancelled; `onEnd` gets the final event. */
function untilUp(el: HTMLElement, onMove: ((ev: PointerEvent) => void) | null, onEnd: (ev: PointerEvent) => void) {
  const end = (ev: PointerEvent) => {
    if (onMove) el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", end);
    el.removeEventListener("pointercancel", end);
    onEnd(ev);
  };
  if (onMove) el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

export interface LaneGestureContext {
  /** Pixels per tick. */
  k: number;
  containerRef: RefObject<HTMLDivElement | null>;
  /** While a clip is being renamed, presses in the lanes do nothing. */
  renaming: string | null;
  /** A tap on empty lane (touch): open the lane's menu there. */
  onEmptyTap: (trackId: string, lane: HTMLElement, clientX: number, clientY: number) => void;
}

export function useLaneGestures({ k, containerRef, renaming, onEmptyTap }: LaneGestureContext) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const updateDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };

  /** Touch: the system scrolls on a swipe; only a tap (pointerup) acts. */
  const onTap = (lane: HTMLElement, action: () => void) =>
    untilUp(lane, null, (ev) => {
      if (ev.type === "pointerup") action();
    });

  const onClipPointerDown = (e: React.PointerEvent, clipEl: HTMLElement) => {
    const id = clipEl.dataset.clipId!;
    const p = useProject.getState().project;
    const clip = p.clips.find((c) => c.id === id);
    if (!clip) return;
    selectTrack(clip.trackId);
    if (e.shiftKey) {
      toggleClipSelected(id);
      return;
    }
    let ids = useView.getState().selectedClipIds.filter((x) => p.clips.some((c) => c.id === x));
    const wasSelected = ids.includes(id);
    const lane = e.currentTarget as HTMLElement;
    // Touch: a swipe scrolls the view (styles.css lets it), so a clip that
    // wasn't selected is only selected by a tap (the system cancels the touch
    // if it scrolls instead). Selected clips drag.
    if (e.pointerType === "touch" && !wasSelected) {
      onTap(lane, () => selectClips([id]));
      return;
    }
    if (!wasSelected) {
      ids = [id];
      selectClips(ids);
    }

    const target = e.target as HTMLElement;
    const edge = target.classList.contains("edge-start") ? "start" : target.classList.contains("edge-end") ? "end" : null;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    lane.setPointerCapture(e.pointerId);
    // The lane scrolls with a finger; not while this clip is being dragged.
    const touch = e.pointerType === "touch";
    if (touch) holdTouchScroll(true);

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      const mode = useView.getState().snap;
      if (edge) {
        const from = edge === "end" ? clip.startTick + clip.lengthTicks : clip.startTick;
        updateDrag({ kind: "resize", id, edge, tick: snapTick(p.ppq, p.meterMap, from + dx / k, mode) });
      } else {
        const start = snapTick(p.ppq, p.meterMap, clip.startTick + dx / k, mode);
        // Clips stay on their own track: a loop belongs to its instrument.
        updateDrag({ kind: "move", ids, dTick: start - clip.startTick, dTrack: 0, copy: ev.altKey });
      }
    };
    untilUp(lane, move, (ev) => {
      if (touch) holdTouchScroll(false);
      const d = dragRef.current;
      updateDrag(null);
      // Cancelled (the system took the touch, or a long press opened the menu): change nothing.
      if (!moved || !d || ev.type === "pointercancel") return;
      const edit = useProject.getState().edit;
      if (d.kind === "resize") {
        const mode = useView.getState().snap;
        const min = mode === "off" ? p.ppq / 4 : gridTicks(p.ppq, p.meterMap, d.tick, mode);
        edit(d.edge === "end" ? "Resize clip" : "Trim clip", (draft) => resizeClip(draft, d.id, d.edge, d.tick, min));
      } else if (d.copy) {
        const created = d.ids.map(() => newId("clip"));
        edit("Copy clips", (draft) => void copyClips(draft, d.ids, d.dTick, d.dTrack, created));
        selectClips(created);
      } else if (d.dTick !== 0 || d.dTrack !== 0) {
        edit(d.ids.length > 1 ? "Move clips" : "Move clip", (draft) => moveClips(draft, d.ids, d.dTick, d.dTrack));
      }
    });
  };

  /** Show the box from (x0, y0) to the pointer and select the clips it touches, plus `initial`. */
  const boxTo = (x0: number, y0: number, ev: { clientX: number; clientY: number }, initial: string[]) => {
    const rect = { left: Math.min(x0, ev.clientX), right: Math.max(x0, ev.clientX), top: Math.min(y0, ev.clientY), bottom: Math.max(y0, ev.clientY) };
    setMarquee({ x: rect.left, y: rect.top, w: rect.right - rect.left, h: rect.bottom - rect.top });
    const hits: string[] = [];
    containerRef.current?.querySelectorAll<HTMLElement>(".clip[data-clip-id]").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.right > rect.left && r.left < rect.right && r.bottom > rect.top && r.top < rect.bottom) hits.push(el.dataset.clipId!);
    });
    selectClips([...new Set([...initial, ...hits])]);
  };

  /** Mouse: drag a box to select the clips it touches (Shift adds to the selection). */
  const marqueeGesture = (e: React.PointerEvent) => {
    const additive = e.shiftKey;
    const initial = additive ? useView.getState().selectedClipIds : [];
    if (!additive) selectClips([]);
    const startX = e.clientX;
    const startY = e.clientY;
    const lane = e.currentTarget as HTMLElement;
    lane.setPointerCapture(e.pointerId);
    let active = false;

    const move = (ev: PointerEvent) => {
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
      active = true;
      boxTo(startX, startY, ev, initial);
    };
    untilUp(lane, move, () => setMarquee(null));
  };

  /**
   * A finger on empty lane: a swipe scrolls (the system takes the touch), a
   * tap opens the lane's menu (New loop here, Paste…), and a finger held
   * still a moment then drags a selection box.
   */
  const touchEmptyGesture = (e: React.PointerEvent, trackId: string) => {
    const lane = e.currentTarget as HTMLElement;
    const { clientX: x, clientY: y, pointerId } = e;
    let boxing = false;
    const hold = window.setTimeout(() => {
      boxing = true;
      // The press is ours now: no long-press menu, and the lane stops scrolling.
      claimPress();
      holdTouchScroll(true);
      lane.setPointerCapture(pointerId);
      selectClips([]);
      setMarquee({ x, y, w: 0, h: 0 });
    }, HOLD_MS);
    const move = (ev: PointerEvent) => {
      if (boxing) boxTo(x, y, ev, []);
    };
    untilUp(lane, move, (ev) => {
      window.clearTimeout(hold);
      if (boxing) {
        holdTouchScroll(false);
        setMarquee(null);
        return;
      }
      // Cancelled: the system scrolled instead.
      if (ev.type !== "pointerup") return;
      selectClips([]);
      onEmptyTap(trackId, lane, x, y);
    });
  };

  const onEmptyPointerDown = (e: React.PointerEvent, trackId: string) => {
    selectTrack(trackId);
    if (e.pointerType === "touch") return touchEmptyGesture(e, trackId);
    marqueeGesture(e);
  };

  const onLanePointerDown = (e: React.PointerEvent, trackId: string) => {
    if (e.button !== 0 || renaming) return;
    const clipEl = (e.target as HTMLElement).closest<HTMLElement>(".clip[data-clip-id]");
    if (clipEl) onClipPointerDown(e, clipEl);
    else onEmptyPointerDown(e, trackId);
  };

  return { drag, marquee, onLanePointerDown };
}
