import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  addMeterChange,
  addTempoChange,
  removeMeterChange,
  removeTempoChange,
  setLoopRegion,
  toggleLoop,
  updateTrack,
} from "../model/actions";
import { clipNotes, songEndTick } from "../model/compile";
import { barLines, barToTick, beatTicks, bpmAt, meterAtBar, snapToBar, snapToBeat, tickToBar } from "../model/time";
import type { Clip, Pattern, Project, Track } from "../model/types";
import { useProject } from "../state/project";
import { seek, useTransport } from "../state/transport";
import { useView, zoomBy } from "../state/view";
import { InlineEdit, parseMeter } from "./InlineEdit";

export const HEADER_W = 240;
const MIN_BARS = 32;
const EXTRA_BARS = 8;

/** Pixel x within the lane area for a pointer event. */
const laneX = (e: { clientX: number }, el: HTMLElement) => e.clientX - el.getBoundingClientRect().left;

export function Timeline() {
  const project = useProject((s) => s.project);
  const pxPerQuarter = useView((s) => s.pxPerQuarter);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { ppq, meterMap } = project;
  const k = pxPerQuarter / ppq; // px per tick

  const endTick = useMemo(() => {
    const furthest = Math.max(songEndTick(project), project.loopRegion?.endTick ?? 0, 1);
    const lastBar = Math.max(MIN_BARS, tickToBar(ppq, meterMap, furthest) + EXTRA_BARS);
    return barToTick(ppq, meterMap, lastBar);
  }, [project, ppq, meterMap]);
  const bars = useMemo(() => barLines(ppq, meterMap, endTick), [ppq, meterMap, endTick]);
  const width = endTick * k;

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
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div className="timeline" ref={scrollRef}>
      <div className="timeline-content" style={{ width: HEADER_W + width }}>
        <Grid bars={bars} k={k} ppq={ppq} />

        <div className="row ruler-row">
          <div className="row-header zoom">
            <button onClick={() => zoomBy(1 / 1.25)} title="Zoom out (⌘ scroll)">−</button>
            <button onClick={() => zoomBy(1.25)} title="Zoom in (⌘ scroll)">+</button>
          </div>
          <Ruler project={project} bars={bars} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a tempo change. Click a value to edit it; clear it to remove.">Tempo</div>
          <TempoLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a time signature change. Click a value to edit it; clear it to remove.">Signature</div>
          <MeterLane project={project} k={k} />
        </div>

        {project.tracks.map((t) => (
          <TrackRow key={t.id} track={t} project={project} k={k} />
        ))}

        <Playhead k={k} scrollRef={scrollRef} />
      </div>
    </div>
  );
}

// ── Grid ────────────────────────────────────────────────────────────────

const Grid = memo(function Grid({ bars, k, ppq }: { bars: ReturnType<typeof barLines>; k: number; ppq: number }) {
  return (
    <div className="grid" style={{ left: HEADER_W }}>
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
      <div
        className="bar-numbers"
        onPointerDown={(e) => seek(snapToBeat(ppq, meterMap, laneX(e, e.currentTarget) / k))}
        title="Click to move the playhead"
      >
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
            ♩ {Math.round(t.bpm * 100) / 100}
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

// ── Tracks & clips ───────────────────────────────────────────────────────

function TrackRow({ track, project, k }: { track: Track; project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const clips = project.clips.filter((c) => c.trackId === track.id);
  const mix = (label: string, patch: Parameters<typeof updateTrack>[2], key?: string) =>
    edit(label, (d) => updateTrack(d, track.id, patch), key ? { coalesceKey: `${key}:${track.id}` } : undefined);

  return (
    <div className="row track-row">
      <div className="row-header track-header" style={{ borderLeftColor: track.color }}>
        <div className="name">{track.name}</div>
        <div className="instrument">{track.isDrum ? "Drum kit" : `GM program ${track.program + 1}`}</div>
        <div className="controls">
          <button className={`ms mute ${track.mute ? "on" : ""}`} onClick={() => mix(track.mute ? "Unmute" : "Mute", { mute: !track.mute })}>
            M
          </button>
          <button className={`ms solo ${track.solo ? "on" : ""}`} onClick={() => mix(track.solo ? "Unsolo" : "Solo", { solo: !track.solo })}>
            S
          </button>
          <input
            type="range" min={0} max={1} step={0.01} value={track.volume} title="Volume"
            onChange={(e) => mix("Track volume", { volume: Number(e.target.value) }, "vol")}
          />
          <input
            type="range" min={-1} max={1} step={0.01} value={track.pan} title="Pan" className="pan"
            onChange={(e) => mix("Track pan", { pan: Number(e.target.value) }, "pan")}
            onDoubleClick={() => mix("Track pan", { pan: 0 })}
          />
        </div>
      </div>
      <div className="lane clip-lane">
        {clips.map((c) => {
          const pattern = project.patterns[c.patternId];
          if (!pattern) return null;
          const linked = project.clips.filter((o) => o.patternId === c.patternId).length > 1;
          return <ClipView key={c.id} clip={c} pattern={pattern} k={k} color={track.color} linked={linked} dim={track.mute} />;
        })}
      </div>
    </div>
  );
}

const ClipView = memo(function ClipView({
  clip, pattern, k, color, linked, dim,
}: { clip: Clip; pattern: Pattern; k: number; color: string; linked: boolean; dim: boolean }) {
  const notes = useMemo(() => clipNotes(clip, pattern), [clip, pattern]);
  const [lo, hi] = useMemo(() => {
    if (!pattern.notes.length) return [60, 72];
    const ps = pattern.notes.map((n) => n.pitch);
    return [Math.min(...ps), Math.max(...ps)];
  }, [pattern.notes]);
  const span = Math.max(hi - lo + 1, 12);
  const repeats: number[] = [];
  const L = pattern.lengthTicks;
  for (let t = clip.startTick - (clip.offsetTicks % L) + L; t < clip.startTick + clip.lengthTicks; t += L) repeats.push(t - clip.startTick);

  return (
    <div
      className={`clip ${dim ? "dim" : ""}`}
      style={{ left: clip.startTick * k, width: clip.lengthTicks * k, borderColor: color, background: `${color}26` }}
      title={`${pattern.name}${linked ? " (linked)" : ""}`}
    >
      <div className="clip-label" style={{ background: `${color}55` }}>
        {linked && <span className="link">⛓</span>}
        {pattern.name}
      </div>
      <svg viewBox={`0 0 ${clip.lengthTicks} 100`} preserveAspectRatio="none">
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
    </div>
  );
});

// ── Playhead ─────────────────────────────────────────────────────────────

function Playhead({ k, scrollRef }: { k: number; scrollRef: RefObject<HTMLDivElement | null> }) {
  const playing = useTransport((s) => s.playing);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const x = HEADER_W + tick * k;

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!playing || !el) return;
    const left = el.scrollLeft + HEADER_W;
    const right = el.scrollLeft + el.clientWidth - 40;
    if (x > right || x < left) el.scrollLeft = x - HEADER_W - 40;
  }, [x, playing, scrollRef]);

  return <div className={`playhead ${playing ? "playing" : ""}`} style={{ left: x }} />;
}
