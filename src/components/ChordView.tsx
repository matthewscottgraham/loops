// The piano roll's Chords view (instrument tracks): the loop's chord part.
// The top lane lays chords out in time; the Rhythm lane below sets when
// they're struck (none: each chord is held). Chords come from the Chord
// tool beside it: tap Add, or drag one in.
// Chords are Roman numerals (I, IV, vi…): the notes come from the key at
// each chord's bar, so a key change there changes them.
//
// Navigation matches the other editors: a finger scrolls, a tap selects a
// chord (or sets a hit) and a selected chord drags. On empty chord lane a tap
// (or a right-click) opens a menu there (Add chord, Paste), a double-tap adds the chord, and a mouse
// drag (or a finger held still a moment, then dragged) selects the chords it
// crosses.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { chordName, degreeLabel, resolveDegree } from "../model/chords";
import { chordPartPitches, setChordRhythm, setHit, updateChordPart, DEFAULT_RHYTHM } from "../model/chordParts";
import { keyAt } from "../model/keys";
import { floorToGrid, rollGridTicks, snapToGrid } from "../model/notes";
import { keyName, pitchName, type Key } from "../model/scales";
import { barTicksFor, beatTicks, tickToPosition } from "../model/time";
import type { ChordPart } from "../model/types";
import { useProject } from "../state/project";
import { chordEdits, partFields, playheadInPattern, selectChords, setChord, fitRollZoom, useRoll, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { coarsePointer } from "../compact";
import { dropTargets } from "../dragOut";
import { claimPress, DOUBLE_TAP_MS, holdTouchScroll, HOLD_MS } from "../touch";
import { Menu, Popover } from "./Popover";
import { ZoomControls } from "./ZoomControls";
import { useTimeZoom } from "./pianoRoll/useTimeZoom";
import { msg, t } from "../i18n";

const LABEL_W = 64;
const DRAG_PX = 5;
/** Hit strengths a long press (or right-click) steps through. */
const NEXT_VELOCITY: Record<number, number> = { 100: 127, 127: 64, 64: 100 };

const INVERSIONS = ["", msg("1st inversion"), msg("2nd inversion"), msg("3rd inversion"), msg("4th inversion")];

/** "vi: A minor in C major (A3 C4 E4)": what a chord plays where it sits. */
function chordTitle(c: ChordPart, key: Key | null): string {
  const { root, typeId } = resolveDegree(key, c);
  const chord = { degree: degreeLabel(key, c), chord: chordName(root, typeId), notes: chordPartPitches(c, key).map(pitchName).join(" ") };
  const inversion = c.inversion ? (INVERSIONS[c.inversion] ? t(INVERSIONS[c.inversion]) : t("inversion {n}", { n: c.inversion })) : "";
  const text = key ? t("{degree}: {chord} in {key} ({notes})", { ...chord, key: keyName(key) }) : t("{degree}: {chord}, no key chosen: read in C major ({notes})", chord);
  return inversion ? `${text}, ${inversion}` : text;
}

type Drag = { id: string; startTick: number; lengthTicks: number };

export function ChordView({ target }: { target: RollTarget }) {
  const { project, pattern, clip, track } = target;
  const ppq = project.ppq;
  const grid = useRoll((s) => s.grid);
  const pxPerQuarter = useRoll((s) => s.pxPerQuarter);
  const insertTick = useRoll((s) => s.insertTick);
  const selected = useRoll((s) => s.selectedChordIds);
  const chordSettings = useRoll((s) => s.chord);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dropPreview, setDropPreview] = useState<ChordPart | null>(null);
  /** A selection box across the chord lane, in ticks. */
  const [box, setBox] = useState<{ from: number; to: number } | null>(null);
  const [tapMenu, setTapMenu] = useState<{ at: { x: number; y: number }; tick: number } | null>(null);
  /** A tap's menu, waiting to see whether it's the first of a double tap (which adds a chord instead). */
  const pendingTap = useRef<number | undefined>(undefined);
  const playTick = usePlayhead(target);

  const meter = tickToPosition(ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(ppq, meter);
  const beatT = beatTicks(ppq, meter.den);
  const gridT = Math.max(rollGridTicks(ppq, grid), 1) > 1 ? rollGridTicks(ppq, grid) : ppq / 4;
  const L = pattern.lengthTicks;
  const k = pxPerQuarter / ppq;
  const contentW = Math.max(width - LABEL_W, (L + barT) * k);
  const rhythm = pattern.chordRhythm ?? DEFAULT_RHYTHM;
  const hits = useMemo(() => new Map(rhythm.hits.map((h) => [h.tick, h.velocity])), [rhythm.hits]);
  const parts = useMemo(() => {
    const list = (pattern.chords ?? []).map((c) => (drag?.id === c.id ? { ...c, startTick: drag.startTick, lengthTicks: drag.lengthTicks } : c));
    return dropPreview ? [...list, dropPreview] : list;
  }, [pattern.chords, drag, dropPreview]);
  const keys = useMemo(() => ({ key: project.key, keyChanges: project.keyChanges }), [project.key, project.keyChanges]);
  /** The key a chord takes its notes from: the key at its bar. */
  const keyOf = (c: ChordPart) => keyAt(keys, clip.startTick + c.startTick);
  const edit = useProject((s) => s.edit);

  // ── Size, fit and zoom ──
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const fit = () => {
    fitRollZoom(width - LABEL_W, L, ppq);
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  };
  const fitted = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = `${clip.id}:${L}`;
    if (!width || fitted.current === key) return;
    fitted.current = key;
    fitRollZoom(width - LABEL_W, L, ppq);
  }, [width, clip.id, L, ppq]);
  const zoom = useTimeZoom(scrollRef, { labelW: LABEL_W, px: pxPerQuarter });

  // ── Geometry ──
  const tickAt = (clientX: number) => {
    const el = scrollRef.current!;
    return (clientX - el.getBoundingClientRect().left + el.scrollLeft - LABEL_W) / k;
  };
  const floorTick = (clientX: number) => Math.max(0, Math.min(L - 1, floorToGrid(tickAt(clientX), gridT)));

  // Chords dragged in from the Chord tool land in the chord lane.
  useEffect(() => {
    dropTargets.chordPart = {
      at(x, y) {
        const lane = scrollRef.current?.querySelector(".cv-chords");
        const r = lane?.getBoundingClientRect();
        if (!r || x < r.left + LABEL_W || x > r.right || y < r.top - 20 || y > r.bottom + 60) return null;
        return Math.max(0, Math.min(L - 1, floorToGrid(tickAt(x), gridT)));
      },
      preview(part) {
        setDropPreview(part ? { ...part, id: "drop~preview" } : null);
      },
    };
    return () => {
      dropTargets.chordPart = null;
    };
  });

  /** Wait for a tap (touch: anything else is a scroll the system takes). */
  const onTap = (e: React.PointerEvent, then: () => void) => {
    const el = e.currentTarget as HTMLElement;
    const end = (ev: PointerEvent) => {
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      if (ev.type === "pointerup") then();
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const pick = (c: ChordPart) => {
    selectChords([c.id]);
    setChord({ degree: c.degree, shift: c.shift, quality: c.quality, sevenths: c.seventh, inversion: c.inversion, octave: c.octave });
  };

  const addHere = (tick: number) => {
    const len = { beat: beatT, "2beats": 2 * beatT, bar: barT, "2bars": 2 * barT, "4bars": 4 * barT }[chordSettings.length];
    const part = partFields(chordSettings);
    chordEdits.add(part, tick, len, t("Add {name}", { name: degreeLabel(keyAt(keys, clip.startTick + tick), part) }));
  };

  /** Select the chords that overlap the ticks between `a` and `b`. */
  const boxTo = (a: number, b: number) => {
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    setBox({ from, to });
    selectChords((pattern.chords ?? []).filter((c) => c.startTick < to && c.startTick + c.lengthTicks > from).map((c) => c.id));
  };

  /**
   * Empty chord lane. Mouse: a click moves the marker, a drag draws a box.
   * Finger: a swipe scrolls (the system takes it), a tap moves the marker and
   * opens the menu, and a finger held still a moment then draws a box.
   */
  const emptyLaneGesture = (e: React.PointerEvent, tick: number) => {
    const lane = e.currentTarget as HTMLElement;
    const touch = e.pointerType === "touch";
    const { clientX: x0, clientY: y0, pointerId } = e;
    const t0 = tickAt(x0);
    useRoll.setState({ insertTick: tick });
    selectChords([]);
    let boxing = false;
    const startBox = () => {
      boxing = true;
      lane.setPointerCapture(pointerId);
      boxTo(t0, t0);
    };
    const hold = touch
      ? window.setTimeout(() => {
          // The press is ours now: no long-press menu, and the lane stops scrolling.
          claimPress();
          holdTouchScroll(true);
          startBox();
        }, HOLD_MS)
      : undefined;
    const move = (ev: PointerEvent) => {
      if (!boxing && !touch && Math.abs(ev.clientX - x0) >= DRAG_PX) startBox();
      if (boxing) boxTo(t0, tickAt(ev.clientX));
    };
    const up = (ev: PointerEvent) => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
      window.clearTimeout(hold);
      if (boxing) {
        if (touch) holdTouchScroll(false);
        setBox(null);
        return;
      }
      // A finger's tap (not a scroll the system took): the menu, once it can't be a double tap.
      if (touch && ev.type === "pointerup") pendingTap.current = window.setTimeout(() => setTapMenu({ at: { x: x0, y: y0 }, tick }), DOUBLE_TAP_MS);
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };

  /** Right-click on empty chord lane: the same menu a tap opens. */
  const onChordLaneMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if ((e.target as HTMLElement).closest("[data-chord-id]")) return;
    const tick = floorTick(e.clientX);
    useRoll.setState({ insertTick: tick });
    setTapMenu({ at: { x: e.clientX, y: e.clientY }, tick });
  };

  // ── Chord lane ──
  const lastDown = useRef({ t: 0, x: 0 });
  const onChordLaneDown = (e: React.PointerEvent) => {
    window.clearTimeout(pendingTap.current);
    if (e.button !== 0) return;
    const now = performance.now();
    const double = now - lastDown.current.t < DOUBLE_TAP_MS && Math.abs(e.clientX - lastDown.current.x) < 20;
    lastDown.current = { t: double ? 0 : now, x: e.clientX };
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-chord-id]");
    const c = el && pattern.chords?.find((x) => x.id === el.dataset.chordId);
    const touchPan = e.pointerType === "touch";

    if (!c) {
      const tick = floorTick(e.clientX);
      if (double) return addHere(tick);
      return emptyLaneGesture(e, tick);
    }

    const isSel = selected.includes(c.id);
    if (touchPan && !isSel) return onTap(e, () => pick(c));
    if (!isSel) pick(c);
    const edge = (e.target as HTMLElement).classList.contains("cv-edge");
    const x0 = e.clientX;
    let moved = false;
    const lane = e.currentTarget as HTMLElement;
    lane.setPointerCapture(e.pointerId);
    let last: Drag = { id: c.id, startTick: c.startTick, lengthTicks: c.lengthTicks };
    const touch = e.pointerType === "touch";
    if (touch) holdTouchScroll(true);
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < DRAG_PX) return;
      moved = true;
      const dx = (ev.clientX - x0) / k;
      last = edge
        ? { ...last, lengthTicks: Math.max(gridT, snapToGrid(c.startTick + c.lengthTicks + dx, gridT) - c.startTick) }
        : { ...last, startTick: Math.max(0, Math.min(L - gridT, snapToGrid(c.startTick + dx, gridT))) };
      setDrag(last);
    };
    const up = (ev: PointerEvent) => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
      if (touch) holdTouchScroll(false);
      setDrag(null);
      if (!moved || ev.type !== "pointerup") return;
      if (last.startTick === c.startTick && last.lengthTicks === c.lengthTicks) return;
      edit(edge ? t("Resize chord") : t("Move chord"), (d) => updateChordPart(d, pattern.id, c.id, { startTick: last.startTick, lengthTicks: last.lengthTicks }));
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };

  // ── Rhythm lane: tap steps on and off; a drag paints (except a finger with Pan) ──
  const steps = Math.ceil(L / gridT);
  const paint = useRef<{ on: boolean; done: Set<number>; key: string } | null>(null);
  const applyHit = (tick: number) => {
    const p = paint.current;
    if (!p || p.done.has(tick) || tick >= L) return;
    p.done.add(tick);
    if (p.on === hits.has(tick)) return;
    edit(p.on ? t("Set hits") : t("Clear hits"), (d) => setHit(d, pattern.id, tick, p.on ? 100 : null), { coalesceKey: p.key });
  };
  const stepAt = (clientX: number) => Math.floor(tickAt(clientX) / gridT) * gridT;
  const onHitDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const tick = stepAt(e.clientX);
    if (tick < 0 || tick >= L) return;
    const start = () => (paint.current = { on: !hits.has(tick), done: new Set(), key: `hits:${performance.now()}` });
    if (e.pointerType === "touch") {
      return onTap(e, () => {
        start();
        applyHit(tick);
        paint.current = null;
      });
    }
    start();
    applyHit(tick);
    const lane = e.currentTarget as HTMLElement;
    lane.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => applyHit(stepAt(ev.clientX));
    const up = () => {
      paint.current = null;
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
      lane.removeEventListener("pointercancel", up);
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
    lane.addEventListener("pointercancel", up);
  };
  const onHitMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const tick = stepAt(e.clientX);
    const v = hits.get(tick);
    if (v === undefined) return;
    edit(t("Change hit"), (d) => setHit(d, pattern.id, tick, NEXT_VELOCITY[v] ?? 100));
  };

  // ── Drawing ──
  const lines: { x: number; cls: string; label?: number }[] = [];
  for (let t = 0; t * k <= contentW; t += gridT) {
    lines.push({ x: t * k, cls: t % barT === 0 ? "bar" : t % beatT === 0 ? "beat" : "", label: t % barT === 0 ? t / barT + 1 : undefined });
  }
  const emptyHint = !pattern.chords?.length;

  return (
    <div className="chord-view">
      <div ref={scrollRef} className="cv-scroll">
        <div className="cv-content" style={{ width: LABEL_W + contentW }}>
          <div className="cv-grid" style={{ left: LABEL_W }}>
            {lines.map((l) => (
              <div key={l.x} className={`cv-line ${l.cls}`} style={{ left: l.x }} />
            ))}
            <div className="cv-outside" style={{ left: L * k }} />
            <div className="cv-insert" style={{ left: insertTick * k }} />
            {playTick !== null && <div className="cv-playhead" style={{ left: playTick * k }} />}
          </div>
          <div className="header-gutter">
            <div style={{ width: LABEL_W }} />
          </div>

          <div className="cv-row cv-ruler">
            <div className="cv-label" />
            <div className="cv-lane" onPointerDown={(e) => useRoll.setState({ insertTick: floorTick(e.clientX) })}>
              {lines.filter((l) => l.label).map((l) => (
                <span key={l.x} style={{ left: l.x }}>
                  {l.label}
                </span>
              ))}
            </div>
          </div>

          <div className="cv-row cv-chords">
            <div className="cv-label">{t("Chords")}</div>
            <div className="cv-lane" onPointerDown={onChordLaneDown} onContextMenu={onChordLaneMenu}>
              {emptyHint && (
                <span className="cv-hint">{coarsePointer ? t("Tap to add the chord from the Chord tool, or drag one in") : t("Double-click to add the chord from the Chord tool, or drag one in")}</span>
              )}
              {box && <div className="cv-box" style={{ left: box.from * k, width: Math.max(1, (box.to - box.from) * k) }} />}
              {parts.map((c) => (
                <div
                  key={c.id}
                  data-chord-id={c.id === "drop~preview" ? undefined : c.id}
                  className={`cv-chord ${selected.includes(c.id) ? "selected" : ""} ${c.id === "drop~preview" ? "preview" : ""} ${drag?.id === c.id ? "dragging" : ""} ${c.startTick >= L ? "outside" : ""}`}
                  style={{ left: c.startTick * k, width: Math.max(8, c.lengthTicks * k - 2), borderColor: track.color, background: `${track.color}40` }}
                  title={chordTitle(c, keyOf(c))}
                >
                  <span className="cv-chord-name">{degreeLabel(keyOf(c), c)}</span>
                  <span className="cv-chord-oct">{c.inversion ? t("{octave} · inv {inversion}", { octave: c.octave, inversion: c.inversion }) : c.octave}</span>
                  <div className="cv-edge" />
                </div>
              ))}
            </div>
          </div>

          <div className="cv-row cv-hits">
            <div className="cv-label" title={t("When chords are struck. With none, each chord holds its full length.")}>
              {t("Rhythm")}
            </div>
            <div className="cv-lane" onPointerDown={onHitDown} onContextMenu={onHitMenu}>
              {Array.from({ length: steps }, (_, i) => {
                const t = i * gridT;
                const v = hits.get(t);
                return (
                  <div
                    key={t}
                    className={`cv-step ${v !== undefined ? "on" : ""} ${t % beatT === 0 ? "beat" : ""}`}
                    style={{ left: t * k + 1, width: Math.max(3, gridT * k - 2), ...(v !== undefined ? { background: track.color, opacity: 0.4 + (0.6 * v) / 127 } : {}) }}
                  />
                );
              })}
              {rhythm.hits
                .filter((h) => h.tick % gridT !== 0)
                .map((h) => (
                  <div key={`off${h.tick}`} className="cv-step on offgrid" style={{ left: h.tick * k, background: track.color }} />
                ))}
            </div>
          </div>

        </div>
      </div>

      <ZoomControls className="floating" fit={t("Zoom to fit the loop")} onZoomOut={() => zoom(1 / 1.25)} onZoomIn={() => zoom(1.25)} onFit={fit} />
      {tapMenu && (
        <Popover at={tapMenu.at} onClose={() => setTapMenu(null)}>
          <Menu
            onClose={() => setTapMenu(null)}
            items={[
              { label: t("Add {chord} here", { chord: degreeLabel(keyAt(keys, clip.startTick + tapMenu.tick), partFields(chordSettings)) }), onSelect: () => addHere(tapMenu.tick) },
              {
                label: t("Paste here"),
                disabled: !chordEdits.hasClipboard(),
                onSelect: () => {
                  useRoll.setState({ insertTick: tapMenu.tick });
                  chordEdits.paste();
                },
              },
            ]}
          />
        </Popover>
      )}

      <div className="cv-footer">
        <span className="segmented" role="group" aria-label={t("How the chords are played")}>
          <button className={rhythm.style === "block" ? "on" : ""} aria-pressed={rhythm.style === "block"} onClick={() => edit(t("Block chords"), (d) => setChordRhythm(d, pattern.id, { style: "block" }))}>
            {t("Block")}
          </button>
          <button className={rhythm.style === "arp" ? "on" : ""} aria-pressed={rhythm.style === "arp"} onClick={() => edit(t("Arpeggio"), (d) => setChordRhythm(d, pattern.id, { style: "arp" }))}>
            {t("Arpeggio")}
          </button>
        </span>
        {rhythm.style === "arp" && (
          <>
            <select value={rhythm.arpPattern} onChange={(e) => edit(t("Arpeggio pattern"), (d) => setChordRhythm(d, pattern.id, { arpPattern: e.target.value as typeof rhythm.arpPattern }))} aria-label={t("Arpeggio pattern")}>
              <option value="up">{t("Up")}</option>
              <option value="down">{t("Down")}</option>
              <option value="upDown">{t("Up and down")}</option>
              <option value="downUp">{t("Down and up")}</option>
            </select>
            <select value={rhythm.arpRange} onChange={(e) => edit(t("Arpeggio range"), (d) => setChordRhythm(d, pattern.id, { arpRange: Number(e.target.value) }))} aria-label={t("Arpeggio range")}>
              {[1, 2, 3].map((r) => (
                <option key={r} value={r}>
                  {r} {t("oct")}
                </option>
              ))}
            </select>
          </>
        )}
        <button onClick={() => edit(t("Every beat"), (d) => setChordRhythm(d, pattern.id, { hits: everyStep(L, beatT) }))} title={t("A hit on every beat")}>
          {t("Beats")}
        </button>
        <button onClick={() => edit(t("Every step"), (d) => setChordRhythm(d, pattern.id, { hits: everyStep(L, gridT) }))} title={t("A hit on every grid step (the Grid setting)")}>
          {t("Steps")}
        </button>
        <button disabled={!rhythm.hits.length} onClick={() => edit(t("Clear rhythm"), (d) => setChordRhythm(d, pattern.id, { hits: [] }))} title={t("No hits: each chord is held")}>
          {t("Hold")}
        </button>
        <span className="cv-spacer" />
        <button disabled={!pattern.chords?.length} onClick={chordEdits.toNotes} title={t("Write the chords out as notes (removes the chord part)")}>
          {t("To notes")}
        </button>
      </div>
    </div>
  );
}

const everyStep = (L: number, step: number) => Array.from({ length: Math.ceil(L / step) }, (_, i) => ({ tick: i * step, velocity: i % 4 === 0 ? 112 : 96 }));

/** Where the song or audition is in this loop, each frame while playing. */
function usePlayhead(target: RollTarget): number | null {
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
      setNow(playheadInPattern(live.current));
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing, auditioning]);
  return now;
}
