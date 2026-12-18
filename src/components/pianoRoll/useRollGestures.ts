// Pointer gestures for the piano roll: the note grid (select, move, resize,
// draw, erase, marquee, pan), the keyboard, the ruler and the velocity lane.
// Each gesture previews through `dragRef` and edits the project on release.
//
// There are no tool modes; the pointer decides, as in the arrangement. On
// empty space a mouse drag draws a selection box (the wheel scrolls), a finger
// drag scrolls, a finger held still for a moment then drags a box, and a tap
// opens a menu there (Add note, Paste). A double-click or double-tap adds a
// note, and dragging on stretches it. Shift-click adds a note to the selection
// (or takes it out), and Shift while dragging notes keeps their pitch.

import { useRef, type RefObject } from "react";
import { deleteNotes, floorToGrid, moveNotes, resizeNotes, setVelocities, addNote, snapToGrid } from "../../model/notes";
import { newId, type Note } from "../../model/types";
import { useProject } from "../../state/project";
import { claimPress, HOLD_MS } from "../../touch";
import { editLoop, noteEdits, rollTarget, selectNotes, useRoll, type RollTarget } from "../../state/roll";
import { hitTest as hitTestNotes, marqueeSelection, minLength, pitchAtY as pitchAt } from "./geometry";
import { DOUBLE_CLICK_MS, DRAG_THRESHOLD, type Drag, type Geometry, type Hit } from "./types";
import { t } from "../../i18n";

type RollState = ReturnType<typeof useRoll.getState>;

export interface GestureContext {
  scrollRef: RefObject<HTMLDivElement | null>;
  dragRef: RefObject<Drag | null>;
  target: RollTarget;
  geo: Geometry;
  roll: RollState;
  requestDraw: () => void;
  previewOn: (pitch: number, velocity: number) => void;
  previewOff: () => void;
  /** A tap on empty space (touch): open the menu at the finger, for this spot. */
  onEmptyTap: (at: { x: number; y: number }, spot: { tick: number; pitch: number }) => void;
}

export function useRollGestures({ scrollRef, dragRef, target, geo, roll, requestDraw, previewOn, previewOff, onEmptyTap }: GestureContext) {
  const lastDown = useRef({ t: 0, x: 0, y: 0 });
  /** A tap's menu, waiting to see whether it's the first of a double tap (which adds a note instead). */
  const pendingTap = useRef<number | undefined>(undefined);
  const { pattern } = target;
  const edit = useProject.getState().edit;

  // ── Helpers ──
  const toContent = (e: { clientX: number; clientY: number }) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left + el.scrollLeft, y: e.clientY - r.top + el.scrollTop };
  };
  const pitchAtY = (y: number) => pitchAt(y, geo);
  const hitTest = (x: number, y: number): Hit | null => hitTestNotes(pattern.notes, x, y, geo);
  const snap = (tick: number, free: boolean) => (free ? Math.round(tick) : snapToGrid(tick, geo.gridT));

  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    requestDraw();
  };

  /** Pointer capture + move/up wiring shared by every gesture. */
  const track = (e: React.PointerEvent, el: HTMLElement, onMove: (ev: PointerEvent) => void, onUp: (ev: PointerEvent) => void) => {
    el.setPointerCapture(e.pointerId);
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      onUp(ev);
      previewOff();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  /** Scroll the roll with a finger; `onTap` if it never moved. */
  const startPan = (e: React.PointerEvent, el: HTMLElement, onTap: () => void) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    const left = el.scrollLeft;
    const top = el.scrollTop;
    let moved = false;
    track(
      e,
      el,
      (ev) => {
        if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_THRESHOLD * 2) return;
        moved = true;
        el.style.cursor = "grabbing";
        el.scrollLeft = left - (ev.clientX - x0);
        el.scrollTop = top - (ev.clientY - y0);
      },
      (ev) => {
        el.style.cursor = "";
        if (!moved && ev.type === "pointerup") onTap();
      },
    );
  };

  // ── Grid gestures ──

  /** Right button: erase what the pointer passes over. */
  const eraseGesture = (e: React.PointerEvent, el: HTMLElement, hit: Hit | null) => {
    const pid = pattern.id;
    const ids = new Set<string>(hit ? [hit.note.id] : []);
    setDrag({ kind: "erase", ids });
    track(
      e,
      el,
      (ev) => {
        const p = toContent(ev);
        const h = hitTest(p.x, p.y);
        if (h && !ids.has(h.note.id)) {
          ids.add(h.note.id);
          requestDraw();
        }
      },
      () => {
        setDrag(null);
        if (ids.size) {
          edit(ids.size > 1 ? t("Delete notes") : t("Delete note"), (d) => deleteNotes(d, pid, ids));
          selectNotes(useRoll.getState().selectedNoteIds.filter((id) => !ids.has(id)));
        }
      },
    );
  };

  /** Pressed on a note: select it, then move or resize the selection. */
  const noteGesture = (e: React.PointerEvent, el: HTMLElement, hit: Hit, x: number, y: number, isDouble: boolean) => {
    const pid = pattern.id;
    const n = hit.note;
    // A double-click on a note deletes it, once released without moving: a
    // quick tap-then-drag (select, then move it) stays a move.
    const deleteOnRelease = isDouble && !e.shiftKey;
    const deleteHit = () => {
      edit(t("Delete note"), (d) => deleteNotes(d, pid, [n.id]));
      selectNotes(useRoll.getState().selectedNoteIds.filter((id) => id !== n.id));
    };

    // ⇧-click adds the note to the selection now, or takes it out on release:
    // a drag moves the selection instead.
    let deselectOnRelease = false;
    if (e.shiftKey && hit.zone === "body") {
      const sel = useRoll.getState().selectedNoteIds;
      if (sel.includes(n.id)) deselectOnRelease = true;
      else selectNotes([...sel, n.id]);
    }
    let ids = useRoll.getState().selectedNoteIds.filter((id) => pattern.notes.some((m) => m.id === id));
    // A finger on a note that isn't selected scrolls, as with clips; a tap
    // selects it, and then it drags.
    if (e.pointerType === "touch" && !ids.includes(n.id)) {
      startPan(e, el, () => {
        if (deleteOnRelease) return deleteHit();
        selectNotes([n.id]);
        useRoll.setState({ velocity: n.velocity, noteLength: n.durationTicks });
      });
      return;
    }
    if (!ids.includes(n.id)) {
      ids = [n.id];
      selectNotes(ids);
    }
    useRoll.setState({ velocity: n.velocity, noteLength: n.durationTicks });
    previewOn(n.pitch, n.velocity);
    let moved = false;
    track(
      e,
      el,
      (ev) => {
        const p = toContent(ev);
        if (!moved && Math.hypot(p.x - x, p.y - y) < DRAG_THRESHOLD) return;
        moved = true;
        const free = ev.metaKey || ev.ctrlKey;
        const dx = (p.x - x) / geo.ppt;
        if (hit.zone === "body") {
          const start = Math.max(0, snap(n.startTick + dx, free));
          const pitch = ev.shiftKey ? n.pitch : pitchAtY(p.y);
          setDrag({ kind: "move", ids, dTick: start - n.startTick, dPitch: pitch - n.pitch, copy: ev.altKey });
          previewOn(pitch, n.velocity);
        } else {
          const from = hit.zone === "end" ? n.startTick + n.durationTicks : n.startTick;
          setDrag({ kind: "resize", ids, edge: hit.zone, dTick: snap(from + dx, free) - from });
        }
      },
      (ev) => {
        const d = dragRef.current;
        setDrag(null);
        if (!moved && deleteOnRelease && ev.type === "pointerup") return deleteHit();
        if (!moved && deselectOnRelease && ev.type === "pointerup") return selectNotes(ids.filter((id) => id !== n.id));
        if (!moved || !d) return;
        if (d.kind === "move") {
          if (d.copy) noteEdits.copyTo(d.ids, d.dTick, d.dPitch);
          else if (d.dTick || d.dPitch) editLoop(d.ids.length > 1 ? t("Move notes") : t("Move note"), (dr, id) => moveNotes(dr, id, d.ids, d.dTick, d.dPitch));
        } else if (d.kind === "resize" && d.dTick) {
          edit(d.ids.length > 1 ? t("Resize notes") : t("Resize note"), (dr) => resizeNotes(dr, pid, d.ids, d.edge, d.dTick, minLength(geo)));
          const after = rollTarget()?.pattern.notes.find((m) => m.id === n.id);
          if (after) useRoll.setState({ noteLength: after.durationTicks });
        }
      },
    );
  };

  /** Double-click or double-tap on empty space: add a note, dragging on to stretch it. */
  const drawGesture = (e: React.PointerEvent, el: HTMLElement, x: number, y: number) => {
    const start = Math.max(0, floorToGrid(x / geo.ppt, geo.gridT));
    const pitch = pitchAtY(y);
    const note: Note = { id: newId("note"), pitch, startTick: start, durationTicks: Math.max(minLength(geo), roll.noteLength), velocity: roll.velocity };
    setDrag({ kind: "draw", note });
    previewOn(pitch, note.velocity);
    let stretched = false;
    track(
      e,
      el,
      (ev) => {
        const p = toContent(ev);
        if (!stretched && Math.abs(p.x - x) < DRAG_THRESHOLD) return;
        stretched = true;
        const end = Math.max(start + minLength(geo), snapToGrid(p.x / geo.ppt, geo.gridT));
        setDrag({ kind: "draw", note: { ...note, durationTicks: end - start } });
      },
      () => {
        const d = dragRef.current;
        setDrag(null);
        if (d?.kind !== "draw") return;
        editLoop(t("Add note"), (dr, id) => void addNote(dr, id, d.note, d.note.id));
        selectNotes([d.note.id]);
        if (stretched) useRoll.setState({ noteLength: d.note.durationTicks });
      },
    );
  };

  /** Selection box over empty space (Shift adds to the selection). */
  const marqueeGesture = (e: React.PointerEvent, el: HTMLElement, x: number, y: number) => {
    const base = e.shiftKey ? useRoll.getState().selectedNoteIds : [];
    if (!e.shiftKey) selectNotes([]);
    track(
      e,
      el,
      (ev) => {
        const p = toContent(ev);
        if (dragRef.current?.kind !== "marquee" && Math.hypot(p.x - x, p.y - y) < DRAG_THRESHOLD) return;
        setDrag({ kind: "marquee", x0: x, y0: y, x1: p.x, y1: p.y, base });
      },
      () => {
        const d = dragRef.current;
        setDrag(null);
        if (d?.kind === "marquee") selectNotes(marqueeSelection(pattern.notes, d, geo));
      },
    );
  };

  /** A finger on empty space: drag to scroll, or hold still a moment and then drag a selection box. A tap clears the selection and opens the menu. */
  const touchEmptyGesture = (e: React.PointerEvent, el: HTMLElement, x: number, y: number) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    const left = el.scrollLeft;
    const top = el.scrollTop;
    let mode: "wait" | "pan" | "box" = "wait";
    const box = (x1: number, y1: number) => setDrag({ kind: "marquee", x0: x, y0: y, x1, y1, base: [] });
    const hold = window.setTimeout(() => {
      mode = "box";
      claimPress();
      selectNotes([]);
      box(x, y);
    }, HOLD_MS);
    track(
      e,
      el,
      (ev) => {
        if (mode === "wait") {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_THRESHOLD * 2) return;
          window.clearTimeout(hold);
          mode = "pan";
        }
        if (mode === "pan") {
          el.scrollLeft = left - (ev.clientX - x0);
          el.scrollTop = top - (ev.clientY - y0);
          return;
        }
        const p = toContent(ev);
        box(p.x, p.y);
      },
      (ev) => {
        window.clearTimeout(hold);
        const d = dragRef.current;
        if (mode === "box") {
          setDrag(null);
          if (d?.kind === "marquee" && ev.type === "pointerup") selectNotes(marqueeSelection(pattern.notes, d, geo));
        } else if (mode === "wait" && ev.type === "pointerup") {
          selectNotes([]);
          const spot = { tick: Math.max(0, floorToGrid(x / geo.ppt, geo.gridT)), pitch: pitchAtY(y) };
          pendingTap.current = window.setTimeout(() => onEmptyTap({ x: x0, y: y0 }, spot), DOUBLE_CLICK_MS);
        }
      },
    );
  };

  const onGridPointerDown = (e: React.PointerEvent) => {
    const el = scrollRef.current!;
    const { x, y } = toContent(e);
    window.clearTimeout(pendingTap.current);
    // Ignore clicks on the scrollbars.
    const r = el.getBoundingClientRect();
    if (e.clientX - r.left >= el.clientWidth || e.clientY - r.top >= el.clientHeight) return;
    const now = performance.now();
    const isDouble = now - lastDown.current.t < DOUBLE_CLICK_MS && Math.hypot(x - lastDown.current.x, y - lastDown.current.y) < 6;
    lastDown.current = { t: isDouble ? 0 : now, x, y };
    const hit = hitTest(x, y);

    if (e.button === 2) return eraseGesture(e, el, hit);
    if (e.button !== 0) return;
    if (hit) return noteGesture(e, el, hit, x, y, isDouble);

    // Empty space.
    useRoll.setState({ insertTick: Math.max(0, floorToGrid(x / geo.ppt, geo.gridT)) });
    if (isDouble) return drawGesture(e, el, x, y);
    if (e.pointerType === "touch") return touchEmptyGesture(e, el, x, y);
    marqueeGesture(e, el, x, y);
  };

  const onGridHover = (e: React.PointerEvent) => {
    if (e.buttons || dragRef.current) return;
    const { x, y } = toContent(e);
    const hit = hitTest(x, y);
    const el = scrollRef.current!;
    el.style.cursor = hit ? (hit.zone === "body" ? "grab" : "ew-resize") : "default";
  };

  // ── Keys ──
  const onKeysPointerDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const at = (ev: { clientY: number }) => pitchAtY(ev.clientY - el.getBoundingClientRect().top + scrollRef.current!.scrollTop);
    previewOn(at(e), 100);
    requestDraw();
    track(
      e,
      el,
      (ev) => {
        previewOn(at(ev), 100);
        requestDraw();
      },
      () => requestDraw(),
    );
  };

  // ── Ruler: set the paste point, or drag the loop-end marker ──
  const onRulerPointerDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const tickAt = (ev: { clientX: number }) => (ev.clientX - el.getBoundingClientRect().left + scrollRef.current!.scrollLeft) / geo.ppt;
    const t0 = tickAt(e);
    if (Math.abs((t0 - geo.L) * geo.ppt) <= 6) {
      const step = Math.min(geo.beatT, Math.max(geo.gridT, 1));
      track(
        e,
        el,
        (ev) => setDrag({ kind: "length", tick: Math.max(step, snapToGrid(tickAt(ev), step)) }),
        () => {
          const d = dragRef.current;
          setDrag(null);
          if (d?.kind === "length" && d.tick !== geo.L) noteEdits.setLength(d.tick);
        },
      );
      return;
    }
    useRoll.setState({ insertTick: Math.max(0, floorToGrid(t0, geo.gridT)) });
  };
  const onRulerHover = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const t = (e.clientX - el.getBoundingClientRect().left + scrollRef.current!.scrollLeft) / geo.ppt;
    el.style.cursor = Math.abs((t - geo.L) * geo.ppt) <= 6 ? "ew-resize" : "pointer";
  };

  // ── Velocity lane: paint over notes (only selected ones, if any) ──
  const onVelPointerDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const sel = new Set(useRoll.getState().selectedNoteIds.filter((id) => pattern.notes.some((n) => n.id === id)));
    const values: Record<string, number> = {};
    let lastX: number | null = null;
    const apply = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      const x = ev.clientX - r.left + scrollRef.current!.scrollLeft;
      const v = Math.round(Math.max(1, Math.min(127, ((r.height - (ev.clientY - r.top) - 3) / (r.height - 8)) * 127)));
      const [a, b] = lastX === null ? [x - 4, x + 4] : [Math.min(lastX, x) - 1, Math.max(lastX, x) + 1];
      lastX = x;
      for (const n of pattern.notes) {
        if (sel.size && !sel.has(n.id)) continue;
        const nx = n.startTick * geo.ppt;
        if (nx >= a && nx <= b) values[n.id] = v;
      }
      setDrag({ kind: "velocity", values: { ...values } });
    };
    apply(e);
    track(e, el, apply, () => {
      setDrag(null);
      if (Object.keys(values).length) {
        edit(t("Change velocity"), (d) => setVelocities(d, pattern.id, values));
        const vs = Object.values(values);
        useRoll.setState({ velocity: vs[vs.length - 1] });
      }
    });
  };

  return { onGridPointerDown, onGridHover, onKeysPointerDown, onRulerPointerDown, onRulerHover, onVelPointerDown };
}
