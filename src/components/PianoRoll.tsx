// Piano roll: edits the pattern of one clip. The grid, keys, ruler and
// velocity lane are canvases drawn from a single `draw()`; React renders only
// the toolbar and the frame.

import { produce } from "immer";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { engine } from "../engine/api";
import { assignChannels, clipNotes } from "../model/compile";
import { GM_DRUM_NAMES } from "../model/gm";
import { keyAt } from "../model/keys";
import {
  addNote,
  copyNotes,
  deleteNotes,
  floorToGrid,
  moveNotes,
  resizeNotes,
  rollGridTicks,
  setVelocities,
  snapToGrid,
} from "../model/notes";
import { inScale, isBlackKey, pitchName, snapToScale, type Key } from "../model/scales";
import { barTicksFor, beatTicks, tickToPosition } from "../model/time";
import { newId, type Note, type Project } from "../model/types";
import { clipEdits } from "../state/clipEdits";
import { useProject } from "../state/project";
import {
  closeRoll,
  noteEdits,
  playheadInPattern,
  rollTarget,
  selectNotes,
  setChordView,
  setDrumView,
  toggleOtherTracks,
  setRollHeight,
  setRollZoom,
  useRoll,
  zoomRollX,
  zoomRollY,
  type RollTarget,
} from "../state/roll";
import { toggleAudition, useTransport } from "../state/transport";
import { setFocus } from "../state/view";
import { CloseIcon, LinkIcon, LoopIcon } from "./Icons";
import { GridSelect, ToolCard, ToolShelf } from "./ToolShelf";
import { InlineEdit } from "./InlineEdit";
import { StepGrid } from "./StepGrid";
import { ChordView } from "./ChordView";
import { chordPartNotes } from "../model/chordParts";
import { ZoomControls } from "./ZoomControls";
import { registerPinch } from "../touch";
import { dropTargets } from "../dragOut";
import { coarsePointer, useCompact } from "../compact";

const RULER_H = 22;
const VEL_H = 72;
const VEL_H_COMPACT = 44;
const DRAG_THRESHOLD = 3;
const DOUBLE_CLICK_MS = 350;

export function PianoRoll() {
  const clipId = useRoll((s) => s.clipId);
  const height = useRoll((s) => s.height);
  const compact = useCompact();
  const drumView = useRoll((s) => s.drumView);
  const chordView = useRoll((s) => s.chordView);
  const project = useProject((s) => s.project);
  const target = useMemo(() => rollTarget(project, clipId), [project, clipId]);

  useEffect(() => {
    if (clipId && !target) closeRoll();
  }, [clipId, target]);

  if (!target) return null;
  return (
    <div
      className="roll"
      // Compact: the roll takes most of the screen (styles.css), not the dragged height.
      style={compact ? undefined : { flexBasis: height }}
      onPointerDownCapture={(e) => {
        setFocus("roll");
        // Canvases can't take focus; drop it from toolbar controls so shortcuts reach the roll.
        if ((e.target as HTMLElement).tagName === "CANVAS" || (e.target as HTMLElement).classList.contains("roll-scroll")) {
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
      }}
    >
      {!compact && <ResizeHandle />}
      <RollToolbar target={target} />
      <div className="roll-main">
        <ToolShelf isDrum={target.track.isDrum} />
        <ToolCard target={target} />
        {target.track.isDrum && drumView === "steps" ? (
          <StepGrid target={target} />
        ) : !target.track.isDrum && chordView === "chords" ? (
          <ChordView target={target} />
        ) : (
          <RollEditor target={target} />
        )}
      </div>
    </div>
  );
}

function ResizeHandle() {
  const onPointerDown = (e: React.PointerEvent) => {
    const startY = e.clientY;
    const startH = useRoll.getState().height;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setRollHeight(startH + startY - ev.clientY);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return <div className="roll-resize" onPointerDown={onPointerDown} title="Drag to resize the editor" />;
}

// ── Toolbar ──────────────────────────────────────────────────────────────

function RollToolbar({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const auditioning = useTransport((s) => s.auditionClipId === clip.id);
  const ready = useTransport((s) => s.status.state === "ready");
  const [renaming, setRenaming] = useState(false);
  const [editingLength, setEditingLength] = useState(false);
  const drumView = useRoll((s) => s.drumView);
  const chordView = useRoll((s) => s.chordView);
  const showOthers = useRoll((s) => s.showOtherTracks);

  const linked = project.clips.filter((c) => c.patternId === pattern.id).length;
  const meter = tickToPosition(project.ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(project.ppq, meter);
  const beatT = beatTicks(project.ppq, meter.den);
  const bars = pattern.lengthTicks / barT;
  const barsLabel = Number.isInteger(bars) ? String(bars) : bars.toFixed(2).replace(/0$/, "");

  const setBars = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return;
    noteEdits.setLength(Math.max(beatT, Math.round((n * barT) / beatT) * beatT));
  };

  return (
    <div className="roll-toolbar">
      <div className="roll-toolbar-main">
      <span className="roll-title">
      <span className="roll-swatch" style={{ background: track.color }} />
      <span className="roll-track">{track.name}</span>
      <span className="roll-sep">/</span>
      {renaming ? (
        <InlineEdit
          value={pattern.name}
          width={140}
          style={{ position: "static" }}
          onCommit={(v) => {
            setRenaming(false);
            clipEdits.rename(pattern.id, v);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <span className="roll-name" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
          {pattern.name}
        </span>
      )}
      </span>
      {linked > 1 && (
        <span className="roll-group">
          <span className="linked-note" title={`${linked} clips play this loop; edits change all of them`}>
            <LinkIcon size={12} /> {linked}<span className="linked-word"> linked</span>
          </span>
          <button onClick={noteEdits.makeUnique} title="Give this clip its own copy of the loop (⌘U)">
            Make unique
          </button>
        </span>
      )}

      {track.isDrum && (
        <span className="segmented" role="group" aria-label="Drum view">
          <button className={drumView === "steps" ? "on" : ""} onClick={() => setDrumView("steps")} title="A row per drum sound: click steps on and off">
            Steps
          </button>
          <button className={drumView === "roll" ? "on" : ""} onClick={() => setDrumView("roll")} title="The full piano roll, with lengths and free timing">
            Notes
          </button>
        </span>
      )}
      {!track.isDrum && (
        <span className="segmented" role="group" aria-label="Editor view">
          <button className={chordView === "notes" ? "on" : ""} onClick={() => setChordView("notes")} title="Edit the loop note by note">
            Notes
          </button>
          <button className={chordView === "chords" ? "on" : ""} onClick={() => setChordView("chords")} title="Lay out chords and set their rhythm">
            Chords
          </button>
        </span>
      )}
      {(track.isDrum ? drumView === "roll" : chordView === "notes") && (
        <label className="roll-group" title="Draw the notes other tracks play here, faintly, for reference">
          <input type="checkbox" checked={showOthers} onChange={toggleOtherTracks} />
          Other tracks
        </label>
      )}

      <label className="roll-group" title="Grid for drawing, moving and quantizing">
        Grid
        <GridSelect />
      </label>

      <span className="roll-group" title="Loop length; drag the marker in the ruler for finer steps">
        Length
        <button className="small" onClick={() => setBars(bars - 1)} disabled={bars <= 1}>
          −
        </button>
        {editingLength ? (
          <InlineEdit
            value={barsLabel}
            width={44}
            style={{ position: "static" }}
            onCommit={(v) => {
              setEditingLength(false);
              setBars(parseFloat(v));
            }}
            onCancel={() => setEditingLength(false)}
          />
        ) : (
          <span className="roll-length" onClick={() => setEditingLength(true)} title="Click to type a length in bars">
            {barsLabel} {bars === 1 ? "bar" : "bars"}
          </span>
        )}
        <button className="small" onClick={() => setBars(Math.floor(bars) + 1)}>
          +
        </button>
      </span>

      </div>
      <div className="roll-toolbar-end">
        <button className={auditioning ? "on" : ""} onClick={() => toggleAudition(clip.id)} disabled={!ready} title="Loop just this clip from its start (Space stops it)">
          <LoopIcon size={12} /> Audition
        </button>
        <button className="small ghost" onClick={closeRoll} title="Close the editor (Esc with nothing selected)" aria-label="Close the editor">
          <CloseIcon size={12} />
        </button>
      </div>
    </div>
  );
}

// ── Editor ───────────────────────────────────────────────────────────────

type Drag =
  | { kind: "move"; ids: string[]; dTick: number; dPitch: number; copy: boolean }
  | { kind: "resize"; ids: string[]; edge: "start" | "end"; dTick: number }
  | { kind: "draw"; note: Note }
  | { kind: "marquee"; x0: number; y0: number; x1: number; y1: number; base: string[] }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "velocity"; values: Record<string, number> }
  | { kind: "length"; tick: number }
  | { kind: "chord"; notes: Note[] };

interface Geometry {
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

interface Hit {
  note: Note;
  zone: "body" | "start" | "end";
}

function RollEditor({ target }: { target: RollTarget }) {
  const roll = useRoll();
  const velH = useCompact() ? VEL_H_COMPACT : VEL_H;
  const playing = useTransport((s) => s.playing);
  const auditionClipId = useTransport((s) => s.auditionClipId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLCanvasElement>(null);
  const keysRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const velRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const dragRef = useRef<Drag | null>(null);
  const previewPitch = useRef<number | null>(null);
  const lastDown = useRef({ t: 0, x: 0, y: 0 });
  const zoomAnchor = useRef<{ tick?: number; pitch?: number; px: number; py: number } | null>(null);

  const { project, clip, pattern, track } = target;
  const isDrum = track.isDrum;
  const key: Key | null = isDrum ? null : keyAt(project, clip.startTick);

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
      ...chordPartNotes(pattern).map((n) => ({ startTick: n.startTick, durationTicks: n.durationTicks, pitch: n.pitch, color: track.color })),
    ],
    [roll.showOtherTracks, project, clip.id, geo.L, geo.barT, pattern, track.color],
  );

  // Everything draw() needs, refreshed every render so callbacks see current values.
  const live = useRef({ target, geo, roll, key, size, ghosts });
  live.current = { target, geo, roll, key, size, ghosts };

  const channel = useMemo(() => assignChannels(project.tracks).get(track.id) ?? 0, [project.tracks, track.id]);

  // ── Sound preview ──
  const previewOff = useCallback(() => {
    if (previewPitch.current !== null) engine.previewNote(channel, previewPitch.current, 0, false);
    previewPitch.current = null;
  }, [channel]);
  const previewOn = useCallback(
    (pitch: number, velocity: number) => {
      if (previewPitch.current === pitch) return;
      previewOff();
      if (useTransport.getState().playing || useTransport.getState().auditionClipId) return;
      previewPitch.current = pitch;
      engine.previewNote(channel, pitch, velocity, true);
    },
    [channel, previewOff],
  );
  useEffect(() => previewOff, [previewOff]);

  // ── Sizing ──
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit the loop and centre the notes when a clip opens.
  const fittedFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || size.w === 0 || fittedFor.current === clip.id) return;
    fittedFor.current = clip.id;
    const quarters = pattern.lengthTicks / project.ppq;
    const px = Math.min(240, Math.max(24, ((size.w - 24) / Math.max(quarters, 1)) * 1));
    useRoll.setState({ pxPerQuarter: px });
    const pitches = pattern.notes.map((n) => n.pitch);
    const centre = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : isDrum ? 42 : 60;
    el.scrollLeft = 0;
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
    const { target: t, geo: g, roll: r, key: k, size: s, ghosts: gh } = live.current;
    const sx = el.scrollLeft;
    const sy = el.scrollTop;
    const drag = dragRef.current;
    const notes = displayNotes(t.project, t.pattern.id, drag);
    const selected = selectionWithDrag(r.selectedNoteIds, drag);
    const playTick = playheadInPattern(t);
    drawGrid(gridRef.current, s, sx, sy, g, t, notes, selected, k, drag, playTick, r.insertTick, gh);
    drawKeys(keysRef.current, g.keysW, s.h, sy, g, k, t.track.isDrum, previewPitch.current);
    drawRuler(rulerRef.current, s.w, sx, g, drag?.kind === "length" ? drag.tick : g.L, r.insertTick, playTick);
    drawVelocity(velRef.current, s.w, sx, g, notes, selected, t.track.color);
  }, []);
  const requestDraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(requestDraw);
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

  // ⌘-scroll zooms time, ⌥-scroll zooms pitch rows.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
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
    el.addEventListener("wheel", onWheel, { passive: false });
    // Pinch zooms time, about the pinch centre.
    const unpinch = registerPinch(el, (factor, clientX, clientY) => {
      const r = el.getBoundingClientRect();
      const px = clientX - r.left;
      zoomAnchor.current = { tick: (px + el.scrollLeft) / live.current.geo.ppt, px, py: clientY - r.top };
      zoomRollX(factor);
    });
    return () => {
      el.removeEventListener("wheel", onWheel);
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

  // ── Geometry helpers ──
  const toContent = (e: { clientX: number; clientY: number }) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left + el.scrollLeft, y: e.clientY - r.top + el.scrollTop };
  };
  const pitchAtY = (y: number) => Math.max(0, Math.min(127, 127 - Math.floor(y / geo.rowH)));

  const hitTest = (x: number, y: number): Hit | null => {
    const pitch = pitchAtY(y);
    const notes = pattern.notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (n.pitch !== pitch) continue;
      const x0 = n.startTick * geo.ppt;
      const x1 = (n.startTick + n.durationTicks) * geo.ppt;
      if (x < x0 || x >= x1) continue;
      const w = x1 - x0;
      // Fingers get wider edge zones (still leaving the middle to move the note).
      const z = coarsePointer ? 2 : 1;
      if (w >= 14 * z && x >= x1 - 6 * z) return { note: n, zone: "end" };
      if (w >= 14 * z && x < x0 + 4 * z) return { note: n, zone: "start" };
      if (w >= 8 && w < 14 * z && x >= x0 + w / 2) return { note: n, zone: "end" };
      return { note: n, zone: "body" };
    }
    return null;
  };

  const snap = (tick: number, free: boolean) => (free ? Math.round(tick) : snapToGrid(tick, geo.gridT));
  const scalePitch = (pitch: number, dir: 1 | -1) => (roll.scaleSnap && key ? snapToScale(pitch, key, dir) : pitch);

  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    requestDraw();
  };

  /** Pointer capture + move/up wiring shared by every gesture. */
  const track_ = (e: React.PointerEvent, el: HTMLElement, onMove: (ev: PointerEvent) => void, onUp: (ev: PointerEvent) => void) => {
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

  const edit = useProject.getState().edit;

  /** Scroll the roll with the pointer (one finger, or a mouse with the Pan tool); `onTap` if it never moved. */
  const startPan = (e: React.PointerEvent, el: HTMLElement, onTap: () => void) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    const left = el.scrollLeft;
    const top = el.scrollTop;
    let moved = false;
    track_(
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
  const onGridPointerDown = (e: React.PointerEvent) => {
    const el = scrollRef.current!;
    const { x, y } = toContent(e);
    // Ignore clicks on the scrollbars.
    const r = el.getBoundingClientRect();
    if (e.clientX - r.left >= el.clientWidth || e.clientY - r.top >= el.clientHeight) return;
    const now = performance.now();
    const isDouble = now - lastDown.current.t < DOUBLE_CLICK_MS && Math.hypot(x - lastDown.current.x, y - lastDown.current.y) < 6;
    lastDown.current = { t: isDouble ? 0 : now, x, y };
    const hit = hitTest(x, y);
    const pid = pattern.id;

    // Right button: erase what the pointer passes over.
    if (e.button === 2) {
      const ids = new Set<string>(hit ? [hit.note.id] : []);
      setDrag({ kind: "erase", ids });
      track_(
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
            edit(ids.size > 1 ? "Delete notes" : "Delete note", (d) => deleteNotes(d, pid, ids));
            selectNotes(useRoll.getState().selectedNoteIds.filter((id) => !ids.has(id)));
          }
        },
      );
      return;
    }
    if (e.button !== 0) return;

    const drawMode = roll.tool === "draw";
    const pan = roll.tool === "pan";
    // A double-click on a note deletes it, once released without moving: a
    // quick tap-then-drag (select, then move it) stays a move.
    const deleteOnRelease = !!hit && isDouble && !drawMode;
    const deleteHit = () => {
      edit("Delete note", (d) => deleteNotes(d, pid, [hit!.note.id]));
      selectNotes(useRoll.getState().selectedNoteIds.filter((id) => id !== hit!.note.id));
    };

    if (hit) {
      const n = hit.note;
      if (e.shiftKey && hit.zone === "body") {
        const sel = useRoll.getState().selectedNoteIds;
        selectNotes(sel.includes(n.id) ? sel.filter((id) => id !== n.id) : [...sel, n.id]);
        return;
      }
      let ids = useRoll.getState().selectedNoteIds.filter((id) => pattern.notes.some((m) => m.id === id));
      // Pan tool, touch: as with clips, a finger on a note that isn't
      // selected scrolls; a tap selects it, and then it drags.
      if (pan && e.pointerType === "touch" && !ids.includes(n.id)) {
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
      track_(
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
            const rawPitch = pitchAtY(p.y);
            const pitch = scalePitch(rawPitch, rawPitch >= n.pitch ? 1 : -1);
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
          if (!moved || !d) return;
          if (d.kind === "move") {
            if (d.copy) noteEdits.copyTo(d.ids, d.dTick, d.dPitch);
            else if (d.dTick || d.dPitch) edit(d.ids.length > 1 ? "Move notes" : "Move note", (dr) => moveNotes(dr, pid, d.ids, d.dTick, d.dPitch));
          } else if (d.kind === "resize" && d.dTick) {
            edit(d.ids.length > 1 ? "Resize notes" : "Resize note", (dr) => resizeNotes(dr, pid, d.ids, d.edge, d.dTick, minLength(geo)));
            const after = rollTarget()?.pattern.notes.find((m) => m.id === n.id);
            if (after) useRoll.setState({ noteLength: after.durationTicks });
          }
        },
      );
      return;
    }

    // Empty space.
    const tick = x / geo.ppt;
    useRoll.setState({ insertTick: Math.max(0, floorToGrid(tick, geo.gridT)) });
    if (drawMode || isDouble) {
      const start = Math.max(0, floorToGrid(tick, geo.gridT));
      const pitch = scalePitch(pitchAtY(y), 1);
      const note: Note = { id: newId("note"), pitch, startTick: start, durationTicks: Math.max(minLength(geo), roll.noteLength), velocity: roll.velocity };
      setDrag({ kind: "draw", note });
      previewOn(pitch, note.velocity);
      let stretched = false;
      track_(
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
          edit("Add note", (dr) => void addNote(dr, pid, d.note, d.note.id));
          selectNotes([d.note.id]);
          if (stretched) useRoll.setState({ noteLength: d.note.durationTicks });
        },
      );
      return;
    }

    // Pan tool: drag the view; a tap clears the selection.
    if (pan && !e.shiftKey) {
      startPan(e, el, () => selectNotes([]));
      return;
    }

    // Selection box.
    const base = e.shiftKey ? useRoll.getState().selectedNoteIds : [];
    if (!e.shiftKey) selectNotes([]);
    track_(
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

  const onGridHover = (e: React.PointerEvent) => {
    if (e.buttons || dragRef.current) return;
    const { x, y } = toContent(e);
    const hit = hitTest(x, y);
    const el = scrollRef.current!;
    el.style.cursor = hit ? (hit.zone === "body" ? "grab" : "ew-resize") : roll.tool === "draw" ? "crosshair" : roll.tool === "pan" ? "grab" : "default";
  };

  // ── Keys ──
  const onKeysPointerDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    const at = (ev: { clientY: number }) => pitchAtY(ev.clientY - el.getBoundingClientRect().top + scrollRef.current!.scrollTop);
    previewOn(at(e), 100);
    requestDraw();
    track_(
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
      track_(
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
    track_(e, el, apply, () => {
      setDrag(null);
      if (Object.keys(values).length) {
        edit("Change velocity", (d) => setVelocities(d, pattern.id, values));
        const vs = Object.values(values);
        useRoll.setState({ velocity: vs[vs.length - 1] });
      }
    });
  };

  const px = (n: number) => `${n}px`;
  return (
    <div className="roll-body" style={{ gridTemplateColumns: `${geo.keysW}px 1fr`, gridTemplateRows: `${RULER_H}px minmax(0, 1fr) ${velH}px` }}>
      <div className="roll-corner" />
      <canvas ref={rulerRef} className="roll-ruler" style={{ width: px(size.w), height: px(RULER_H) }} onPointerDown={onRulerPointerDown} onPointerMove={onRulerHover} />
      <canvas ref={keysRef} className="roll-keys" style={{ width: px(geo.keysW), height: px(size.h) }} onPointerDown={onKeysPointerDown} />
      <div ref={scrollRef} className="roll-scroll" onScroll={requestDraw} onPointerDown={onGridPointerDown} onPointerMove={onGridHover} onContextMenu={(e) => e.preventDefault()}>
        <canvas ref={gridRef} className="roll-grid" style={{ width: px(size.w), height: px(size.h) }} />
        <div style={{ width: px(geo.contentW), height: px(Math.max(0, geo.contentH - size.h)) }} />
      </div>
      <ZoomControls
        className="floating"
        fits="the loop"
        onZoomOut={() => zoomRollX(1 / 1.25)}
        onZoomIn={() => zoomRollX(1.25)}
        onFit={() => {
          setRollZoom((size.w - 24) / Math.max(pattern.lengthTicks / project.ppq, 1));
          if (scrollRef.current) scrollRef.current.scrollLeft = 0;
        }}
      />
      <div className="roll-vel-label">Velocity</div>
      <canvas ref={velRef} className="roll-vel" style={{ width: px(size.w), height: px(velH) }} onPointerDown={onVelPointerDown} title="Drag to set velocity (only selected notes, if any)" />
    </div>
  );
}

// ── Pure helpers ─────────────────────────────────────────────────────────

interface GhostNote {
  startTick: number;
  durationTicks: number;
  pitch: number;
  color: string;
}

/**
 * Notes other tracks play while this clip's loop plays its first pass (and
 * `spanTicks` on), in pattern ticks. Drum loops see other drum tracks;
 * instrument loops see other instruments. Muted tracks are left out.
 */
function otherTrackNotes(project: Project, clipId: string, spanTicks: number): GhostNote[] {
  const clip = project.clips.find((c) => c.id === clipId);
  const pattern = clip && project.patterns[clip.patternId];
  const self = clip && project.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !pattern || !self || pattern.lengthTicks <= 0) return [];
  const passStart = clip.startTick - (clip.offsetTicks % pattern.lengthTicks);
  const out: GhostNote[] = [];
  for (const t of project.tracks) {
    if (t.id === self.id || t.mute || t.isDrum !== self.isDrum) continue;
    for (const c of project.clips) {
      if (c.trackId !== t.id || c.startTick >= passStart + spanTicks || c.startTick + c.lengthTicks <= passStart) continue;
      const pat = project.patterns[c.patternId];
      if (!pat) continue;
      for (const n of clipNotes(c, pat)) {
        const rel = n.tick - passStart;
        if (rel + n.duration <= 0 || rel >= spanTicks) continue;
        out.push({ startTick: rel, durationTicks: n.duration, pitch: n.pitch, color: t.color });
      }
    }
  }
  return out;
}

const minLength = (g: Geometry) => Math.max(10, Math.min(g.gridT, g.ppq / 8));

/** The pattern's notes with an in-progress drag applied. */
function displayNotes(project: Project, patternId: string, drag: Drag | null): Note[] {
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

function selectionWithDrag(selected: string[], drag: Drag | null): Set<string> {
  if (drag?.kind === "move" && drag.copy) return new Set(drag.ids.map((id) => `${id}~copy`));
  if (drag?.kind === "draw") return new Set([drag.note.id]);
  if (drag?.kind === "chord") return new Set(drag.notes.map((n) => n.id));
  return new Set(selected);
}

function marqueeSelection(notes: Note[], m: { x0: number; y0: number; x1: number; y1: number; base: string[] }, g: Geometry): string[] {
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

const ACCENT = "#f0883e";
const COLORS = {
  white: "#222326",
  black: "#1c1d1f",
  outOfScale: "#18191b",
  root: "rgba(240, 136, 62, 0.09)",
  rowLine: "rgba(255,255,255,0.03)",
  octave: "rgba(255,255,255,0.11)",
  gridLine: "rgba(255,255,255,0.04)",
  beatLine: "rgba(255,255,255,0.08)",
  barLine: "rgba(255,255,255,0.19)",
  outside: "rgba(8,8,10,0.55)",
  accent: ACCENT,
  accentSoft: "rgba(240, 136, 62, 0.1)",
  insert: "rgba(240, 136, 62, 0.45)",
  text: "#e6e6e8",
  muted: "#94959b",
  playhead: "#ffffff",
  rulerBg: "#202124",
  velBg: "#1c1d1f",
  keyWhite: "#d6d7db",
  keyWhiteOut: "#9a9ba1",
  keyBlack: "#17181a",
  drumRow: "#2a2b2f",
  drumRowEmpty: "#202124",
};

function verticalLines(ctx: CanvasRenderingContext2D, w: number, h: number, sx: number, g: Geometry) {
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

function drawGrid(
  canvas: HTMLCanvasElement | null,
  s: { w: number; h: number },
  sx: number,
  sy: number,
  g: Geometry,
  t: RollTarget,
  notes: Note[],
  selected: Set<string>,
  key: Key | null,
  drag: Drag | null,
  playTick: number | null,
  insertTick: number,
  ghosts: GhostNote[],
) {
  const ctx = prepare(canvas, s.w, s.h);
  if (!ctx) return;
  const top = Math.max(0, Math.floor(sy / g.rowH));
  const bottom = Math.min(127, Math.ceil((sy + s.h) / g.rowH));
  // Rows.
  for (let row = top; row <= bottom; row++) {
    const pitch = 127 - row;
    const y = row * g.rowH - sy;
    ctx.fillStyle = key && !inScale(pitch, key) ? COLORS.outOfScale : isBlackKey(pitch) ? COLORS.black : COLORS.white;
    ctx.fillRect(0, y, s.w, g.rowH);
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
  ctx.font = "10px -apple-system, system-ui, sans-serif";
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
    ctx.strokeStyle = sel ? "#ffffff" : "rgba(0,0,0,0.45)";
    ctx.strokeRect(Math.round(x) + 0.5, Math.round(y + 1) + 0.5, Math.max(1, Math.round(w) - 1), g.rowH - 3);
    if (w > 30 && g.rowH >= 10) {
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillText(t.track.isDrum ? (GM_DRUM_NAMES[n.pitch] ?? pitchName(n.pitch)) : pitchName(n.pitch), x + 3, y + g.rowH / 2, w - 5);
    }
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

function drawKeys(canvas: HTMLCanvasElement | null, w: number, h: number, sy: number, g: Geometry, key: Key | null, isDrum: boolean, sounding: number | null) {
  const ctx = prepare(canvas, w, h);
  if (!ctx) return;
  ctx.font = "9px -apple-system, system-ui, sans-serif";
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
      if (g.rowH >= 9 && GM_DRUM_NAMES[pitch]) {
        ctx.fillStyle = COLORS.text;
        ctx.fillText(GM_DRUM_NAMES[pitch], 4, y + g.rowH / 2, w - 8);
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
    if (pitch % 12 === 0 && g.rowH >= 8) {
      ctx.fillStyle = COLORS.keyBlack;
      ctx.fillText(pitchName(pitch), w - 26, y + g.rowH / 2);
    }
  }
}

function drawRuler(canvas: HTMLCanvasElement | null, w: number, sx: number, g: Geometry, L: number, insertTick: number, playTick: number | null) {
  const ctx = prepare(canvas, w, RULER_H);
  if (!ctx) return;
  ctx.fillStyle = COLORS.rulerBg;
  ctx.fillRect(0, 0, w, RULER_H);
  ctx.font = "10px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "top";
  const beatPx = g.beatT * g.ppt;
  const step = beatPx >= 6 ? g.beatT : g.barT;
  const first = Math.floor(sx / g.ppt / step) * step;
  for (let t = first; t * g.ppt - sx < w; t += step) {
    const x = Math.round(t * g.ppt - sx) + 0.5;
    const isBar = t % g.barT === 0;
    ctx.strokeStyle = isBar ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.15)";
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

function drawVelocity(canvas: HTMLCanvasElement | null, w: number, sx: number, g: Geometry, notes: Note[], selected: Set<string>, color: string) {
  const H = canvas?.clientHeight || VEL_H; // shorter in the compact layout
  const ctx = prepare(canvas, w, H);
  if (!ctx) return;
  ctx.fillStyle = COLORS.velBg;
  ctx.fillRect(0, 0, w, H);
  ctx.lineWidth = 1;
  verticalLines(ctx, w, H, sx, g);
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(0, H - 3 - ((H - 8) * 100) / 127, w, 1);
  const ordered = [...notes].sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
  for (const n of ordered) {
    const x = Math.round(n.startTick * g.ppt - sx);
    if (x < -4 || x > w + 4) continue;
    const top = H - 3 - ((H - 8) * n.velocity) / 127;
    const sel = selected.has(n.id);
    ctx.fillStyle = sel ? "#ffffff" : color;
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
