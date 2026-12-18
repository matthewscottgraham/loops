// The piano roll's note editor: sizing, scrolling and zoom, the drawing loop,
// and the layout of its canvases. Gestures live in useRollGestures, drawing
// in draw.ts.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { chordPartNotes, loopKeyAt } from "../../model/chordParts";
import { assignChannels } from "../../model/compile";
import { keyAt } from "../../model/keys";
import { addNote, floorToGrid, rollGridTicks } from "../../model/notes";
import { newId } from "../../model/types";
import { Menu, Popover } from "../Popover";
import type { Key } from "../../model/scales";
import { barTicksFor, beatTicks, tickToPosition } from "../../model/time";
import { CaretIcon } from "../Icons";
import { editLoop, noteEdits, playheadInPattern, selectNotes, fitRollZoom, toggleVelocity, useRoll, zoomRollX, zoomRollY, type RollTarget } from "../../state/roll";
import { useTransport } from "../../state/transport";
import { useCompact } from "../../compact";
import { dropTargets } from "../../dragOut";
import { registerPinch } from "../../touch";
import { ZoomControls } from "../ZoomControls";
import { onThemeChange } from "../../theme/applyTheme";
import { drawGrid, drawKeys, drawRuler, drawVelocity } from "./draw";
import { pendingChord } from "../chordTool";
import { displayNotes, minLength, otherTrackNotes, selectionWithDrag } from "./geometry";
import { RULER_H, VEL_BAR_H, VEL_BAR_H_COMPACT, VEL_H, VEL_H_COMPACT, type Drag, type Geometry } from "./types";
import { useNotePreview } from "./useNotePreview";
import { useRollGestures } from "./useRollGestures";
import { t } from "../../i18n";

/** One wheel line, for mice that report lines rather than pixels. */
const WHEEL_LINE_PX = 16;

export function RollEditor({ target }: { target: RollTarget }) {
  const roll = useRoll();
  const compact = useCompact();
  const velOpen = roll.showVelocity;
  const velH = velOpen ? (compact ? VEL_H_COMPACT : VEL_H) : compact ? VEL_BAR_H_COMPACT : VEL_BAR_H;
  const playing = useTransport((s) => s.playing);
  const auditionClipId = useTransport((s) => s.auditionClipId);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLCanvasElement>(null);
  const keysRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const velRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const dragRef = useRef<Drag | null>(null);
  const zoomAnchor = useRef<{ tick?: number; pitch?: number; px: number; py: number } | null>(null);

  const { project, clip, pattern, track } = target;
  const isDrum = track.isDrum;
  // The key only shades the rows (the toggle in the toolbar).
  const key: Key | null = isDrum || !roll.highlightKey ? null : keyAt(project, clip.startTick);

  const geo: Geometry = useMemo(() => {
    const ppq = project.ppq;
    const meter = tickToPosition(ppq, project.meterMap, clip.startTick).meter;
    const barT = barTicksFor(ppq, meter);
    const ppt = roll.pxPerQuarter / ppq;
    const lastEnd = pattern.notes.reduce((m, n) => Math.max(m, n.startTick + n.durationTicks), 0);
    const contentTicks = Math.max(pattern.lengthTicks, lastEnd) + barT;
    return {
      ppq,
      ppt,
      rowH: roll.rowHeight,
      barT,
      beatT: beatTicks(ppq, meter.den),
      gridT: rollGridTicks(ppq, roll.grid),
      L: pattern.lengthTicks,
      contentW: Math.max(size.w, Math.ceil(contentTicks * ppt)),
      contentH: 128 * roll.rowHeight,
      keysW: isDrum ? 124 : 52,
    };
  }, [project.ppq, project.meterMap, clip.startTick, pattern, roll.pxPerQuarter, roll.rowHeight, roll.grid, size.w, isDrum]);

  // Other tracks' notes under this loop's first pass, drawn faintly for reference.
  // The chord part plays here too (it's edited in the Chords view), so it's drawn the same way.
  const ghosts = useMemo(
    () => [
      ...(roll.showOtherTracks ? otherTrackNotes(project, clip.id, geo.L + geo.barT) : []),
      ...chordPartNotes(pattern, loopKeyAt(project, clip.startTick)).map((n) => ({ startTick: n.startTick, durationTicks: n.durationTicks, pitch: n.pitch, color: track.color })),
    ],
    [roll.showOtherTracks, project, clip.id, clip.startTick, geo.L, geo.barT, pattern, track.color],
  );

  // While the Chord tool is open on the notes, the chord or arpeggio it would add, at the insert marker.
  const chordToolOpen = roll.card === "chord" && !isDrum && roll.chordView === "notes";
  const pending = useMemo(
    () => (chordToolOpen ? pendingChord(target, roll.chord, roll.insertTick, roll.velocity).map((n) => ({ ...n, color: track.color })) : []),
    [chordToolOpen, target, roll.chord, roll.insertTick, roll.velocity, track.color],
  );

  // Keep the preview in the middle of the view: when it appears, and whenever it moves
  // (another chord or octave, or the marker moving on after Add).
  const pendingSpan = pending.length
    ? [
        Math.min(...pending.map((n) => n.pitch)),
        Math.max(...pending.map((n) => n.pitch)),
        Math.min(...pending.map((n) => n.startTick)),
        Math.max(...pending.map((n) => n.startTick + n.durationTicks)),
      ].join(":")
    : "";
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pendingSpan) return;
    const [lo, hi, start, end] = pendingSpan.split(":").map(Number);
    const g = live.current.geo;
    const midY = ((127 - hi) * g.rowH + (128 - lo) * g.rowH) / 2;
    const midX = ((start + end) / 2) * g.ppt;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({
      left: Math.max(0, midX - el.clientWidth / 2),
      top: Math.max(0, midY - el.clientHeight / 2),
      behavior: reduce ? "auto" : "smooth",
    });
  }, [pendingSpan]);

  // Everything draw() needs, refreshed every render so callbacks see current values.
  const live = useRef({ target, geo, roll, key, size, ghosts, pending });
  live.current = { target, geo, roll, key, size, ghosts, pending };

  const channel = useMemo(() => assignChannels(project.tracks).get(track.id) ?? 0, [project.tracks, track.id]);

  const { previewOn, previewOff, sounding } = useNotePreview(channel);

  // ── Sizing ──
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit the loop when a clip opens or the loop's length changes, and centre the notes when a clip opens.
  const fittedFor = useRef<{ clipId: string; length: number } | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const last = fittedFor.current;
    if (!el || size.w === 0 || (last?.clipId === clip.id && last.length === pattern.lengthTicks)) return;
    fittedFor.current = { clipId: clip.id, length: pattern.lengthTicks };
    fitRollZoom(size.w, pattern.lengthTicks, project.ppq);
    el.scrollLeft = 0;
    if (last?.clipId === clip.id) return;
    const pitches = pattern.notes.map((n) => n.pitch);
    const centre = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : isDrum ? 42 : 60;
    el.scrollTop = Math.max(0, (127 - centre) * roll.rowHeight - size.h / 2);
  }, [clip.id, size.w, size.h, pattern, project.ppq, isDrum, roll.rowHeight]);

  // Keep the point under the pointer still while zooming.
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = scrollRef.current;
    if (!a || !el) return;
    zoomAnchor.current = null;
    if (a.tick !== undefined) el.scrollLeft = a.tick * geo.ppt - a.px;
    if (a.pitch !== undefined) el.scrollTop = (127 - a.pitch) * geo.rowH - a.py;
  }, [geo.ppt, geo.rowH]);

  // ── Drawing ──
  const frame = useRef(0);
  const draw = useCallback(() => {
    frame.current = 0;
    const el = scrollRef.current;
    if (!el) return;
    const { target: t, geo: g, roll: r, key: k, size: s, ghosts: gh, pending: pd } = live.current;
    const sx = el.scrollLeft;
    const sy = el.scrollTop;
    const drag = dragRef.current;
    const notes = displayNotes(t.project, t.pattern.id, drag);
    const selected = selectionWithDrag(r.selectedNoteIds, drag);
    const playTick = playheadInPattern(t);
    drawGrid(gridRef.current, { size: s, scrollX: sx, scrollY: sy, geo: g, target: t, notes, selected, key: k, drag, playTick, insertTick: r.insertTick, ghosts: gh, pending: pd });
    drawKeys(keysRef.current, g.keysW, s.h, sy, g, k, t.track.isDrum, sounding.current);
    drawRuler(rulerRef.current, s.w, sx, g, drag?.kind === "length" ? drag.tick : g.L, r.insertTick, playTick);
    drawVelocity(velRef.current, s.w, sx, g, notes, selected, t.track.color);
  }, []);
  const requestDraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(requestDraw);
  // Canvas colours come from the theme, so repaint when it changes.
  useEffect(() => onThemeChange(requestDraw), [requestDraw]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    [],
  );

  // Animate the playhead while the song or an audition is running.
  useEffect(() => {
    if (!playing && !auditionClipId) return;
    let id = 0;
    const loop = () => {
      draw();
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing, auditionClipId, draw]);

  // ⌘-scroll zooms time, ⌥-scroll zooms pitch rows. The keys, ruler and
  // velocity lane sit outside the scroll area, so they pass the wheel on to it.
  useEffect(() => {
    const el = scrollRef.current;
    const body = bodyRef.current;
    if (!el || !body) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (el.contains(e.target as Node)) return; // it scrolls by itself
        e.preventDefault();
        const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : 1;
        el.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit, behavior: "instant" });
        return;
      }
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = Math.max(0, e.clientX - r.left);
      const py = e.clientY - r.top;
      const g = live.current.geo;
      const delta = e.deltaY || e.deltaX;
      if (e.altKey) {
        zoomAnchor.current = { pitch: 127 - (py + el.scrollTop) / g.rowH, px, py };
        zoomRollY(delta < 0 ? 1 : -1);
      } else {
        zoomAnchor.current = { tick: (px + el.scrollLeft) / g.ppt, px, py };
        zoomRollX(Math.exp(-delta * 0.01));
      }
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    // Pinch zooms time, about the pinch centre.
    const unpinch = registerPinch(el, (factor, clientX, clientY) => {
      const r = el.getBoundingClientRect();
      const px = clientX - r.left;
      zoomAnchor.current = { tick: (px + el.scrollLeft) / live.current.geo.ppt, px, py: clientY - r.top };
      zoomRollX(factor);
    });
    return () => {
      body.removeEventListener("wheel", onWheel);
      unpinch();
    };
  }, []);

  // Chords dragged from the Chord tool (dragOut.ts) land where they're dropped.
  useEffect(() => {
    dropTargets.chord = {
      at(x, y) {
        const el = scrollRef.current;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (x < r.left || y < r.top || x >= r.left + el.clientWidth || y >= r.top + el.clientHeight) return null;
        const g = live.current.geo;
        const cx = x - r.left + el.scrollLeft;
        const cy = y - r.top + el.scrollTop;
        return { tick: Math.max(0, floorToGrid(cx / g.ppt, g.gridT)), pitch: Math.max(0, Math.min(127, 127 - Math.floor(cy / g.rowH))) };
      },
      preview(notes) {
        dragRef.current = notes ? { kind: "chord", notes: notes.map((n, i) => ({ ...n, id: `chord~${i}` })) } : null;
        requestDraw();
      },
    };
    return () => {
      dropTargets.chord = null;
    };
  }, [requestDraw]);

  const { onGridPointerDown, onGridHover, onKeysPointerDown, onRulerPointerDown, onRulerHover, onVelPointerDown } = useRollGestures({
    scrollRef,
    dragRef,
    target,
    geo,
    roll,
    requestDraw,
    previewOn,
    previewOff,
    onEmptyTap: (at, spot) => setTapMenu({ at, ...spot }),
  });

  // ── The tap menu on empty space (touch), as in the arrangement's lanes ──
  const [tapMenu, setTapMenu] = useState<{ at: { x: number; y: number }; tick: number; pitch: number } | null>(null);
  const addNoteAt = (tick: number, pitch: number) => {
    const r = useRoll.getState();
    const note = { id: newId("note"), pitch, startTick: tick, durationTicks: Math.max(minLength(geo), r.noteLength), velocity: r.velocity };
    editLoop(t("Add note"), (d, id) => void addNote(d, id, note, note.id));
    selectNotes([note.id]);
    previewOn(pitch, note.velocity);
    window.setTimeout(() => {
      previewOff();
      requestDraw(); // the keyboard stops highlighting it
    }, 250);
  };

  const px = (n: number) => `${n}px`;
  return (
    <div ref={bodyRef} className="roll-body" style={{ gridTemplateColumns: `${geo.keysW}px 1fr`, gridTemplateRows: `${RULER_H}px minmax(0, 1fr) ${velH}px` }}>
      <div className="roll-corner" />
      <canvas ref={rulerRef} className="roll-ruler" style={{ width: px(size.w), height: px(RULER_H) }} onPointerDown={onRulerPointerDown} onPointerMove={onRulerHover} />
      <canvas ref={keysRef} className="roll-keys" style={{ width: px(geo.keysW), height: px(size.h) }} onPointerDown={onKeysPointerDown} />
      <div ref={scrollRef} className="roll-scroll" onScroll={requestDraw} onPointerDown={onGridPointerDown} onPointerMove={onGridHover} onContextMenu={(e) => e.preventDefault()}>
        <canvas ref={gridRef} className="roll-grid" style={{ width: px(size.w), height: px(size.h) }} />
        <div style={{ width: px(geo.contentW), height: px(Math.max(0, geo.contentH - size.h)) }} />
      </div>
      <ZoomControls
        className="floating"
        fit={t("Zoom to fit the loop")}
        onZoomOut={() => zoomRollX(1 / 1.25)}
        onZoomIn={() => zoomRollX(1.25)}
        onFit={() => {
          fitRollZoom(size.w, pattern.lengthTicks, project.ppq);
          if (scrollRef.current) scrollRef.current.scrollLeft = 0;
        }}
      />
      <button className={`roll-vel-toggle ${velOpen ? "open" : ""}`} onClick={toggleVelocity} aria-expanded={velOpen} title={velOpen ? t("Hide the velocity lane") : t("Show the velocity lane: how hard each note is played")}>
        <CaretIcon />
        {t("Velocity")}
      </button>
      {tapMenu && (
        <Popover at={tapMenu.at} onClose={() => setTapMenu(null)}>
          <Menu
            onClose={() => setTapMenu(null)}
            items={[
              { label: t("Add note here"), onSelect: () => addNoteAt(tapMenu.tick, tapMenu.pitch) },
              {
                label: t("Paste here"),
                disabled: !noteEdits.hasClipboard(),
                onSelect: () => {
                  useRoll.setState({ insertTick: tapMenu.tick });
                  noteEdits.paste();
                },
              },
            ]}
          />
        </Popover>
      )}
      {velOpen && <canvas ref={velRef} className="roll-vel" style={{ width: px(size.w), height: px(velH) }} onPointerDown={onVelPointerDown} title={t("Drag to set velocity (only selected notes, if any)")} />}
    </div>
  );
}
