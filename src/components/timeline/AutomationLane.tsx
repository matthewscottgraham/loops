// One automation lane under a track or the master: a header naming the
// parameter (with its value at the playhead, or how many points are selected,
// and a menu), and the line of points to draw on.
//
// Mouse: click empty space to add a point; drag empty space to box-select
// (⇧ adds); drag a point to move it with the rest of the selection (⇧ moves
// values only, finely; ⌘ ignores Snap); ⇧-click toggles a point; double-click
// deletes one. A segment's middle handle (or ⌥-drag on the segment) bends it;
// double-click the handle to straighten it. Right-click for a menu.
// Touch: tap to add, drag a point to move, hold then drag to box-select, tap a
// selected point for its menu; handles show on selected points' segments.

import { useRef, useState } from "react";
import { AUTO_PARAMS, autoLabel, isTrack, lanePoints, paramsFor, shape, valueAt } from "../../model/automation";
import { snapTick } from "../../model/time";
import { MASTER_ID, type AutoParam, type AutoPoint, type LaneOwner } from "../../model/types";
import { automationEdits, focusLane, hideLane, isPointSelected, ownerById, selectPoint, selectPoints, showLane, useAutomation } from "../../state/automation";
import { useProject } from "../../state/project";
import { useTransport } from "../../state/transport";
import { useView } from "../../state/view";
import { useCompact } from "../../compact";
import { claimPress, holdTouchScroll, HOLD_MS } from "../../touch";
import { MoreIcon } from "../Icons";
import { Menu, Popover, type MenuItem } from "../Popover";
import { EchoButton } from "./EchoButton";
import type { Carry } from "../clips/previewClips";
import { t } from "../../i18n";

const PAD = 6;
const DRAG_THRESHOLD = 4;
let gestures = 0;
const nextGesture = (lane: string) => `${lane}:${++gestures}`;

type Box = { x0: number; y0: number; x1: number; y1: number };

/** Follow the pointer until it's released; `move` gets each pointermove, `up` the release. */
function track(el: HTMLElement, e: React.PointerEvent, move: (ev: PointerEvent) => void, up: (ev: PointerEvent) => void) {
  el.setPointerCapture(e.pointerId);
  const done = (ev: PointerEvent) => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", done);
    el.removeEventListener("pointercancel", done);
    up(ev);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", done);
  el.addEventListener("pointercancel", done);
}

/** Who a lane belongs to: a track, or the master (`id` MASTER_ID), with how to name and colour it. */
export interface LaneOwnerView {
  id: string;
  owner: LaneOwner;
  name: string;
  color: string;
}

/** Shown on the lane until it has points: what the parameter does meanwhile. */
const restingText = (o: LaneOwner, param: AutoParam) =>
  isTrack(o)
    ? t("Click to add a point. Until then {param} stays at the track's setting.", { param: autoLabel(param).toLowerCase() })
    : param === "echo"
      ? t("Click to add a point. Until then there's no echo.")
      : t("Click to add a point. Until then the filter stays off.");

export function AutomationLane({ owner: view, param, slot, lanes, k, width, carry }: { owner: LaneOwnerView; param: AutoParam; slot: number; lanes: AutoParam[]; k: number; width: number; carry?: Carry }) {
  const trk = view.owner;
  const compact = useCompact();
  const h = compact ? 40 : 48;
  const info = AUTO_PARAMS[param];
  const points = lanePoints(trk, param);
  const selected = useAutomation((s) => s.selected);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const laneRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; index: number | null; tick: number } | null>(null);
  const [readout, setReadout] = useState<{ x: number; y: number; text: string } | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [hoverSeg, setHoverSeg] = useState<number | null>(null);

  const lane = { trackId: view.id, param };
  const laneKey = `${view.id}:${param}`;
  const rest = info.rest(trk);
  const selHere = selected && selected.trackId === view.id && selected.param === param ? selected.indices : [];
  const isSel = (i: number) => isPointSelected(selected, { ...lane, index: i });
  const now = points.length ? valueAt(points, tick) : rest;
  const y = (v: number) => PAD + (1 - v) * (h - 2 * PAD);
  const valueFromY = (py: number) => Math.min(1, Math.max(0, 1 - (py - PAD) / (h - 2 * PAD)));
  const fineValue = (dy: number) => -dy / (4 * (h - 2 * PAD));

  // A segment can bend when it ramps between two different values.
  const bendable = (i: number) => {
    const a = points[i];
    const b = points[i + 1];
    return !!a && !!b && !a.step && b.tick > a.tick && Math.abs(b.value - a.value) > 1e-6;
  };
  const handleAt = (i: number) => {
    const a = points[i];
    const b = points[i + 1];
    const t = (a.tick + b.tick) / 2;
    return { x: t * k, y: y(valueAt(points, t)) };
  };
  const handles = [...new Set([...selHere, ...(hoverSeg !== null ? [hoverSeg] : [])])].filter(bendable);

  // The line: held before the first point and after the last; ramps, curves or holds between.
  let d = "";
  if (points.length) {
    d = `M0 ${y(points[0].value)}`;
    points.forEach((p, i) => {
      const prev = points[i - 1];
      if (prev?.step) d += ` L${p.tick * k} ${y(prev.value)}`;
      else if (prev?.curve) {
        const n = Math.max(8, Math.min(48, Math.round(((p.tick - prev.tick) * k) / 4)));
        for (let j = 1; j < n; j++) {
          const f = j / n;
          d += ` L${(prev.tick + (p.tick - prev.tick) * f) * k} ${y(prev.value + (p.value - prev.value) * shape(f, prev.curve))}`;
        }
      }
      d += ` L${p.tick * k} ${y(p.value)}`;
    });
    d += ` L${width} ${y(points[points.length - 1].value)}`;
  }

  const local = (e: { clientX: number; clientY: number }) => {
    const r = laneRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const snapped = (tickIn: number, free = false) => {
    if (free) return Math.max(0, Math.round(tickIn));
    const p = useProject.getState().project;
    return Math.max(0, Math.round(snapTick(p.ppq, p.meterMap, tickIn, useView.getState().snap)));
  };

  /** The point nearest the pointer, if within reach (measured, so it doesn't depend on what the web view hit-tests). */
  const pointAt = (e: { clientX: number; clientY: number }): number | null => {
    const pos = local(e);
    let best: number | null = null;
    let bestD = (compact ? 18 : 10) ** 2;
    points.forEach((p, i) => {
      const dd = (p.tick * k - pos.x) ** 2 + (y(p.value) - pos.y) ** 2;
      if (dd <= bestD) {
        best = i;
        bestD = dd;
      }
    });
    return best;
  };
  /** A shown bend handle under the pointer. */
  const handleUnder = (e: { clientX: number; clientY: number }): number | null => {
    const pos = local(e);
    const reach = (compact ? 16 : 9) ** 2;
    return handles.find((i) => {
      const hp = handleAt(i);
      return (hp.x - pos.x) ** 2 + (hp.y - pos.y) ** 2 <= reach;
    }) ?? null;
  };
  /** The segment under the pointer's time, if it can bend. */
  const segmentUnder = (e: { clientX: number; clientY: number }): number | null => {
    const t = local(e).x / k;
    const i = points.findIndex((p, j) => p.tick <= t && points[j + 1]?.tick > t);
    return i >= 0 && bendable(i) ? i : null;
  };

  /** Drag the selection (which includes point `index`) from the pointer at `e`. */
  const dragPoints = (e: React.PointerEvent, index: number, indices: number[], onTap?: () => void) => {
    const el = laneRef.current!;
    const touch = e.pointerType === "touch";
    if (touch) holdTouchScroll(true);
    const gesture = nextGesture(laneKey);
    const from = points;
    const anchor = from[index];
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    track(el, e, (ev) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD) return;
      moved = true;
      const dx = (ev.clientX - start.x) / k;
      const dTick = ev.shiftKey ? 0 : snapped(anchor.tick + dx, ev.metaKey) - anchor.tick;
      const dValue = ev.shiftKey ? fineValue(ev.clientY - start.y) : valueFromY(local(ev).y) - anchor.value;
      const now = automationEdits.moveFrom(lane, from, indices, dTick, dValue, gesture);
      const moved1 = lanePoints(ownerById(useProject.getState().project, view.id) ?? trk, param);
      const at = now.map((i) => moved1[i]).find((p) => p && p.tick === Math.max(0, anchor.tick + dTick)) ?? moved1[now[0]];
      if (at) setReadout({ x: at.tick * k, y: y(at.value), text: indices.length > 1 ? `${info.format(at.value)} · ${indices.length} points` : info.format(at.value) });
    }, () => {
      if (touch) holdTouchScroll(false);
      setReadout(null);
      if (!moved) onTap?.();
    });
  };

  /** Bend segment `index` by dragging its handle (or the segment, with ⌥). */
  const dragBend = (e: React.PointerEvent, index: number) => {
    const el = laneRef.current!;
    const touch = e.pointerType === "touch";
    if (touch) holdTouchScroll(true);
    const gesture = nextGesture(laneKey);
    const ref = { ...lane, index };
    track(el, e, (ev) => {
      const mid = valueFromY(local(ev).y);
      automationEdits.bend(ref, mid, gesture);
      const hp = handleAt(index);
      setReadout({ x: hp.x, y: local(ev).y, text: t("Curve") });
    }, () => {
      if (touch) holdTouchScroll(false);
      setReadout(null);
    });
  };

  /** Box-select from the pointer at `e` (⇧ adds to the selection); a click without a box runs `onClick`. */
  const dragBox = (e: React.PointerEvent, add: boolean, onClick?: () => void, startNow = false) => {
    const el = laneRef.current!;
    const p0 = local(e);
    const base = add ? selHere : [];
    let boxing = startNow;
    const update = (ev: { clientX: number; clientY: number }) => {
      const p1 = local(ev);
      const b = { x0: Math.min(p0.x, p1.x), y0: Math.min(p0.y, p1.y), x1: Math.max(p0.x, p1.x), y1: Math.max(p0.y, p1.y) };
      setBox(b);
      const inside = points.flatMap((p, i) => (p.tick * k >= b.x0 && p.tick * k <= b.x1 && y(p.value) >= b.y0 && y(p.value) <= b.y1 ? [i] : []));
      selectPoints({ ...lane, indices: [...base, ...inside] });
    };
    if (startNow) update(e);
    track(el, e, (ev) => {
      if (!boxing && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < DRAG_THRESHOLD) return;
      boxing = true;
      update(ev);
    }, () => {
      if (e.pointerType === "touch") holdTouchScroll(false);
      setBox(null);
      if (!boxing) onClick?.();
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    focusLane(lane);
    // ⌃-click is a right-click on a Mac: leave it to the context menu.
    if (e.button !== 0 || e.ctrlKey) return;
    e.stopPropagation();
    const hnd = handleUnder(e);
    if (hnd !== null) return dragBend(e, hnd);
    const i = pointAt(e);
    if (i !== null) {
      if (e.shiftKey && e.pointerType !== "touch") return selectPoint({ ...lane, index: i }, true);
      const wasSelected = isSel(i);
      const indices = wasSelected ? selHere : [i];
      if (!wasSelected) selectPoint({ ...lane, index: i });
      // A tap on a point that was already selected opens its menu (touch has no right-click).
      const at = { x: e.clientX, y: e.clientY };
      return dragPoints(e, i, indices, e.pointerType === "touch" && wasSelected ? () => setMenu({ at, index: i, tick: points[i].tick }) : undefined);
    }
    if (e.altKey) {
      const seg = segmentUnder(e);
      if (seg !== null) return dragBend(e, seg);
    }
    const pos = local(e);
    const addHere = () => automationEdits.add(view.id, param, snapped(pos.x / k), valueFromY(pos.y));
    if (e.pointerType === "touch") {
      // A finger scrolls the timeline: a tap adds a point; hold, then drag, to box-select.
      const start = { x: e.clientX, y: e.clientY };
      const el = laneRef.current!;
      let held = false;
      const timer = window.setTimeout(() => {
        held = true;
        // Ours, not the long press's: no menu.
        claimPress();
        holdTouchScroll(true);
        dragBox(e, false, undefined, true);
      }, HOLD_MS);
      const cancel = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) >= DRAG_THRESHOLD) stop();
      };
      const stop = () => {
        window.clearTimeout(timer);
        el.removeEventListener("pointermove", cancel);
      };
      el.addEventListener("pointermove", cancel);
      el.addEventListener(
        "pointerup",
        (ev) => {
          stop();
          if (!held && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD) addHere();
        },
        { once: true },
      );
      return;
    }
    dragBox(e, e.shiftKey, () => {
      if (!e.shiftKey) addHere();
    });
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const hnd = handleUnder(e);
    if (hnd !== null) return automationEdits.straighten({ ...lane, index: hnd });
    const i = pointAt(e);
    if (i !== null) automationEdits.remove(lane, [i]);
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    focusLane(lane);
    const i = pointAt(e) ?? handleUnder(e);
    if (i !== null && !isSel(i)) selectPoint({ ...lane, index: i });
    setMenu({ at: { x: e.clientX, y: e.clientY }, index: i, tick: snapped(local(e).x / k) });
  };

  const onHover = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 0 || e.pointerType === "touch") return;
    const seg = handleUnder(e) ?? segmentUnder(e);
    if (seg !== hoverSeg) setHoverSeg(seg);
    e.currentTarget.style.cursor = handleUnder(e) !== null ? "ns-resize" : pointAt(e) !== null ? "grab" : "";
  };

  const onBus = view.id !== MASTER_ID;
  const hint = !isTrack(trk)
    ? param === "echo"
      ? onBus
        ? t("How much of the bus goes into the echo. Its time follows the tempo. Audio export has it; MIDI files can't.")
        : t("How much of the mix goes into the echo. Its time follows the tempo. Audio export has it; MIDI files can't.")
      : onBus
        ? t("Filters on the bus's tracks: the low-pass takes off the highs as it closes, the high-pass the lows. Audio export follows them; MIDI files can't carry them.")
        : t("Filters on the whole mix: the low-pass takes off the highs as it closes, the high-pass the lows. Audio export follows them; MIDI files can't carry them.")
    : trk.isDrum
      ? t("Drum tracks share a channel, so only volume can be automated (it scales each hit).")
      : "";
  const r = compact ? 6 : 4.5;
  const hr = compact ? 5 : 3.5;
  const many = selHere.length > 1;
  // The compact header has room for a short count only.
  const headerValue = many ? (compact ? `${selHere.length} pts` : `${selHere.length} selected`) : info.format(now);

  return (
    <div className="row auto-row" style={{ height: h }}>
      <LaneHeader owner={view} param={param} slot={slot} lanes={lanes} value={headerValue} valueTitle={many ? t("{n} points selected", { n: selHere.length }) : undefined} automated={points.length > 0 || many} hint={hint} />
      <div
        ref={laneRef}
        className="lane auto-lane"
        style={{ height: h }}
        onPointerDown={onPointerDown}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onPointerMove={onHover}
        onPointerLeave={() => setHoverSeg(null)}
        title={
          points.length
            ? t("Click to add a point, drag to box-select; drag points to move them (⇧ fine value); drag a segment's middle handle to curve it")
            : restingText(trk, param)
        }
      >
        <svg className="auto-svg" width={width} height={h} style={{ color: view.color }}>
          {/* A clip drag in progress: the automation it will take along, and where it will land. */}
          {carry && points.some((p) => carry.from.some((s) => p.tick >= s.start && p.tick < s.end)) && (
            <>
              {carry.from.map((s) => <rect key={`f${s.start}`} x={s.start * k} y={0} width={(s.end - s.start) * k} height={h} className="auto-carry-from" />)}
              {carry.to.map((s) => <rect key={`t${s.start}`} x={s.start * k} y={0} width={(s.end - s.start) * k} height={h} className="auto-carry-to" />)}
            </>
          )}
          {points.length ? <path d={d} className="auto-line" /> : <line x1={0} x2={width} y1={y(rest)} y2={y(rest)} className="auto-rest" />}
          {handles.map((i) => {
            const hp = handleAt(i);
            return <circle key={`h${points[i].tick}`} cx={hp.x} cy={hp.y} r={hr} className={`auto-handle ${points[i].curve ? "bent" : ""}`} />;
          })}
          {points.map((p, i) =>
            p.step ? (
              // A held value: a square, so it reads differently from a ramp's round point.
              <rect key={p.tick} x={p.tick * k - r} y={y(p.value) - r} width={2 * r} height={2 * r} className={`auto-point ${isSel(i) ? "selected" : ""}`} />
            ) : (
              <circle key={p.tick} cx={p.tick * k} cy={y(p.value)} r={r} className={`auto-point ${isSel(i) ? "selected" : ""}`} />
            ),
          )}
          {box && <rect x={box.x0} y={box.y0} width={box.x1 - box.x0} height={box.y1 - box.y0} className="auto-box" />}
        </svg>
        {readout && (
          <div className="auto-readout" style={{ left: readout.x + 10, top: Math.max(0, readout.y - 22) }}>
            {readout.text}
          </div>
        )}
      </div>
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <PointMenu owner={view} param={param} index={menu.index} tick={menu.tick} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

function PointMenu({ owner: view, param, index, tick, onClose }: { owner: LaneOwnerView; param: AutoParam; index: number | null; tick: number; onClose: () => void }) {
  const points = lanePoints(view.owner, param);
  const point: AutoPoint | undefined = index !== null ? points[index] : undefined;
  const selected = useAutomation((s) => s.selected);
  const canPaste = useAutomation((s) => s.clipboard.length > 0);
  const lane = { trackId: view.id, param };
  const sel = selected && selected.trackId === view.id && selected.param === param ? selected.indices : [];
  const many = sel.length > 1;
  const ref = { ...lane, index: index ?? 0 };
  const paste = { label: t("Paste here"), shortcut: "⌘V", onSelect: () => automationEdits.paste(tick), disabled: !canPaste };
  const items: (MenuItem | "separator")[] = point
    ? [
        ...(many
          ? []
          : [
              {
                label: point.step ? t("Ramp to the next point") : t("Hold until the next point"),
                onSelect: () => automationEdits.setStep(ref, !point.step),
                title: point.step ? t("Change smoothly from this value to the next") : t("Keep this value, then jump at the next point"),
              },
              ...(point.curve ? [{ label: t("Straighten"), onSelect: () => automationEdits.straighten(ref), title: t("Make the segment after this point a straight line") }] : []),
              "separator" as const,
            ]),
        { label: many ? t("Copy {n} points", { n: sel.length }) : t("Copy"), shortcut: "⌘C", onSelect: () => automationEdits.copy() },
        { label: many ? t("Duplicate {n} points", { n: sel.length }) : t("Duplicate"), shortcut: "⌘D", onSelect: () => automationEdits.duplicate(), title: t("Repeat after the selection, in whole bars") },
        paste,
        "separator",
        { label: many ? t("Delete {n} points", { n: sel.length }) : t("Delete point"), shortcut: "⌫", onSelect: () => automationEdits.deleteSelected(), danger: true },
      ]
    : [
        paste,
        "separator",
        { label: t("Clear {param} lane", { param: autoLabel(param).toLowerCase() }), onSelect: () => automationEdits.clear(view.id, param), disabled: !points.length, danger: true },
      ];
  return <Menu items={items} onClose={onClose} />;
}

function LaneHeader({ owner: view, param, slot, lanes, value, valueTitle, automated, hint }: { owner: LaneOwnerView; param: AutoParam; slot: number; lanes: AutoParam[]; value: string; valueTitle?: string; automated: boolean; hint: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const { id, owner } = view;
  const unshown = paramsFor(owner).filter((p) => !lanes.includes(p));
  const items: (MenuItem | "separator")[] = [
    ...unshown.map((p) => ({ label: t("Add {param} lane", { param: autoLabel(p) }), onSelect: () => showLane(id, p) })),
    ...(unshown.length ? (["separator"] as const) : []),
    { label: t("Clear lane"), onSelect: () => automationEdits.clear(id, param), disabled: !automated, danger: true },
    { label: t("Hide lane"), onSelect: () => hideLane(id, param), title: t("Its points stay and keep playing") },
  ];
  return (
    <div className="row-header auto-header" style={{ borderLeftColor: view.color }} title={hint || undefined}>
      <select
        className="auto-param"
        value={param}
        aria-label={t("{owner} automation lane", { owner: view.name })}
        onChange={(e) => showLane(id, e.target.value as AutoParam, slot)}
      >
        {paramsFor(owner).map((p) => (
          <option key={p} value={p} disabled={p !== param && lanes.includes(p)}>
            {autoLabel(p)}
            {lanePoints(owner, p).length ? " •" : ""}
          </option>
        ))}
      </select>
      <span
        className={`auto-value ${automated ? "" : "resting"}`}
        title={valueTitle ?? (automated ? t("Value at the playhead") : isTrack(owner) ? t("No points: the track's own setting") : param === "echo" ? t("No points: no echo") : t("No points: the filter is off"))}
        aria-label={valueTitle}
      >
        {value}
      </span>
      {param === "echo" && <EchoButton ownerId={id} />}
      <button
        className="ghost auto-more"
        aria-label={t("Options for the {param} lane", { param: autoLabel(param).toLowerCase() })}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <MoreIcon />
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)}>
          <Menu items={items} onClose={() => setAt(null)} />
        </Popover>
      )}
    </div>
  );
}
