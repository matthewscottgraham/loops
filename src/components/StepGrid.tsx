// Drum step grid: one row per drum sound, one column per grid step. Click
// (or drag across) steps to turn them on and off; ⇧-click a lit step to
// change how hard it's hit. It edits the same notes as the piano roll.

import { coarsePointer } from "../compact";
import { useEffect, useMemo, useRef, useState } from "react";
import { engine } from "../engine/api";
import { assignChannels } from "../model/compile";
import { GM_DRUM_NAMES } from "../model/gm";
import { addNote, deleteNotes, rollGridTicks, setVelocities } from "../model/notes";
import { barTicksFor, beatTicks, tickToPosition } from "../model/time";
import { newId, type Note } from "../model/types";
import { useProject } from "../state/project";
import { addDrumRow, playheadInPattern, useRoll, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";

/** The usual kit, top to bottom. */
const DEFAULT_ROWS = [36, 38, 39, 42, 46, 44, 41, 45, 48, 49, 51, 54, 56];

/** Velocities a ⇧-click steps through: normal → accent → soft → normal. */
function nextVelocity(v: number): number {
  if (v >= 115) return 70;
  if (v <= 80) return 100;
  return 127;
}

let dragSeq = 0;

export function StepGrid({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const grid = useRoll((s) => s.grid);
  const extraRows = useRoll((s) => s.extraDrumRows);
  const defaultVelocity = useRoll((s) => s.velocity);
  const ppq = project.ppq;
  const step = rollGridTicks(ppq, grid === "off" ? "1/16" : grid);
  const steps = Math.max(1, Math.ceil(pattern.lengthTicks / step));
  const meter = tickToPosition(ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(ppq, meter);
  const beatT = beatTicks(ppq, meter.den);
  const channel = useMemo(() => assignChannels(project.tracks).get(track.id) ?? 9, [project.tracks, track.id]);

  // Rows: the usual kit, any added by hand, and anything else the loop uses.
  const rows = useMemo(() => {
    const used = [...new Set(pattern.notes.map((n) => n.pitch))].sort((a, b) => a - b);
    return [...new Set([...DEFAULT_ROWS, ...extraRows, ...used])];
  }, [pattern.notes, extraRows]);

  // Notes by row and step.
  const cells = useMemo(() => {
    const m = new Map<string, Note[]>();
    for (const n of pattern.notes) {
      if (n.startTick >= pattern.lengthTicks) continue;
      const k = `${n.pitch}:${Math.floor(n.startTick / step)}`;
      m.set(k, [...(m.get(k) ?? []), n]);
    }
    return m;
  }, [pattern.notes, pattern.lengthTicks, step]);

  const playStep = usePlayheadStep(target, step);
  const tool = useRoll((s) => s.tool);

  const hit = (pitch: number, velocity: number) => {
    if (useTransport.getState().playing || useTransport.getState().auditionClipId) return;
    engine.previewNote(channel, pitch, velocity, true);
    setTimeout(() => engine.previewNote(channel, pitch, 0, false), 180);
  };

  // A drag paints (or erases) every step it passes over, as one undo step.
  const paint = useRef<{ mode: "on" | "off"; key: string; done: Set<string>; last: { pitch: number; i: number } } | null>(null);
  useEffect(() => {
    const end = () => (paint.current = null);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, []);

  const apply = (pitch: number, i: number) => {
    const p = paint.current;
    const cellKey = `${pitch}:${i}`;
    if (!p || p.done.has(cellKey)) return;
    p.done.add(cellKey);
    const existing = cells.get(cellKey) ?? [];
    const edit = useProject.getState().edit;
    if (p.mode === "off" && existing.length) {
      edit("Clear steps", (d) => deleteNotes(d, pattern.id, existing.map((n) => n.id)), { coalesceKey: p.key });
    } else if (p.mode === "on" && !existing.length) {
      const velocity = defaultVelocity;
      edit("Set steps", (d) => void addNote(d, pattern.id, { pitch, startTick: i * step, durationTicks: Math.min(step, ppq / 4), velocity }, newId("note")), {
        coalesceKey: p.key,
      });
      hit(pitch, velocity);
    }
  };

  const onCellDown = (e: React.PointerEvent, pitch: number, i: number) => {
    if (e.button !== 0) return;
    if (e.pointerType !== "touch") e.preventDefault();
    const existing = cells.get(`${pitch}:${i}`) ?? [];
    if (e.shiftKey && existing.length) {
      const v = nextVelocity(existing[0].velocity);
      useProject.getState().edit("Change velocity", (d) => setVelocities(d, pattern.id, Object.fromEntries(existing.map((n) => [n.id, v]))));
      hit(pitch, v);
      return;
    }
    const start = () => {
      paint.current = { mode: existing.length ? "off" : "on", key: `steps:${++dragSeq}`, done: new Set(), last: { pitch, i } };
      apply(pitch, i);
    };
    // Pan tool, touch: one finger scrolls the grid (styles.css lets it), so a
    // step only flips on a tap; the system cancels the touch if it scrolls.
    if (e.pointerType === "touch" && useRoll.getState().tool === "pan") {
      const el = e.currentTarget as HTMLElement;
      const end = (ev: PointerEvent) => {
        el.removeEventListener("pointerup", end);
        el.removeEventListener("pointercancel", end);
        if (ev.type !== "pointerup") return;
        start();
        paint.current = null;
      };
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
      return;
    }
    start();
  };

  // Follow the pointer, filling in any steps a quick drag skipped along a row.
  const onGridMove = (e: React.PointerEvent) => {
    const p = paint.current;
    if (!p) return;
    const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-step]");
    if (!el) return;
    const pitch = Number(el.dataset.pitch);
    const i = Number(el.dataset.step);
    if (pitch === p.last.pitch) {
      const [a, b] = p.last.i <= i ? [p.last.i, i] : [i, p.last.i];
      for (let j = a; j <= b; j++) apply(pitch, j);
    } else {
      apply(pitch, i);
    }
    p.last = { pitch, i };
  };

  const unused = Object.entries(GM_DRUM_NAMES).filter(([p]) => !rows.includes(Number(p)));

  return (
    <div className="step-grid-wrap">
      <div className={`step-grid tool-${tool}`} onPointerMove={onGridMove} style={{ gridTemplateColumns: `124px repeat(${steps}, minmax(20px, 1fr))` }}>
        <div className="step-corner" />
        {Array.from({ length: steps }, (_, i) => {
          const t = i * step;
          const bar = t % barT === 0;
          return (
            <div key={i} className={`step-num ${bar ? "bar" : t % beatT === 0 ? "beat" : ""} ${playStep === i ? "now" : ""}`}>
              {bar ? t / barT + 1 : t % beatT === 0 ? "·" : ""}
            </div>
          );
        })}
        {rows.map((pitch) => (
          <Row key={pitch}>
            <button className="step-label" onClick={() => hit(pitch, 100)} title={`${GM_DRUM_NAMES[pitch] ?? `Note ${pitch}`} (MIDI ${pitch}): click to hear it`}>
              {GM_DRUM_NAMES[pitch] ?? `Note ${pitch}`}
            </button>
            {Array.from({ length: steps }, (_, i) => {
              const notes = cells.get(`${pitch}:${i}`);
              const t = i * step;
              const v = notes ? Math.max(...notes.map((n) => n.velocity)) : 0;
              const cls = ["step", t % barT === 0 ? "bar" : t % beatT === 0 ? "beat" : "", Math.floor(t / beatT) % 2 ? "odd-beat" : "", notes ? "on" : "", playStep === i ? "now" : ""]
                .filter(Boolean)
                .join(" ");
              return (
                <div
                  key={i}
                  className={cls}
                  style={notes ? ({ "--step-color": track.color, "--step-alpha": 0.35 + (0.65 * v) / 127 } as React.CSSProperties) : undefined}
                  data-pitch={pitch}
                  data-step={i}
                  onPointerDown={(e) => onCellDown(e, pitch, i)}
                  title={notes ? `Velocity ${v} (⇧-click to change)` : undefined}
                />
              );
            })}
          </Row>
        ))}
      </div>
      <div className="step-footer">
        <select
          value=""
          onChange={(e) => {
            if (e.target.value) addDrumRow(Number(e.target.value));
          }}
          aria-label="Add a drum sound"
        >
          <option value="">+ Add a sound…</option>
          {unused.map(([p, name]) => (
            <option key={p} value={p}>
              {name}
            </option>
          ))}
        </select>
        <span className="step-hint">{coarsePointer ? tool === "pan" ? "Tap steps to set them, drag to scroll (Draw paints with a drag) · steps follow the Grid setting" : "Tap or drag to set steps · steps follow the Grid setting" : "Click or drag to set steps · ⇧-click a step for accent / soft · steps follow the Grid setting"}</span>
      </div>
    </div>
  );
}

/** A grid row: its cells sit directly in the parent grid. */
const Row = ({ children }: { children: React.ReactNode }) => <>{children}</>;

/** The step under the playhead (song or audition), updated each frame while playing. */
function usePlayheadStep(target: RollTarget, step: number): number | null {
  const playing = useTransport((s) => s.playing);
  const auditioning = useTransport((s) => s.auditionClipId === target.clip.id);
  const [now, setNow] = useState<number | null>(null);
  const live = useRef(target);
  live.current = target;
  useEffect(() => {
    if (!playing && !auditioning) {
      setNow(null);
      return;
    }
    let id = 0;
    const loop = () => {
      const t = playheadInPattern(live.current);
      setNow(t === null ? null : Math.floor(t / step));
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing, auditioning, step]);
  return now;
}
