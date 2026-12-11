// Track lanes and clip editing: select, move (Alt = linked copy), resize
// (right edge repeats the loop, left edge trims), marquee select, create.

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { canAddMelodic } from "../model/actions";
import { placePattern } from "../model/arrange";
import { clampMove, copyClips, moveClips, resizeClip } from "../model/clips";
import { clipNotes } from "../model/compile";
import { patternNotes } from "../model/chordParts";
import { barTicksFor, gridTicks, snapTick, tickToPosition } from "../model/time";
import { newId, type Clip, type Pattern, type Project } from "../model/types";
import { clipEdits, playheadTick } from "../state/clipEdits";
import { fileCommands } from "../state/document";
import { useProject } from "../state/project";
import { openRoll, useRoll } from "../state/roll";
import { INSTRUMENT_LIMIT_HINT, trackEdits } from "../state/trackEdits";
import { selectClips, selectTrack, toggleClipSelected, useView } from "../state/view";
import { holdTouchScroll } from "../touch";
import { coarsePointer } from "../compact";
import { LinkIcon } from "./Icons";
import { dropTargets } from "../dragOut";
import { InlineEdit } from "./InlineEdit";
import { InstrumentPicker, instrumentName, useInstrumentLists } from "./InstrumentPicker";
import { Menu, Popover, type MenuItem } from "./Popover";
import { TrackHeader } from "./TrackHeader";

const DRAG_THRESHOLD = 4;

type Drag =
  | { kind: "move"; ids: string[]; dTick: number; dTrack: number; copy: boolean }
  | { kind: "resize"; id: string; edge: "start" | "end"; tick: number };

interface DisplayClip extends Clip {
  ghost?: boolean;
  dragging?: boolean;
}

/** Clips as they should be drawn, including the live drag preview. */
function previewClips(p: Project, drag: Drag | null): DisplayClip[] {
  if (!drag) return p.clips;
  if (drag.kind === "resize") {
    return p.clips.map((c) => {
      if (c.id !== drag.id) return c;
      const end = c.startTick + c.lengthTicks;
      if (drag.edge === "end") return { ...c, lengthTicks: Math.max(1, drag.tick - c.startTick), dragging: true };
      const start = Math.min(drag.tick, end - 1);
      return { ...c, startTick: start, lengthTicks: end - start, offsetTicks: c.offsetTicks + (start - c.startTick), dragging: true };
    });
  }
  const d = clampMove(p, drag.ids, drag.dTick, drag.dTrack);
  const shifted = (c: Clip): Clip => {
    const i = p.tracks.findIndex((t) => t.id === c.trackId) + d.deltaTrack;
    return { ...c, startTick: c.startTick + d.deltaTick, trackId: p.tracks[i]?.id ?? c.trackId };
  };
  if (drag.copy) {
    return [...p.clips, ...p.clips.filter((c) => drag.ids.includes(c.id)).map((c) => ({ ...shifted(c), id: `ghost:${c.id}`, ghost: true }))];
  }
  return p.clips.map((c) => (drag.ids.includes(c.id) ? { ...shifted(c), dragging: true } : c));
}

export function TrackLanes({ project, k }: { project: Project; k: number }) {
  const selected = useView((s) => s.selectedClipIds);
  const tool = useView((s) => s.tool);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [menu, setMenu] = useState<{ clipId: string; at: { x: number; y: number } } | null>(null);
  const editingClipId = useRoll((s) => s.clipId);
  const [laneMenu, setLaneMenu] = useState<{ trackId: string; tick: number; at: { x: number; y: number } } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<{ trackId: string; tick: number; length: number } | null>(null);

  const display = useMemo(() => previewClips(project, drag), [project, drag]);
  const linkCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of project.clips) m.set(c.patternId, (m.get(c.patternId) ?? 0) + 1);
    return m;
  }, [project.clips]);

  const updateDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };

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
    // Touch with the Pan tool: a swipe scrolls the view (styles.css lets it),
    // so a clip that wasn't selected is only selected by a tap (the system
    // cancels the touch if it scrolls instead). Selected clips drag.
    if (e.pointerType === "touch" && !wasSelected && useView.getState().tool === "pan") {
      const lane = e.currentTarget as HTMLElement;
      const end = (ev: PointerEvent) => {
        lane.removeEventListener("pointerup", end);
        lane.removeEventListener("pointercancel", end);
        if (ev.type === "pointerup") selectClips([id]);
      };
      lane.addEventListener("pointerup", end);
      lane.addEventListener("pointercancel", end);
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
    const lane = e.currentTarget as HTMLElement;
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
    const up = (ev: PointerEvent) => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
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
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };

  const onEmptyPointerDown = (e: React.PointerEvent, trackId: string) => {
    selectTrack(trackId);
    const pan = useView.getState().tool === "pan";
    // Pan tool, touch: dragging on an empty lane scrolls the view; a tap clears the selection.
    if (pan && e.pointerType === "touch") {
      const lane = e.currentTarget as HTMLElement;
      const end = (ev: PointerEvent) => {
        lane.removeEventListener("pointerup", end);
        lane.removeEventListener("pointercancel", end);
        if (ev.type === "pointerup") selectClips([]);
      };
      lane.addEventListener("pointerup", end);
      lane.addEventListener("pointercancel", end);
      return;
    }
    // Pan tool, mouse: drag the view; a click clears the selection.
    if (pan && !e.shiftKey) {
      const scroller = (e.currentTarget as HTMLElement).closest<HTMLElement>(".timeline");
      const lane = e.currentTarget as HTMLElement;
      lane.setPointerCapture(e.pointerId);
      let last = { x: e.clientX, y: e.clientY };
      let moved = false;
      lane.classList.add("panning");
      const move = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < DRAG_THRESHOLD) return;
        moved = true;
        if (scroller) {
          scroller.scrollLeft -= ev.clientX - last.x;
          scroller.scrollTop -= ev.clientY - last.y;
        }
        last = { x: ev.clientX, y: ev.clientY };
      };
      const up = (ev: PointerEvent) => {
        lane.classList.remove("panning");
        lane.removeEventListener("pointermove", move);
        lane.removeEventListener("pointerup", up);
        lane.removeEventListener("pointercancel", up);
        if (!moved && ev.type === "pointerup") selectClips([]);
      };
      lane.addEventListener("pointermove", move);
      lane.addEventListener("pointerup", up);
      lane.addEventListener("pointercancel", up);
      return;
    }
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
      const rect = { left: Math.min(startX, ev.clientX), right: Math.max(startX, ev.clientX), top: Math.min(startY, ev.clientY), bottom: Math.max(startY, ev.clientY) };
      setMarquee({ x: rect.left, y: rect.top, w: rect.right - rect.left, h: rect.bottom - rect.top });
      const hits: string[] = [];
      containerRef.current?.querySelectorAll<HTMLElement>(".clip[data-clip-id]").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.right > rect.left && r.left < rect.right && r.bottom > rect.top && r.top < rect.bottom) hits.push(el.dataset.clipId!);
      });
      selectClips([...new Set([...initial, ...hits])]);
    };
    const up = () => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
      setMarquee(null);
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };

  const onLanePointerDown = (e: React.PointerEvent, trackId: string) => {
    if (e.button !== 0 || renaming) return;
    const clipEl = (e.target as HTMLElement).closest<HTMLElement>(".clip[data-clip-id]");
    if (clipEl) onClipPointerDown(e, clipEl);
    else onEmptyPointerDown(e, trackId);
  };

  /** Grid position at or before the pointer. */
  const gridFloor = (e: React.MouseEvent) => {
    const p = useProject.getState().project;
    const raw = (e.clientX - e.currentTarget.getBoundingClientRect().left) / k;
    const mode = useView.getState().snap;
    if (mode === "off") return Math.round(raw);
    return snapTick(p.ppq, p.meterMap, raw - gridTicks(p.ppq, p.meterMap, raw, mode) / 2, mode);
  };

  const newLoop = (trackId: string, start: number) => {
    const p = useProject.getState().project;
    clipEdits.create(trackId, start, barTicksFor(p.ppq, tickToPosition(p.ppq, p.meterMap, start).meter));
  };

  const onLaneDoubleClick = (e: React.MouseEvent, trackId: string) => {
    // Pointer capture from the first click retargets the dblclick to the lane, so look under the pointer.
    const clipEl = document
      .elementsFromPoint(e.clientX, e.clientY)
      .map((el) => el.closest<HTMLElement>(".clip[data-clip-id]"))
      .find(Boolean);
    if (clipEl) {
      openRoll(clipEl.dataset.clipId!);
      return;
    }
    if ((e.target as HTMLElement).closest(".clip")) return;
    newLoop(trackId, gridFloor(e));
  };

  const onLaneContextMenu = (e: React.MouseEvent, trackId: string) => {
    const clipEl = (e.target as HTMLElement).closest<HTMLElement>(".clip[data-clip-id]");
    if (!clipEl) {
      e.preventDefault();
      selectTrack(trackId);
      setLaneMenu({ trackId, tick: gridFloor(e), at: { x: e.clientX, y: e.clientY } });
      return;
    }
    e.preventDefault();
    const id = clipEl.dataset.clipId!;
    if (!useView.getState().selectedClipIds.includes(id)) selectClips([id]);
    setMenu({ clipId: id, at: { x: e.clientX, y: e.clientY } });
  };

  // Loops dragged from the Loops panel (dragOut.ts): show where they'll land, then place a linked copy.
  const laneAt = (x: number, y: number) => {
    const lane = document.elementFromPoint(x, y)?.closest<HTMLElement>(".clip-lane[data-track-id]");
    if (!lane || !containerRef.current?.contains(lane)) return null;
    const p = useProject.getState().project;
    const raw = (x - lane.getBoundingClientRect().left) / k;
    const mode = useView.getState().snap;
    const tick = mode === "off" ? Math.round(raw) : snapTick(p.ppq, p.meterMap, raw - gridTicks(p.ppq, p.meterMap, raw, mode) / 2, mode);
    return { trackId: lane.dataset.trackId!, tick: Math.max(0, tick) };
  };
  const dropRef = useRef(drop);
  dropRef.current = drop;
  useEffect(() => {
    dropTargets.loop = {
      hover(x, y, patternId) {
        const pattern = patternId ? useProject.getState().project.patterns[patternId] : null;
        const at = pattern ? laneAt(x, y) : null;
        const d = dropRef.current;
        if (!at || !pattern) {
          if (d) setDrop(null);
          return false;
        }
        if (!d || d.trackId !== at.trackId || d.tick !== at.tick) setDrop({ ...at, length: pattern.lengthTicks });
        return true;
      },
      drop(x, y, patternId) {
        const at = laneAt(x, y);
        if (!at) return false;
        const id = newId("clip");
        useProject.getState().edit("Place loop", (d) => void placePattern(d, patternId, at.trackId, at.tick, id));
        if (useProject.getState().project.clips.some((c) => c.id === id)) {
          selectClips([id]);
          selectTrack(at.trackId);
        }
        return true;
      },
    };
    return () => {
      dropTargets.loop = null;
    };
  });

  return (
    <div ref={containerRef} className={`tool-${tool}`}>
      {project.tracks.map((t, i) => (
        <div className="row track-row" key={t.id}>
          <TrackHeader track={t} index={i} count={project.tracks.length} />
          <div
            className="lane clip-lane"
            onPointerDown={(e) => onLanePointerDown(e, t.id)}
            onDoubleClick={(e) => onLaneDoubleClick(e, t.id)}
            onContextMenu={(e) => onLaneContextMenu(e, t.id)}
            data-track-id={t.id}
            title="Double-click to add a loop. Drag to select."
          >
            {drop?.trackId === t.id && <div className="drop-preview" style={{ left: drop.tick * k, width: drop.length * k, borderColor: t.color }} />}
            {i === 0 && project.clips.length === 0 && <span className="empty-hint">{coarsePointer ? "Double-tap to add a loop, or press and hold for more" : "Double-click to add a loop, or right-click for more"}</span>}
            {display
              .filter((c) => c.trackId === t.id)
              .map((c) => {
                const pattern = project.patterns[c.patternId];
                if (!pattern) return null;
                return (
                  <ClipView
                    key={c.id}
                    clip={c}
                    pattern={pattern}
                    k={k}
                    color={t.color}
                    linked={(linkCounts.get(c.patternId) ?? 0) > 1}
                    dim={t.mute}
                    selected={selected.includes(c.id) && !c.ghost}
                    ghost={!!c.ghost}
                    dragging={!!c.dragging}
                    renaming={renaming === c.id}
                    editing={editingClipId === c.id && !c.ghost}
                    onRenameDone={(name) => {
                      setRenaming(null);
                      if (name !== null) clipEdits.rename(c.patternId, name);
                    }}
                  />
                );
              })}
          </div>
        </div>
      ))}
      <AddTrackRow />
      {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
      {laneMenu && (
        <Popover at={laneMenu.at} onClose={() => setLaneMenu(null)}>
          <Menu
            onClose={() => setLaneMenu(null)}
            items={[
              { label: "New loop here", onSelect: () => newLoop(laneMenu.trackId, laneMenu.tick) },
              {
                label: "Paste here",
                shortcut: "⌘V",
                onSelect: () => clipEdits.paste({ trackId: laneMenu.trackId, tick: laneMenu.tick }),
                disabled: !clipEdits.hasClipboard(),
              },
            ]}
          />
        </Popover>
      )}
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <ClipMenu project={project} clipId={menu.clipId} onClose={() => setMenu(null)} onRename={() => setRenaming(menu.clipId)} />
        </Popover>
      )}
    </div>
  );
}

function ClipMenu({ project, clipId, onClose, onRename }: { project: Project; clipId: string; onClose: () => void; onRename: () => void }) {
  const ids = useView((s) => s.selectedClipIds);
  const tick = playheadTick();
  const sel = project.clips.filter((c) => ids.includes(c.id));
  const canSplit = sel.some((c) => tick > c.startTick && tick < c.startTick + c.lengthTicks);
  const anyLinked = sel.some((c) => project.clips.filter((o) => o.patternId === c.patternId).length > 1);
  const clip = project.clips.find((c) => c.id === clipId);
  const lr = project.loopRegion;
  const canExtract = !!lr && lr.endTick > lr.startTick && sel.some((c) => c.startTick < lr.endTick && c.startTick + c.lengthTicks > lr.startTick);
  const items: (MenuItem | "separator")[] = [
    { label: "Edit notes", shortcut: "E", onSelect: () => openRoll(clipId), disabled: !clip },
    { label: "Rename loop", onSelect: onRename, disabled: !clip },
    { label: "Duplicate (linked)", shortcut: "⌘D", onSelect: clipEdits.duplicateSelected },
    { label: "Split at playhead", shortcut: "⌘T", onSelect: clipEdits.splitSelected, disabled: !canSplit, title: canSplit ? undefined : "Move the playhead inside the clip first" },
    { label: "Make unique", shortcut: "⌘U", onSelect: clipEdits.makeUniqueSelected, disabled: !anyLinked, title: anyLinked ? undefined : "Only linked clips can be made unique" },
    {
      label: "Extract loop from loop region",
      shortcut: "⌘E",
      onSelect: fileCommands.extractLoop,
      disabled: !canExtract,
      title: canExtract ? "Make the part inside the loop region a loop of its own" : "Mark the bars first: drag in the loop strip above the bar numbers",
    },
    { label: "Export loop as MIDI…", onSelect: () => fileCommands.exportLoop(clipId), disabled: !clip, title: "One pass of this loop, to drop into another app" },
    "separator",
    { label: "Copy", shortcut: "⌘C", onSelect: clipEdits.copy },
    { label: "Cut", shortcut: "⌘X", onSelect: clipEdits.cut },
    "separator",
    { label: sel.length > 1 ? `Delete ${sel.length} clips` : "Delete clip", shortcut: "⌫", onSelect: clipEdits.deleteSelected, danger: true },
  ];
  return <Menu items={items} onClose={onClose} />;
}

function AddTrackRow() {
  const project = useProject((s) => s.project);
  const canInstrument = canAddMelodic(project);
  const lists = useInstrumentLists();
  // Adding a track starts by choosing what it plays; the track is made on the pick.
  const [choosing, setChoosing] = useState<{ isDrum: boolean; at: { x: number; y: number } } | null>(null);
  const open = (isDrum: boolean, e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setChoosing({ isDrum, at: { x: r.left, y: r.bottom + 4 } });
  };
  return (
    <div className="row add-track-row">
      <div className="row-header add-track">
        <button className="ghost" onClick={(e) => open(false, e)} disabled={!canInstrument} title={canInstrument ? "Add an instrument track" : INSTRUMENT_LIMIT_HINT}>
          + Instrument
        </button>
        <button className="ghost" onClick={(e) => open(true, e)} title="Add a drum track">
          + Drums
        </button>
      </div>
      <div className="lane" />
      {choosing && (
        <Popover at={choosing.at} onClose={() => setChoosing(null)}>
          <InstrumentPicker
            track={{ isDrum: choosing.isDrum, program: -1 }}
            title={choosing.isDrum ? "New drum track: choose a kit" : "New track: choose an instrument"}
            onPick={(program) => {
              const isDrum = choosing.isDrum;
              trackEdits.add(isDrum, program, isDrum ? undefined : instrumentName({ isDrum, program }, lists));
            }}
            onClose={() => setChoosing(null)}
          />
        </Popover>
      )}
    </div>
  );
}

interface ClipViewProps {
  clip: Clip;
  pattern: Pattern;
  k: number;
  color: string;
  linked: boolean;
  dim: boolean;
  selected: boolean;
  ghost: boolean;
  dragging: boolean;
  renaming: boolean;
  editing: boolean;
  onRenameDone: (name: string | null) => void;
}

const ClipView = memo(
  function ClipView({ clip, pattern, k, color, linked, dim, selected, ghost, dragging, renaming, editing, onRenameDone }: ClipViewProps) {
    const notes = useMemo(() => clipNotes(clip, pattern), [clip, pattern]);
    const [lo, hi] = useMemo(() => {
      const all = patternNotes(pattern);
      if (!all.length) return [60, 72];
      const ps = all.map((n) => n.pitch);
      return [Math.min(...ps), Math.max(...ps)];
    }, [pattern]);
    const span = Math.max(hi - lo + 1, 12);
    const repeats: number[] = [];
    const L = pattern.lengthTicks;
    for (let t = clip.startTick - (clip.offsetTicks % L) + L; t < clip.startTick + clip.lengthTicks; t += L) repeats.push(t - clip.startTick);
    const cls = ["clip", dim && "dim", selected && "selected", ghost && "ghost", dragging && "dragging", editing && "editing"].filter(Boolean).join(" ");

    return (
      <div
        className={cls}
        data-clip-id={ghost ? undefined : clip.id}
        style={{ left: clip.startTick * k, width: Math.max(2, clip.lengthTicks * k), borderColor: color, background: `${color}26` }}
        title={`${pattern.name}${linked ? " (linked)" : ""}`}
      >
        <div className="clip-label" style={{ background: `${color}55` }}>
          {linked && <LinkIcon size={10} />}
          {renaming ? (
            <InlineEdit value={pattern.name} width={120} style={{ position: "static" }} onCommit={onRenameDone} onCancel={() => onRenameDone(null)} />
          ) : (
            pattern.name
          )}
        </div>
        <svg className="notes" viewBox={`0 0 ${Math.max(1, clip.lengthTicks)} 100`} preserveAspectRatio="none">
          {repeats.map((x) => (
            <line key={x} x1={x} x2={x} y1={0} y2={100} className="repeat-line" vectorEffect="non-scaling-stroke" />
          ))}
          {notes.map((n, i) => (
            <rect
              key={i}
              x={n.tick - clip.startTick}
              width={Math.max(n.duration, 1 / k)}
              y={92 - ((n.pitch - lo) / span) * 88}
              height={Math.max(88 / span, 3)}
              fill={color}
              opacity={0.45 + (n.velocity / 127) * 0.55}
            />
          ))}
        </svg>
        {!ghost && (
          <>
            <div className="edge edge-start" title="Drag to trim the start" />
            <div className="edge edge-end" title="Drag to resize; past the loop's end it repeats" />
          </>
        )}
      </div>
    );
  },
  // The rename callback changes every render; only re-render for real changes.
  (a, b) =>
    a.clip === b.clip &&
    a.pattern === b.pattern &&
    a.k === b.k &&
    a.color === b.color &&
    a.linked === b.linked &&
    a.dim === b.dim &&
    a.selected === b.selected &&
    a.ghost === b.ghost &&
    a.dragging === b.dragging &&
    a.renaming === b.renaming &&
    a.editing === b.editing,
);
