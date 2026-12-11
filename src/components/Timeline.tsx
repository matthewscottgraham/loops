import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  addMeterChange,
  addTempoChange,
  removeMeterChange,
  removeTempoChange,
  setLoopRegion,
  toggleLoop,
} from "../model/actions";
import { songEndTick } from "../model/compile";
import { addSection, deleteSection, duplicateSection, removeSection, renameSection, sectionEnd } from "../model/arrange";
import { barLines, barToTick, beatTicks, bpmAt, meterAtBar, snapToBar, snapToBeat, tickToBar, type SnapMode } from "../model/time";
import type { Project } from "../model/types";
import { keyAt, setKeyAt } from "../model/keys";
import { NOTE_NAMES, SCALES, keyName, type Key } from "../model/scales";
import { useProject } from "../state/project";
import { seek, useTransport } from "../state/transport";
import { selectClips, setSnap, setTool, setZoom, toggleLoopsPanel, useView, zoomBy, setFocus } from "../state/view";
import { HandIcon, ListIcon, PointerIcon } from "./Icons";
import { ShelfButton } from "./ToolShelf";
import { registerPinch } from "../touch";
import { headerWidth, isCompact, useCompact } from "../compact";
import { TrackLanes } from "./Clips";
import { LoopsPanel } from "./LoopsPanel";
import { Menu, Popover, type MenuItem } from "./Popover";
import { InlineEdit, parseMeter } from "./InlineEdit";
import { ZoomControls } from "./ZoomControls";

const MIN_BARS = 32;
const EXTRA_BARS = 8;

/** Pixel x within the lane area for a pointer event. */
const laneX = (e: { clientX: number }, el: HTMLElement) => e.clientX - el.getBoundingClientRect().left;

export function Timeline() {
  const project = useProject((s) => s.project);
  const pxPerQuarter = useView((s) => s.pxPerQuarter);
  const snap = useView((s) => s.snap);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerW = headerWidth(useCompact());
  const { ppq, meterMap } = project;
  const k = pxPerQuarter / ppq; // px per tick

  const endTick = useMemo(() => {
    const furthest = Math.max(songEndTick(project), project.loopRegion?.endTick ?? 0, 1);
    const lastBar = Math.max(MIN_BARS, tickToBar(ppq, meterMap, furthest) + EXTRA_BARS);
    return barToTick(ppq, meterMap, lastBar);
  }, [project, ppq, meterMap]);
  const bars = useMemo(() => barLines(ppq, meterMap, endTick), [ppq, meterMap, endTick]);
  const width = endTick * k;

  const pinchScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && pinchScroll.current !== null) el.scrollLeft = pinchScroll.current;
    pinchScroll.current = null;
  }, [pxPerQuarter]);

  // Cmd/Ctrl + wheel zooms.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    // Pinch: zoom about the pinch centre (the same time stays under the fingers).
    // The scroll is applied once the new width has rendered (below); quick
    // pinch steps build on the one still waiting.
    const unpinch = registerPinch(el, (factor, clientX) => {
      const x = clientX - el.getBoundingClientRect().left - headerWidth(isCompact());
      const before = useView.getState().pxPerQuarter;
      const quarter = ((pinchScroll.current ?? el.scrollLeft) + x) / before;
      zoomBy(factor);
      pinchScroll.current = Math.max(0, quarter * useView.getState().pxPerQuarter - x);
    });
    return () => {
      el.removeEventListener("wheel", onWheel);
      unpinch();
    };
  }, []);

  // Fit the song (and loop region), at least four bars, into the visible lanes.
  const fitSong = () => {
    const el = scrollRef.current;
    if (!el) return;
    const end = Math.max(songEndTick(project), project.loopRegion?.endTick ?? 0, barToTick(ppq, meterMap, 4));
    setZoom((el.clientWidth - headerW - 32) / (end / ppq));
    el.scrollLeft = 0;
  };

  const loopsPanel = useView((s) => s.loopsPanel);

  return (
    <div className="timeline-area">
    <ArrangeShelf />
    <div className="timeline-wrap">
    <div className="timeline" ref={scrollRef} onPointerDownCapture={() => setFocus("timeline")}>
      <div className="timeline-content" style={{ width: headerW + width }}>
        <Grid bars={bars} k={k} ppq={ppq} />

        <div className="row ruler-row">
          <div className="row-header zoom">
            <label className="snap" title="Snap clips to the grid">
              Snap
              <select value={snap} onChange={(e) => setSnap(e.target.value as SnapMode)}>
                <option value="bar">Bar</option>
                <option value="beat">Beat</option>
                <option value="16th">1/16</option>
                <option value="off">Off</option>
              </select>
            </label>
          </div>
          <Ruler project={project} bars={bars} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to mark a section (Intro, Verse…). Click a section for options; double-click to rename.">Sections</div>
          <SectionLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a tempo change. Click a value to edit it; clear it to remove.">Tempo</div>
          <TempoLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a time signature change. Click a value to edit it; clear it to remove.">Signature</div>
          <MeterLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="The song's key. Double-click the lane to change key from that bar; click a key to edit or remove it.">Key</div>
          <KeyLane project={project} k={k} />
        </div>

        <TrackLanes project={project} k={k} />

        <Playhead k={k} scrollRef={scrollRef} />
      </div>
    </div>
    <ZoomControls className="floating" fits="the song" onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)} onFit={fitSong} />
    </div>
    {loopsPanel && <LoopsPanel />}
    </div>
  );
}

// ── Tool shelf ──

/** The arrangement's tools, down its left edge like the piano roll's. */
function ArrangeShelf() {
  const tool = useView((s) => s.tool);
  const loopsPanel = useView((s) => s.loopsPanel);
  return (
    <div className="tool-shelf arrange-shelf" role="toolbar" aria-label="Arrangement tools" aria-orientation="vertical">
      <ShelfButton label="Pan" hint="Drag to scroll the song; tap a clip to select it, then drag it" active={tool === "pan"} onClick={() => setTool("pan")}>
        <HandIcon size={15} />
      </ShelfButton>
      <ShelfButton label="Select" hint="Drag across clips to select them" active={tool === "select"} onClick={() => setTool("select")}>
        <PointerIcon size={15} />
      </ShelfButton>
      <span className="shelf-sep" />
      <ShelfButton label="Loops" hint="Every loop in the song; drag one onto a track to place it" active={loopsPanel} onClick={toggleLoopsPanel}>
        <ListIcon size={15} />
      </ShelfButton>
    </div>
  );
}

// ── Grid ────────────────────────────────────────────────────────────────

const Grid = memo(function Grid({ bars, k, ppq }: { bars: ReturnType<typeof barLines>; k: number; ppq: number }) {
  return (
    <div className="grid" style={{ left: "var(--header-w)" }}>
      {bars.map((b, i) => {
        const next = bars[i + 1];
        const bt = beatTicks(ppq, b.meter.den);
        const showBeats = bt * k >= 10 && next;
        return (
          <div key={b.bar}>
            <div className="bar-line" style={{ left: b.tick * k }} />
            {showBeats &&
              [...Array(b.meter.num - 1).keys()].map((j) => (
                <div key={j} className="beat-line" style={{ left: (b.tick + (j + 1) * bt) * k }} />
              ))}
          </div>
        );
      })}
    </div>
  );
});

// ── Ruler: bar numbers (click to move cursor) + loop strip (drag to set loop) ──

function Ruler({ project, bars, k }: { project: Project; bars: ReturnType<typeof barLines>; k: number }) {
  const edit = useProject((s) => s.edit);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const { ppq, meterMap } = project;
  const lr = project.loopRegion;
  const minLabelGap = 28;
  let lastLabelX = -Infinity;

  const onLoopPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = laneX(e, el);
    const a = snapToBar(ppq, meterMap, startX / k);
    setDrag({ a, b: a });
    const move = (ev: PointerEvent) => setDrag({ a, b: snapToBar(ppq, meterMap, laneX(ev, el) / k) });
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setDrag(null);
      const x = laneX(ev, el);
      const b = snapToBar(ppq, meterMap, x / k);
      if (Math.abs(x - startX) < 4 || a === b) {
        const t = x / k;
        if (lr && t >= lr.startTick && t <= lr.endTick) edit("Toggle loop", toggleLoop);
      } else {
        edit("Set loop region", (d) => setLoopRegion(d, a, b));
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  // Click or drag in the bar numbers to place the playhead; it follows the pointer, snapped to beats.
  const onScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last = -1;
    const place = (ev: { clientX: number; metaKey: boolean }) => {
      const raw = Math.max(0, laneX(ev, el) / k);
      const tick = ev.metaKey ? Math.round(raw) : snapToBeat(ppq, meterMap, raw);
      if (tick !== last) seek((last = tick));
    };
    place(e);
    el.classList.add("scrubbing");
    const move = (ev: PointerEvent) => place(ev);
    const up = () => {
      el.classList.remove("scrubbing");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const shown = drag ? { startTick: Math.min(drag.a, drag.b), endTick: Math.max(drag.a, drag.b), enabled: true } : lr;

  return (
    <div className="lane ruler">
      <div className="loop-strip" onPointerDown={onLoopPointerDown} title="Drag to set the loop region; click it to toggle looping">
        {shown && shown.endTick > shown.startTick && (
          <div
            className={`loop-region ${shown.enabled ? "on" : ""}`}
            style={{ left: shown.startTick * k, width: (shown.endTick - shown.startTick) * k }}
          />
        )}
      </div>
      <div className="bar-numbers" onPointerDown={onScrubPointerDown} title="Click or drag to move the playhead (⌘ ignores the beat grid)">
        <PlayheadHandle k={k} />
        {bars.map((b) => {
          const x = b.tick * k;
          if (x - lastLabelX < minLabelGap) return null;
          lastLabelX = x;
          return (
            <span key={b.bar} style={{ left: x }}>
              {b.bar + 1}
            </span>
          );
        })}
      </div>
    </div>
  );
}

// ── Sections ─────────────────────────────────────────────────────────────

const SECTION_NAMES = ["Intro", "Verse", "Chorus", "Bridge", "Outro"];

/** A name for a new section: the next common one not used yet. */
function suggestSectionName(p: Project): string {
  const used = new Set(p.sections.map((s) => s.name));
  return SECTION_NAMES.find((n) => !used.has(n)) ?? `Section ${p.sections.length + 1}`;
}

function SectionLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [draft, setDraft] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; at: { x: number; y: number } } | null>(null);
  const { ppq, meterMap, sections } = project;

  const menuItems = (id: string): (MenuItem | "separator")[] => {
    const i = sections.findIndex((s) => s.id === id);
    if (i < 0) return [];
    const start = sections[i].tick;
    const end = sectionEnd(project, i);
    const name = sections[i].name;
    return [
      { label: "Loop this section", onSelect: () => edit("Loop section", (d) => setLoopRegion(d, start, end)) },
      {
        label: "Select its clips",
        onSelect: () => selectClips(project.clips.filter((c) => c.startTick >= start && c.startTick < end).map((c) => c.id)),
      },
      { label: "Rename", onSelect: () => setRenaming(id) },
      "separator",
      { label: "Duplicate section", title: "Insert a linked copy of these bars after it, moving the rest of the song later", onSelect: () => edit(`Duplicate “${name}”`, (d) => void duplicateSection(d, id)) },
      { label: "Remove marker", title: "Keep the music, drop the name", onSelect: () => edit("Remove section marker", (d) => removeSection(d, id)) },
      { label: "Delete section and its bars", danger: true, title: "Remove these bars and move the rest of the song up", onSelect: () => edit(`Delete “${name}”`, (d) => deleteSection(d, id)) },
    ];
  };

  return (
    <div
      className="lane marker-lane section-lane"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest(".section")) return;
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        const existing = sections.find((s) => s.tick === tick);
        if (existing) setRenaming(existing.id);
        else setDraft(tick);
      }}
    >
      {sections.map((s, i) => {
        const left = s.tick * k;
        const width = Math.max(24, (sectionEnd(project, i) - s.tick) * k);
        return renaming === s.id ? (
          <InlineEdit
            key={s.id}
            value={s.name}
            width={Math.min(width, 180)}
            style={{ left }}
            onCancel={() => setRenaming(null)}
            onCommit={(name) => {
              setRenaming(null);
              if (name.trim()) edit("Rename section", (d) => renameSection(d, s.id, name));
            }}
          />
        ) : (
          <div key={s.id} className="section-span" style={{ left, width }}>
          <button
            className="section"
            title={`${s.name}: click for options, double-click to rename`}
            onClick={(e) => setMenu({ id: s.id, at: { x: e.clientX, y: e.clientY + 8 } })}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setMenu(null);
              setRenaming(s.id);
            }}
          >
            {s.name}
          </button>
          </div>
        );
      })}
      {draft !== null && (
        <InlineEdit
          value={suggestSectionName(project)}
          style={{ left: draft * k }}
          onCancel={() => setDraft(null)}
          onCommit={(name) => {
            const tick = draft;
            setDraft(null);
            if (name.trim()) edit("Add section", (d) => addSection(d, tick, name));
          }}
        />
      )}
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <Menu items={menuItems(menu.id)} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

// ── Tempo & meter lanes ──────────────────────────────────────────────────

function TempoLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const { ppq, meterMap, tempoMap } = project;

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        if (tempoMap.some((t) => t.tick === tick)) setEditing(tick);
        else setDraft(tick);
      }}
    >
      {draft !== null && (
        <InlineEdit
          value={String(bpmAt(tempoMap, draft))}
          style={{ left: draft * k }}
          onCancel={() => setDraft(null)}
          onCommit={(s) => {
            const tick = draft;
            setDraft(null);
            const v = Number(s);
            if (s.trim() !== "" && Number.isFinite(v) && v > 0) edit("Add tempo change", (d) => addTempoChange(d, tick, v));
          }}
        />
      )}
      {tempoMap.map((t) =>
        editing === t.tick ? (
          <InlineEdit
            key={t.tick}
            value={String(t.bpm)}
            style={{ left: t.tick * k }}
            onCancel={() => setEditing(null)}
            onCommit={(s) => {
              setEditing(null);
              if (s.trim() === "") {
                edit("Remove tempo change", (d) => removeTempoChange(d, t.tick));
                return;
              }
              const v = Number(s);
              if (Number.isFinite(v) && v > 0) edit("Change tempo", (d) => addTempoChange(d, t.tick, v));
            }}
          />
        ) : (
          <button
            key={t.tick}
            className="marker"
            style={{ left: t.tick * k }}
            onClick={() => setEditing(t.tick)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {Math.round(t.bpm * 100) / 100}
            <span className="unit">bpm</span>
          </button>
        ),
      )}
    </div>
  );
}

function MeterLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const { ppq, meterMap } = project;

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        const bar = tickToBar(ppq, meterMap, snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k));
        if (meterMap.some((m) => m.bar === bar)) setEditing(bar);
        else setDraft(bar);
      }}
    >
      {draft !== null && (
        <InlineEdit
          value={(({ num, den }) => `${num}/${den}`)(meterAtBar(meterMap, draft))}
          style={{ left: barToTick(ppq, meterMap, draft) * k }}
          onCancel={() => setDraft(null)}
          onCommit={(s) => {
            const bar = draft;
            setDraft(null);
            const v = parseMeter(s);
            if (v) edit("Add time signature", (d) => addMeterChange(d, bar, v.num, v.den));
          }}
        />
      )}
      {meterMap.map((m) => {
        const left = barToTick(ppq, meterMap, m.bar) * k;
        return editing === m.bar ? (
          <InlineEdit
            key={m.bar}
            value={`${m.num}/${m.den}`}
            style={{ left }}
            onCancel={() => setEditing(null)}
            onCommit={(s) => {
              setEditing(null);
              if (s.trim() === "") {
                edit("Remove time signature", (d) => removeMeterChange(d, m.bar));
                return;
              }
              const v = parseMeter(s);
              if (v) edit("Change time signature", (d) => addMeterChange(d, m.bar, v.num, v.den));
            }}
          />
        ) : (
          <button key={m.bar} className="marker" style={{ left }} onClick={() => setEditing(m.bar)} onDoubleClick={(e) => e.stopPropagation()}>
            {m.num}/{m.den}
          </button>
        );
      })}
    </div>
  );
}

function KeyLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [open, setOpen] = useState<{ tick: number; at: { x: number; y: number } } | null>(null);
  const { ppq, meterMap } = project;
  const changes = project.keyChanges ?? [];
  const openAt = (tick: number, el: HTMLElement | null, x: number, y: number) => {
    const r = el?.getBoundingClientRect();
    setOpen({ tick, at: r ? { x: r.left, y: r.bottom + 4 } : { x, y: y + 8 } });
  };
  const markers = [{ tick: 0, key: project.key }, ...changes.map((c) => ({ tick: c.tick, key: { root: c.root, scale: c.scale } }))];

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest(".marker")) return;
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        openAt(tick, null, e.clientX, e.clientY);
      }}
    >
      {markers.map((m) => (
        <button
          key={m.tick}
          className={`marker key-marker ${m.key ? "" : "unset"} ${open?.tick === m.tick ? "on" : ""}`}
          style={{ left: m.tick * k }}
          onClick={(e) => openAt(m.tick, e.currentTarget, e.clientX, e.clientY)}
          onDoubleClick={(e) => e.stopPropagation()}
          title={m.tick === 0 ? "The song's key: click to change it" : "Key change: click to edit or remove it"}
        >
          {m.key ? keyName(m.key) : "No key"}
        </button>
      ))}
      {open && (
        <Popover at={open.at} onClose={() => setOpen(null)}>
          <KeyEditor
            tick={open.tick}
            project={project}
            onChange={(key) => edit(open.tick === 0 ? "Change key" : "Key change", (d) => setKeyAt(d, open.tick, key))}
            onRemove={() => {
              edit("Remove key change", (d) => setKeyAt(d, open.tick, null));
              setOpen(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function KeyEditor({ tick, project, onChange, onRemove }: { tick: number; project: Project; onChange: (key: Key | null) => void; onRemove: () => void }) {
  const isStart = tick === 0;
  const exists = isStart || (project.keyChanges ?? []).some((c) => c.tick === tick);
  // A new change starts from the key already playing there.
  const key = keyAt(project, tick);
  const bar = tickToBar(project.ppq, project.meterMap, tick) + 1;
  return (
    <div className="key-editor">
      <div className="key-editor-title">{isStart ? "Song key" : exists ? `Key from bar ${bar}` : `New key from bar ${bar}`}</div>
      <div className="key-editor-row">
        <select
          value={key ? String(key.root) : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : { root: Number(e.target.value), scale: key?.scale ?? "major" })}
          aria-label="Key"
        >
          {isStart && <option value="">None</option>}
          {NOTE_NAMES.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </select>
        <select value={key?.scale ?? "major"} disabled={!key} onChange={(e) => key && onChange({ root: key.root, scale: e.target.value })} aria-label="Scale">
          {Object.entries(SCALES).map(([id, sc]) => (
            <option key={id} value={id}>
              {sc.name}
            </option>
          ))}
        </select>
      </div>
      {!isStart && exists && (
        <button className="danger-text" onClick={onRemove}>
          Remove key change
        </button>
      )}
      {!exists && <p className="key-editor-note">Pick a different key to add the change.</p>}
    </div>
  );
}

// ── Playhead ─────────────────────────────────────────────────────────────

/** The playhead's grab handle in the ruler; dragging it is handled by the bar-number strip it sits in. */
function PlayheadHandle({ k }: { k: number }) {
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  return <div className="playhead-handle" style={{ left: tick * k }} />;
}

function Playhead({ k, scrollRef }: { k: number; scrollRef: RefObject<HTMLDivElement | null> }) {
  const playing = useTransport((s) => s.playing);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const headerW = headerWidth(useCompact());
  const x = headerW + tick * k;

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!playing || !el) return;
    const left = el.scrollLeft + headerW;
    const right = el.scrollLeft + el.clientWidth - 40;
    if (x > right || x < left) el.scrollLeft = x - headerW - 40;
  }, [x, headerW, playing, scrollRef]);

  return <div className={`playhead ${playing ? "playing" : ""}`} style={{ left: x }} />;
}
