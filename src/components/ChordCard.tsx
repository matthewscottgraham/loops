// The piano roll's Chord panel: pick one of the key's chords (I, ii, iii…),
// then add it at the insert marker (as a block chord or an arpeggio, or to
// the Chords view's chord lane), or drag it where it should go. Chords are
// scale degrees: their notes come from the key where they're placed.

import { useEffect, useMemo, useRef } from "react";
import { engine } from "../engine/api";
import {
  ARP_PATTERNS,
  arpSequence,
  arpeggio,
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
  type DegreeChord,
} from "../model/chords";
import { assignChannels } from "../model/compile";
import { keyAt } from "../model/keys";
import { ROLL_GRIDS, rollGridTicks, type RollGrid } from "../model/notes";
import { keyName, pitchName, type Key } from "../model/scales";
import { barTicksFor, beatTicks, bpmAt, tickToPosition } from "../model/time";
import type { Project } from "../model/types";
import { CHORD_LENGTHS, chordEdits, noteEdits, partFields, setChord, useRoll, type ChordLength, type ChordSettings, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { coarsePointer } from "../compact";
import { dropTargets, startDragOut } from "../dragOut";
import { PlayIcon } from "./Icons";

const ARP_RATES = ROLL_GRIDS.filter((g): g is Exclude<RollGrid, "off"> => g !== "off");
/** Longest a preview plays for. */
const MAX_PREVIEW_MS = 2500;

function lengthTicks(length: ChordLength, beat: number, bar: number) {
  return { beat, "2beats": 2 * beat, bar, "2bars": 2 * bar, "4bars": 4 * bar }[length];
}

/** The Chord tool's degree chord. */
const degreeOf = (c: ChordSettings): DegreeChord => ({ degree: c.degree, shift: c.shift, quality: c.quality, seventh: c.sevenths });

/** The chord's length (from the card's Length setting) where it starts, `at` ticks into the song. */
function lengthAt(project: Project, length: ChordLength, at: number) {
  const meter = tickToPosition(project.ppq, project.meterMap, at).meter;
  return lengthTicks(length, beatTicks(project.ppq, meter.den), barTicksFor(project.ppq, meter));
}

/** Notes for the current settings in `key`, starting at 0: a block chord or an arpeggio. */
function chordNotes(c: ChordSettings, key: Key | null, length: number, ppq: number, velocity: number): ChordNote[] {
  const { root, typeId } = resolveDegree(key, degreeOf(c));
  const pitches = chordPitches(root, typeId, c.octave, c.inversion);
  if (c.mode === "chord") return blockChord(pitches, length, velocity);
  return arpeggio(arpSequence(pitches, c.pattern, c.range), rollGridTicks(ppq, c.rate), length, velocity);
}

/** The Chord tool card: pick one of the key's chords and add it at the insert marker. */
export function ChordCard({ target }: { target: RollTarget }) {
  const { project, clip, track } = target;
  const c = useRoll((s) => s.chord);
  const insertTick = useRoll((s) => s.insertTick);
  const velocity = useRoll((s) => s.velocity);
  const chordsView = useRoll((s) => s.chordView === "chords") && !track.isDrum;
  const selectedChords = useRoll((s) => s.selectedChordIds.length);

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
    if (chordsView) return chordEdits.add(partFields(c), insertTick, length, `Add ${name}`);
    noteEdits.insertChord(notes, length, c.mode === "chord" ? `Add ${name} chord` : `Add ${name} arpeggio`);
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
        if (s) chordEdits.add(part, s.tick, s.len, `Add ${degreeLabel(keyAt(project, clip.startTick + s.tick), part)}`);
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
    const word = settings.mode === "chord" ? "chord" : "arpeggio";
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
          `Add ${b.label} ${word}`,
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
      ? "drag sideways into the chord lane to place it"
      : "drag into the chord lane to place it"
    : coarsePointer
      ? "drag sideways onto the grid to place it"
      : "drag onto the grid to place it";
  /** The settings with one of the key's chords chosen. */
  const withDegree = (degree: number): ChordSettings => ({ ...c, degree, shift: 0, quality: null, inversion: 0 });

  return (
    <div className="chord-card">
      {chordsView ? (
        <p className="card-note">{selectedChords ? "Changes here apply to the selected chord." : "Add chords to the chord lane; select one to change it here."}</p>
      ) : (
        <div className="segmented full">
          <button className={c.mode === "chord" ? "on" : ""} onClick={() => change({ mode: "chord" })}>
            Chord
          </button>
          <button className={c.mode === "arp" ? "on" : ""} onClick={() => change({ mode: "arp" })}>
            Arpeggio
          </button>
        </div>
      )}

      <div className="card-section" title={`Chords in ${keyName(degreeKey)}. Click to choose, double-click to add, ${dragHint}`}>
        <div className="card-label">
          {key ? `In ${keyName(key)} at the marker` : "No key chosen: notes shown in C major"}
          <label className="inline-check" title="Use seventh chords for the key's chords">
            <input type="checkbox" checked={c.sevenths} onChange={(e) => change({ sevenths: e.target.checked })} />
            7ths
          </label>
        </div>
        <div className="degrees">
          {degrees.map((d) => (
            <button
              key={d.degree}
              className={c.degree === d.degree && !c.shift && c.quality === null ? "on" : ""}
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
        <span className="card-label">Voicing</span>
        <span className="card-controls">
          <label title="Octave of the root (4 is middle C's)">
            Octave
            <select value={c.octave} onChange={(e) => change({ octave: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <label title="Inversion: which chord note is at the bottom">
            Inversion
            <select value={c.inversion} onChange={(e) => change({ inversion: Number(e.target.value) })}>
              {Array.from({ length: inversions }, (_, i) => (
                <option key={i} value={i}>
                  {i === 0 ? "Root" : i === 1 ? "1st" : i === 2 ? "2nd" : i === 3 ? "3rd" : `${i}th`}
                </option>
              ))}
            </select>
          </label>
        </span>

        {c.mode === "arp" && !chordsView && (
          <>
            <span className="card-label">Pattern</span>
            <span className="card-controls">
              <select className="grow" value={c.pattern} onChange={(e) => change({ pattern: e.target.value as ArpPattern })} title="Order the notes play in" aria-label="Pattern">
                {Object.entries(ARP_PATTERNS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </span>
            <span className="card-label">Rate</span>
            <span className="card-controls">
              <select value={c.rate} onChange={(e) => change({ rate: e.target.value as RollGrid })} title="Note length of the arpeggio" aria-label="Rate">
                {ARP_RATES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <label title="How many octaves the arpeggio climbs">
                Range
                <select value={c.range} onChange={(e) => change({ range: Number(e.target.value) })}>
                  {[1, 2, 3].map((r) => (
                    <option key={r} value={r}>
                      {r} oct
                    </option>
                  ))}
                </select>
              </label>
            </span>
          </>
        )}

        <span className="card-label">Length</span>
        <span className="card-controls">
          <select value={c.length} onChange={(e) => setChord({ length: e.target.value as ChordLength })} title="How long the chord or arpeggio lasts" aria-label="Length">
            {Object.entries(CHORD_LENGTHS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="card-footer">
        <span className="chord-notes" title={`Notes in the chord: ${chordName(resolved.root, resolved.typeId)} at the marker`}>
          {pitches.map(pitchName).join(" ")}
        </span>
        <button className="small" onClick={() => preview(chordsView ? blockChord(pitches, length, velocity) : notes)} title="Hear it" aria-label="Preview">
          <PlayIcon size={11} />
        </button>
        <button
          className="primary chord-add"
          onPointerDown={(e) => drag(e, c)}
          onClick={add}
          title={`Add at the dashed marker (the marker then moves past it, ready for the next chord), or ${dragHint}`}
        >
          Add {name}
        </button>
      </div>
    </div>
  );
}
