// The piano roll's Chord panel: pick one of the key's chords (I, ii, iii…),
// then add it at the insert marker (as a block chord or an arpeggio, or to
// the Chords view's chord lane), or drag it where it should go. Chords are
// scale degrees: their notes come from the key where they're placed.

import { useEffect, useMemo, useRef } from "react";
import { engine } from "../engine/api";
import {
  ARP_PATTERNS,
  blockChord,
  chordName,
  chordPitches,
  chordType,
  degreeLabel,
  diatonicChords,
  heptatonicKey,
  resolveDegree,
  type ArpPattern,
  type ChordNote,
} from "../model/chords";
import { assignChannels } from "../model/compile";
import { keyAt } from "../model/keys";
import { gridLabel, ROLL_GRIDS, type RollGrid } from "../model/notes";
import { keyName, pitchName } from "../model/scales";
import { bpmAt } from "../model/time";
import { CHORD_LENGTHS, chordEdits, noteEdits, partFields, setChord, useRoll, type ChordLength, type ChordSettings, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { coarsePointer } from "../compact";
import { dropTargets, startDragOut } from "../dragOut";
import { PlayIcon } from "./Icons";
import { chordNotes, degreeOf, lengthAt } from "./chordTool";
import { t } from "../i18n";

const ARP_RATES = ROLL_GRIDS;
/** Longest a preview plays for. */
const MAX_PREVIEW_MS = 2500;


/** The Chord tool card: pick one of the key's chords and add it at the insert marker. */
export function ChordCard({ target }: { target: RollTarget }) {
  const { project, clip, track } = target;
  const c = useRoll((s) => s.chord);
  const insertTick = useRoll((s) => s.insertTick);
  const velocity = useRoll((s) => s.velocity);
  const chordsView = useRoll((s) => s.chordView === "chords") && !track.isDrum;

  const at = clip.startTick + insertTick;
  const key = keyAt(project, at);
  const length = lengthAt(project, c.length, at);
  const resolved = resolveDegree(key, degreeOf(c));
  const notes = useMemo(() => chordNotes(c, key, length, project.ppq, velocity), [c, key, length, project.ppq, velocity]);
  const degreeKey = heptatonicKey(key);
  const degrees = useMemo(() => diatonicChords(degreeKey, c.sevenths), [degreeKey, c.sevenths]);
  const name = degreeLabel(key, degreeOf(c));
  const pitches = chordPitches(resolved.root, resolved.typeId, c.octave, c.inversion);
  const inversions = chordType(resolved.typeId).intervals.length;

  // ── Preview through the track's instrument ──
  const channel = useMemo(() => assignChannels(project.tracks).get(track.id) ?? 0, [project.tracks, track.id]);
  const timers = useRef<number[]>([]);
  const sounding = useRef(new Set<number>());
  const silence = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    sounding.current.forEach((p) => engine.previewNote(channel, p, 0, false));
    sounding.current.clear();
  };
  useEffect(() => silence, [channel]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = (list: ChordNote[]) => {
    silence();
    const t = useTransport.getState();
    if (t.playing || t.auditionClipId) return;
    const msPerTick = 60000 / bpmAt(project.tempoMap, at) / project.ppq;
    for (const n of list) {
      const on = n.startTick * msPerTick;
      if (on >= MAX_PREVIEW_MS) break;
      const off = Math.min((n.startTick + n.durationTicks) * msPerTick, MAX_PREVIEW_MS);
      timers.current.push(
        window.setTimeout(() => {
          engine.previewNote(channel, n.pitch, n.velocity, true);
          sounding.current.add(n.pitch);
        }, on),
        window.setTimeout(
          () => {
            engine.previewNote(channel, n.pitch, 0, false);
            sounding.current.delete(n.pitch);
          },
          Math.max(on + 30, off - 10),
        ),
      );
    }
  };

  const change = (patch: Partial<ChordSettings>) => {
    const next = { ...c, ...patch };
    if (next.inversion >= chordType(resolveDegree(key, degreeOf(next)).typeId).intervals.length) next.inversion = 0;
    setChord(next);
    if (!chordsView) return preview(chordNotes(next, key, length, project.ppq, velocity));
    // The Chords view: the card edits the selected chords, and previews the chord on its own.
    const keys: (keyof ChordSettings)[] = ["degree", "shift", "quality", "sevenths", "inversion", "octave"];
    if (keys.some((k) => patch[k] !== undefined)) chordEdits.updateSelected(partFields(next));
    preview(chordNotes({ ...next, mode: "chord" }, key, project.ppq, project.ppq, velocity));
  };

  const add = () => {
    silence();
    if (chordsView) return chordEdits.add(partFields(c), insertTick, length, t("Add {name}", { name }));
    noteEdits.insertChord(notes, length, c.mode === "chord" ? t("Add {name} chord", { name }) : t("Add {name} arpeggio", { name }));
  };

  /** Chords view: drag a chord into the chord lane. */
  const dragPart = (e: React.PointerEvent, settings: ChordSettings) => {
    const part = partFields(settings);
    const spot = (x: number, y: number) => {
      const tick = dropTargets.chordPart?.at(x, y);
      if (tick == null) return null;
      return { tick, len: lengthAt(project, c.length, clip.startTick + tick) };
    };
    startDragOut(e, {
      label: degreeLabel(key, part),
      color: track.color,
      onStart: () => {
        silence();
        setChord(settings);
      },
      onMove: (x, y) => {
        const s = spot(x, y);
        dropTargets.chordPart?.preview(s ? { id: "", ...part, startTick: s.tick, lengthTicks: s.len } : null);
      },
      onDrop: (x, y) => {
        dropTargets.chordPart?.preview(null);
        const s = spot(x, y);
        if (s) chordEdits.add(part, s.tick, s.len, t("Add {name}", { name: degreeLabel(keyAt(project, clip.startTick + s.tick), part) }));
      },
      onCancel: () => dropTargets.chordPart?.preview(null),
    });
  };

  /**
   * Drag a chord onto the grid: it lands where it's dropped, its root on the
   * row under the pointer, its notes from the key there.
   */
  const drag = (e: React.PointerEvent, settings: ChordSettings) => {
    if (chordsView) return dragPart(e, settings);
    let last: { tick: number; octave: number } | null = null;
    const build = (x: number, y: number) => {
      const spot = dropTargets.chord?.at(x, y);
      if (!spot) return null;
      const octave = Math.max(0, Math.min(8, Math.floor(spot.pitch / 12) - 1));
      const songTick = clip.startTick + spot.tick;
      const len = lengthAt(project, c.length, songTick);
      const there = keyAt(project, songTick);
      const made = chordNotes({ ...settings, octave }, there, len, project.ppq, velocity);
      return { tick: spot.tick, octave, len, label: degreeLabel(there, degreeOf(settings)), notes: made.map((n) => ({ ...n, startTick: n.startTick + spot.tick })) };
    };
    startDragOut(e, {
      label: degreeLabel(key, degreeOf(settings)),
      color: track.color,
      onStart: () => {
        silence();
        setChord(settings);
      },
      onMove: (x, y) => {
        const b = build(x, y);
        dropTargets.chord?.preview(b?.notes ?? null);
        if (b && (b.tick !== last?.tick || b.octave !== last?.octave)) {
          last = { tick: b.tick, octave: b.octave };
          preview(b.notes.map((n) => ({ ...n, startTick: n.startTick - b.tick })));
        }
      },
      onDrop: (x, y) => {
        dropTargets.chord?.preview(null);
        const b = build(x, y);
        if (!b) return;
        silence();
        setChord({ octave: b.octave });
        noteEdits.insertChord(
          b.notes.map((n) => ({ ...n, startTick: n.startTick - b.tick })),
          b.len,
          settings.mode === "chord" ? t("Add {name} chord", { name: b.label }) : t("Add {name} arpeggio", { name: b.label }),
          b.tick,
        );
      },
      onCancel: () => {
        dropTargets.chord?.preview(null);
        silence();
      },
    });
  };
  const dragHint = chordsView
    ? coarsePointer
      ? t("drag sideways into the chord lane to place it")
      : t("drag into the chord lane to place it")
    : coarsePointer
      ? t("drag sideways onto the grid to place it")
      : t("drag onto the grid to place it");
  const addHint = t("Add at the dashed marker, or {drag}", { drag: dragHint });
  /** The settings with one of the key's chords chosen. */
  const withDegree = (degree: number): ChordSettings => ({ ...c, degree, shift: 0, quality: null, inversion: 0 });

  return (
    <div className="chord-card">
      {!chordsView && (
        <div className="segmented full">
          <button className={c.mode === "chord" ? "on" : ""} aria-pressed={c.mode === "chord"} onClick={() => change({ mode: "chord" })}>
            {t("Chord")}
          </button>
          <button className={c.mode === "arp" ? "on" : ""} aria-pressed={c.mode === "arp"} onClick={() => change({ mode: "arp" })}>
            {t("Arpeggio")}
          </button>
        </div>
      )}

      <div className="card-section" title={t("Chords in {key}. Click to choose, double-click to add, {drag}", { key: keyName(degreeKey), drag: dragHint })}>
        <div className="card-label">
          {key ? t("In {key} at the marker", { key: keyName(key) }) : t("No key chosen: notes shown in C major")}
          <label className="inline-check" title={t("Use seventh chords for the key's chords")}>
            <input type="checkbox" checked={c.sevenths} onChange={(e) => change({ sevenths: e.target.checked })} />
            {t("7ths")}
          </label>
        </div>
        <div className="degrees">
          {degrees.map((d) => (
            <button
              key={d.degree}
              className={c.degree === d.degree && !c.shift && c.quality === null ? "on" : ""}
              aria-pressed={c.degree === d.degree && !c.shift && c.quality === null}
              title={chordName(d.root, d.typeId)}
              onPointerDown={(e) => drag(e, withDegree(d.degree))}
              onClick={() => change({ degree: d.degree, shift: 0, quality: null, inversion: 0 })}
              onDoubleClick={add}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <div className="card-grid">
        <span className="card-label">{t("Voicing")}</span>
        <span className="card-controls">
          <label title={t("Octave of the root (4 is middle C's)")}>
            {t("Octave")}
            <select value={c.octave} onChange={(e) => change({ octave: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <label title={t("Inversion: which chord note is at the bottom")}>
            {t("Inversion")}
            <select value={c.inversion} onChange={(e) => change({ inversion: Number(e.target.value) })}>
              {Array.from({ length: inversions }, (_, i) => (
                <option key={i} value={i}>
                  {i === 0 ? t("Root") : i === 1 ? t("1st") : i === 2 ? t("2nd") : i === 3 ? t("3rd") : t("{n}th", { n: i })}
                </option>
              ))}
            </select>
          </label>
        </span>

        {c.mode === "arp" && !chordsView && (
          <>
            <span className="card-label">{t("Pattern")}</span>
            <span className="card-controls">
              <select className="grow" value={c.pattern} onChange={(e) => change({ pattern: e.target.value as ArpPattern })} title={t("Order the notes play in")} aria-label={t("Pattern")}>
                {Object.entries(ARP_PATTERNS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))}
              </select>
            </span>
            <span className="card-label">{t("Rate")}</span>
            <span className="card-controls">
              <select value={c.rate} onChange={(e) => change({ rate: e.target.value as RollGrid })} title={t("Note length of the arpeggio")} aria-label={t("Rate")}>
                {ARP_RATES.map((r) => (
                  <option key={r} value={r}>
                    {gridLabel(r)}
                  </option>
                ))}
              </select>
              <label title={t("How many octaves the arpeggio climbs")}>
                {t("Range")}
                <select value={c.range} onChange={(e) => change({ range: Number(e.target.value) })}>
                  {[1, 2, 3].map((r) => (
                    <option key={r} value={r}>
                      {r} {t("oct")}
                    </option>
                  ))}
                </select>
              </label>
            </span>
          </>
        )}

        <span className="card-label">{t("Length")}</span>
        <span className="card-controls">
          <select value={c.length} onChange={(e) => setChord({ length: e.target.value as ChordLength })} title={t("How long the chord or arpeggio lasts")} aria-label={t("Length")}>
            {Object.entries(CHORD_LENGTHS).map(([id, label]) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="card-footer">
        <span className="chord-notes" title={t("Notes in the chord: {chord} at the marker", { chord: chordName(resolved.root, resolved.typeId) })}>
          {pitches.map(pitchName).join(" ")}
        </span>
        <button className="small" onClick={() => preview(chordsView ? blockChord(pitches, length, velocity) : notes)} title={t("Hear it")} aria-label={t("Preview")}>
          <PlayIcon size={11} />
        </button>
        <button
          className="primary chord-add"
          onPointerDown={(e) => drag(e, c)}
          onClick={add}
          title={addHint}
        >
          {t("Add {name}", { name })}
        </button>
      </div>
    </div>
  );
}
