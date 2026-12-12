// One automation lane under a track: a header naming the parameter (with its
// value at the playhead and a menu), and the line of points to draw on.
// Click to add a point (and drag it), drag a point to move it (⇧ for the
// value alone, finely), double-click to delete; right-click for Step/Delete.
// On a touch screen, tap to add, drag a point to move it, tap a selected
// point for its menu.

import { useRef, useState } from "react";
import { AUTO_PARAMS, lanePoints, paramsFor, valueAt } from "../../model/automation";
import { snapTick } from "../../model/time";
import type { AutoParam, Track } from "../../model/types";
import { automationEdits, hideLane, selectPoint, showLane, useAutomation, type PointRef } from "../../state/automation";
import { useProject } from "../../state/project";
import { useTransport } from "../../state/transport";
import { useView } from "../../state/view";
import { useCompact } from "../../compact";
import { holdTouchScroll } from "../../touch";
import { MoreIcon } from "../Icons";
import { Menu, Popover, type MenuItem } from "../Popover";

const PAD = 6;
const DRAG_THRESHOLD = 4;
let gestures = 0;

export function AutomationLane({ track, param, slot, lanes, k, width }: { track: Track; param: AutoParam; slot: number; lanes: AutoParam[]; k: number; width: number }) {
  const compact = useCompact();
  const h = compact ? 40 : 48;
  const info = AUTO_PARAMS[param];
  const points = lanePoints(track, param);
  const selected = useAutomation((s) => s.selected);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const laneRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; index: number | null } | null>(null);
  const [readout, setReadout] = useState<{ x: number; y: number; text: string } | null>(null);

  const rest = info.rest(track);
  const now = points.length ? valueAt(points, tick) : rest;
  const y = (v: number) => PAD + (1 - v) * (h - 2 * PAD);
  const valueFromY = (py: number) => Math.min(1, Math.max(0, 1 - (py - PAD) / (h - 2 * PAD)));
  const isSel = (i: number) => selected?.trackId === track.id && selected.param === param && selected.index === i;

  // The line: held from the start to the first point, ramps (or steps) between, held to the end.
  let d = "";
  if (points.length) {
    d = `M0 ${y(points[0].value)}`;
    points.forEach((p, i) => {
      const prev = points[i - 1];
      if (prev?.step) d += ` L${p.tick * k} ${y(prev.value)}`;
      d += ` L${p.tick * k} ${y(p.value)}`;
    });
    d += ` L${width} ${y(points[points.length - 1].value)}`;
  }

  const local = (e: { clientX: number; clientY: number }) => {
    const r = laneRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const snapped = (x: number) => {
    const p = useProject.getState().project;
    return Math.max(0, Math.round(snapTick(p.ppq, p.meterMap, x / k, useView.getState().snap)));
  };

  /** Drag point `ref` with the pointer from `e`; ⇧ moves the value only, finely. */
  const drag = (e: React.PointerEvent, start: PointRef) => {
    const el = laneRef.current!;
    const touch = e.pointerType === "touch";
    el.setPointerCapture(e.pointerId);
    if (touch) holdTouchScroll(true);
    const gesture = `${track.id}:${param}:${++gestures}`;
    const origin = lanePoints(useProject.getState().project.tracks.find((t) => t.id === track.id)!, param)[start.index];
    const from = { x: e.clientX, y: e.clientY };
    let ref = start;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD) return;
      moved = true;
      const pos = local(ev);
      const fine = ev.shiftKey;
      const value = fine ? Math.min(1, Math.max(0, origin.value - (ev.clientY - from.y) / (4 * (h - 2 * PAD)))) : valueFromY(pos.y);
      const t = fine ? origin.tick : snapped(pos.x);
      ref = { ...ref, index: automationEdits.move(ref, { tick: t, value }, gesture) };
      setReadout({ x: t * k, y: y(value), text: info.format(value) });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (touch) holdTouchScroll(false);
      setReadout(null);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => moved;
  };

  /** The point nearest the pointer, if within reach (measured, so it doesn't depend on what the web view hit-tests). */
  const pointAt = (e: { clientX: number; clientY: number }): number | null => {
    const pos = local(e);
    let best: number | null = null;
    let bestD = (compact ? 18 : 10) ** 2;
    points.forEach((p, i) => {
      const d = (p.tick * k - pos.x) ** 2 + (y(p.value) - pos.y) ** 2;
      if (d <= bestD) {
        best = i;
        bestD = d;
      }
    });
    return best;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // ⌃-click is a right-click on a Mac: leave it to the context menu.
    if (e.button !== 0 || e.ctrlKey) return;
    const i = pointAt(e);
    if (i !== null) {
      e.stopPropagation();
      const wasSelected = isSel(i);
      const ref = { trackId: track.id, param, index: i };
      selectPoint(ref);
      const moved = drag(e, ref);
      // A tap on a point that was already selected opens its menu (touch has no right-click).
      if (e.pointerType === "touch" && wasSelected) {
        const at = { x: e.clientX, y: e.clientY };
        laneRef.current!.addEventListener("pointerup", () => !moved() && setMenu({ at, index: i }), { once: true });
      }
      return;
    }
    const pos = local(e);
    if (e.pointerType === "touch") {
      // A finger scrolls the timeline: add a point only on a tap.
      const from = { x: e.clientX, y: e.clientY };
      const el = laneRef.current!;
      el.addEventListener(
        "pointerup",
        (ev) => {
          if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD) automationEdits.add(track.id, param, snapped(pos.x), valueFromY(pos.y));
        },
        { once: true },
      );
      return;
    }
    const index = automationEdits.add(track.id, param, snapped(pos.x), valueFromY(pos.y));
    drag(e, { trackId: track.id, param, index });
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const i = pointAt(e);
    if (i !== null) automationEdits.remove({ trackId: track.id, param, index: i });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const i = pointAt(e);
    if (i !== null) selectPoint({ trackId: track.id, param, index: i });
    setMenu({ at: { x: e.clientX, y: e.clientY }, index: i });
  };

  const hint = track.isDrum ? "Drum tracks share a channel, so only volume can be automated (it scales each hit)." : "";
  const r = compact ? 6 : 4.5;

  return (
    <div className="row auto-row" style={{ height: h }}>
      <LaneHeader track={track} param={param} slot={slot} lanes={lanes} value={info.format(now)} automated={points.length > 0} hint={hint} />
      <div
        ref={laneRef}
        className="lane auto-lane"
        style={{ height: h }}
        onPointerDown={onPointerDown}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onPointerMove={(e) => {
          if (e.buttons === 0) e.currentTarget.style.cursor = pointAt(e) !== null ? "grab" : "";
        }}
        title={points.length ? "Click to add a point; drag to move one (⇧ for fine value); double-click to delete" : `Click to add a point. Until then ${info.label.toLowerCase()} stays at the track's setting.`}
      >
        <svg className="auto-svg" width={width} height={h} style={{ color: track.color }}>
          {points.length ? (
            <path d={d} className="auto-line" />
          ) : (
            <line x1={0} x2={width} y1={y(rest)} y2={y(rest)} className="auto-rest" />
          )}
          {points.map((p, i) => (
            <g key={`${p.tick}`} data-point={i}>
              {p.step ? (
                // A held value: a square, so it reads differently from a ramp's round point.
                <rect x={p.tick * k - r} y={y(p.value) - r} width={2 * r} height={2 * r} className={`auto-point ${isSel(i) ? "selected" : ""}`} />
              ) : (
                <circle cx={p.tick * k} cy={y(p.value)} r={r} className={`auto-point ${isSel(i) ? "selected" : ""}`} />
              )}
            </g>
          ))}
        </svg>
        {readout && (
          <div className="auto-readout" style={{ left: readout.x + 10, top: Math.max(0, readout.y - 22) }}>
            {readout.text}
          </div>
        )}
      </div>
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <PointMenu track={track} param={param} index={menu.index} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

function PointMenu({ track, param, index, onClose }: { track: Track; param: AutoParam; index: number | null; onClose: () => void }) {
  const point = index !== null ? lanePoints(track, param)[index] : undefined;
  const ref = { trackId: track.id, param, index: index ?? 0 };
  const items: (MenuItem | "separator")[] = point
    ? [
        {
          label: point.step ? "Ramp to the next point" : "Hold until the next point",
          onSelect: () => automationEdits.setStep(ref, !point.step),
          title: point.step ? "Change smoothly from this value to the next" : "Keep this value, then jump at the next point",
        },
        { label: "Delete point", shortcut: "⌫", onSelect: () => automationEdits.remove(ref), danger: true },
      ]
    : [
        ...(lanePoints(track, param).length
          ? [{ label: "Right-click a point to hold or delete it", onSelect: () => {}, disabled: true }, "separator" as const]
          : []),
        { label: `Clear ${AUTO_PARAMS[param].label.toLowerCase()} lane`, onSelect: () => automationEdits.clear(track.id, param), disabled: !lanePoints(track, param).length, danger: true },
      ];
  return <Menu items={items} onClose={onClose} />;
}

function LaneHeader({ track, param, slot, lanes, value, automated, hint }: { track: Track; param: AutoParam; slot: number; lanes: AutoParam[]; value: string; automated: boolean; hint: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const unshown = paramsFor(track).filter((p) => !lanes.includes(p));
  const items: (MenuItem | "separator")[] = [
    ...unshown.map((p) => ({ label: `Add ${AUTO_PARAMS[p].label} lane`, onSelect: () => showLane(track.id, p) })),
    ...(unshown.length ? (["separator"] as const) : []),
    { label: "Clear lane", onSelect: () => automationEdits.clear(track.id, param), disabled: !automated, danger: true },
    { label: "Hide lane", onSelect: () => hideLane(track.id, param), title: "Its points stay and keep playing" },
  ];
  return (
    <div className="row-header auto-header" style={{ borderLeftColor: track.color }} title={hint || undefined}>
      <select
        className="auto-param"
        value={param}
        aria-label={`${track.name} automation lane`}
        onChange={(e) => showLane(track.id, e.target.value as AutoParam, slot)}
      >
        {paramsFor(track).map((p) => (
          <option key={p} value={p} disabled={p !== param && lanes.includes(p)}>
            {AUTO_PARAMS[p].label}
            {lanePoints(track, p).length ? " •" : ""}
          </option>
        ))}
      </select>
      <span className={`auto-value ${automated ? "" : "resting"}`} title={automated ? "Value at the playhead" : "No points: the track's own setting"}>
        {value}
      </span>
      <button
        className="ghost auto-more"
        aria-label={`Options for the ${AUTO_PARAMS[param].label.toLowerCase()} lane`}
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
