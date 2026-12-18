// Drum step grid: one row per drum sound, one column per grid step. Click
// (or drag across) steps to turn them on and off; a long press, right-click
// or ⇧-click on a lit step changes how hard it's hit (as the Chords view's
// rhythm hits do). Zoom works as in the other editors (useTimeZoom.ts). It edits the same notes as the piano roll.

import { coarsePointer } from "../compact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTimeZoom } from "./pianoRoll/useTimeZoom";
import { ZoomControls } from "./ZoomControls";
import { engine } from "../engine/api";
import { assignChannels } from "../model/compile";
import { drumName, drumRows } from "../model/drumKit";
import { DrumSoundsCard } from "./DrumSoundsCard";
import { Popover } from "./Popover";
import { cellsBetween } from "../model/stepLine";
import { addNote, deleteNotes, rollGridTicks, setVelocities } from "../model/notes";
import { barTicksFor, beatTicks, tickToPosition } from "../model/time";
import { newId, type Note } from "../model/types";
import { useProject } from "../state/project";
import { fitRollZoom, playheadInPattern, useRoll, zoomDrumRows, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { t } from "../i18n";

const LABEL_W = 124;
const HEADER_H = 22;
/** Never narrower than a finger, or than a step that can still be seen and hit. */
const MIN_STEP_W = coarsePointer ? 20 : 12;

/** Velocities a long press (or ⇧-click) steps through: normal → accent → soft → normal. */
function nextVelocity(v: number): number {
  if (v >= 115) return 70;
  if (v <= 80) return 100;
  return 127;
}

let dragSeq = 0;

export function StepGrid({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const grid = useRoll((s) => s.grid);
  const [soundsCard, setSoundsCard] = useState<{ at: { x: number; y: number }; anchor: HTMLElement } | null>(null);
  const defaultVelocity = useRoll((s) => s.velocity);
  const pxPerQuarter = useRoll((s) => s.pxPerQuarter);
  const ppq = project.ppq;
  const step = rollGridTicks(ppq, grid);
  const rowH = useRoll((s) => s.drumRowHeight);
  // Steps take the editors' shared zoom.
  const stepW = Math.max(MIN_STEP_W, (step * pxPerQuarter) / ppq);
  const gridRef = useRef<HTMLDivElement>(null);
  const perQuarter = ppq / step;
  const zoom = useTimeZoom(gridRef, { labelW: LABEL_W, px: stepW * perQuarter, minPx: MIN_STEP_W * perQuarter, onZoomRows: zoomDrumRows });
  const fit = () => {
    const el = gridRef.current;
    if (!el) return;
    fitRollZoom(el.clientWidth - LABEL_W, pattern.lengthTicks, ppq);
    el.scrollLeft = 0;
  };
  // Each loop opens fitted to the width, and again when its length changes, as in the other views.
  useLayoutEffect(fit, [clip.id, pattern.lengthTicks]); // eslint-disable-line react-hooks/exhaustive-deps
  const steps = Math.max(1, Math.ceil(pattern.lengthTicks / step));
  const meter = tickToPosition(ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(ppq, meter);
  const beatT = beatTicks(ppq, meter.den);
  const channel = useMemo(() => assignChannels(project.tracks).get(track.id) ?? 9, [project.tracks, track.id]);

  // Rows: the song's drum sounds (Sounds card), plus anything the loop plays.
  const used = useMemo(() => new Set(pattern.notes.map((n) => n.pitch)), [pattern.notes]);
  const rows = useMemo(() => drumRows(project.drumSounds, used), [project.drumSounds, used]);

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
      edit(t("Clear steps"), (d) => deleteNotes(d, pattern.id, existing.map((n) => n.id)), { coalesceKey: p.key });
    } else if (p.mode === "on" && !existing.length) {
      const velocity = defaultVelocity;
      edit(t("Set steps"), (d) => void addNote(d, pattern.id, { pitch, startTick: i * step, durationTicks: Math.min(step, ppq / 4), velocity }, newId("note")), {
        coalesceKey: p.key,
      });
      hit(pitch, velocity);
    }
  };

  /** Step a lit step's strength on (normal → accent → soft); false if it's not lit. */
  const cycleVelocity = (pitch: number, i: number) => {
    const existing = cells.get(`${pitch}:${i}`) ?? [];
    if (!existing.length) return false;
    const v = nextVelocity(existing[0].velocity);
    useProject.getState().edit(t("Change velocity"), (d) => setVelocities(d, pattern.id, Object.fromEntries(existing.map((n) => [n.id, v]))));
    hit(pitch, v);
    return true;
  };

  const onCellDown = (e: React.PointerEvent, pitch: number, i: number) => {
    if (e.button !== 0) return;
    if (e.pointerType !== "touch") e.preventDefault();
    if (e.shiftKey && cycleVelocity(pitch, i)) return;
    const existing = cells.get(`${pitch}:${i}`) ?? [];
    const start = () => {
      paint.current = { mode: existing.length ? "off" : "on", key: `steps:${++dragSeq}`, done: new Set(), last: { pitch, i } };
      apply(pitch, i);
    };
    // Touch: one finger scrolls the grid (styles.css lets it), so a step only
    // flips on a tap; the system cancels the touch if it scrolls.
    if (e.pointerType === "touch") {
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

  // Follow the pointer, filling in any steps a quick drag skipped.
  const onGridMove = (e: React.PointerEvent) => {
    const p = paint.current;
    if (!p) return;
    const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-step]");
    if (!el) return;
    const pitch = Number(el.dataset.pitch);
    const i = Number(el.dataset.step);
    const from = { row: rows.indexOf(p.last.pitch), step: p.last.i };
    const to = { row: rows.indexOf(pitch), step: i };
    // Erasing a sound's last step can remove its row mid-drag: then there's no line to follow.
    if (from.row < 0 || to.row < 0) apply(pitch, i);
    else for (const c of cellsBetween(from, to)) apply(rows[c.row], c.step);
    p.last = { pitch, i };
  };

  return (
    <div className="step-grid-wrap">
      <div ref={gridRef} className="step-grid" onPointerMove={onGridMove} style={{ gridTemplateColumns: `${LABEL_W}px repeat(${steps}, ${stepW}px)`, gridTemplateRows: HEADER_H, gridAutoRows: rowH }}>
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
            <button className="step-label" onClick={() => hit(pitch, 100)} title={t("{sound} (MIDI {pitch}): click to hear it", { sound: drumName(pitch), pitch })}>
              {drumName(pitch)}
            </button>
            {Array.from({ length: steps }, (_, i) => {
              const notes = cells.get(`${pitch}:${i}`);
              const tick = i * step;
              const v = notes ? Math.max(...notes.map((n) => n.velocity)) : 0;
              const cls = ["step", tick % barT === 0 ? "bar" : tick % beatT === 0 ? "beat" : "", Math.floor(tick / beatT) % 2 ? "odd-beat" : "", notes ? "on" : "", playStep === i ? "now" : ""]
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
                  onContextMenu={(e) => {
                    e.preventDefault();
                    cycleVelocity(pitch, i);
                  }}
                  title={notes ? (coarsePointer ? t("Velocity {velocity} (long press to change)", { velocity: v }) : t("Velocity {velocity} (right-click to change)", { velocity: v })) : undefined}
                />
              );
            })}
          </Row>
        ))}
      </div>
      <ZoomControls className="floating" fit={t("Zoom to fit the loop")} onZoomOut={() => zoom(1 / 1.25)} onZoomIn={() => zoom(1.25)} onFit={fit} />
      <div className="step-footer">
        <button
          className={`roll-menu-button ${soundsCard ? "open" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={!!soundsCard}
          title={t("Drum sounds shown in every drum loop, or a preset kit")}
          onClick={(e) => {
            if (soundsCard) return setSoundsCard(null);
            const r = e.currentTarget.getBoundingClientRect();
            // Opens upward from the footer: the Popover keeps it on screen.
            setSoundsCard({ at: { x: r.left, y: r.top - 8 - 520 }, anchor: e.currentTarget });
          }}
        >
          {t("Sounds")} <span className="roll-menu-label">{rows.length}</span>
        </button>
        <span className="step-hint">{coarsePointer ? t("Tap steps to set them, long press for accent / soft · steps follow the Grid setting") : t("Click or drag to set steps · right-click a step for accent / soft · steps follow the Grid setting")}</span>
      </div>
      {soundsCard && (
        <Popover at={soundsCard.at} anchor={soundsCard.anchor} onClose={() => setSoundsCard(null)}>
          <DrumSoundsCard sounds={project.drumSounds} used={used} onHear={(p) => hit(p, 100)} />
        </Popover>
      )}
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
