// The piano roll's Chord panel: build a chord (or pick one from the key),
// then add it at the insert marker as a block chord or an arpeggio.

import { useEffect, useMemo, useRef } from "react";
import { engine } from "../engine/api";
import {
  ARP_PATTERNS,
  CHORD_TYPES,
  arpSequence,
  arpeggio,
  blockChord,
  chordName,
  chordPitches,
  chordType,
  diatonicChords,
  type ArpPattern,
  type ChordNote,
} from "../model/chords";
import { assignChannels } from "../model/compile";
import { ROLL_GRIDS, rollGridTicks, type RollGrid } from "../model/notes";
import { NOTE_NAMES, keyName, pitchName } from "../model/scales";
import { barTicksFor, beatTicks, bpmAt, tickToPosition } from "../model/time";
import { CHORD_LENGTHS, noteEdits, setChord, useRoll, type ChordLength, type ChordSettings, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { PlayIcon } from "./Icons";

const ARP_RATES = ROLL_GRIDS.filter((g): g is Exclude<RollGrid, "off"> => g !== "off");
/** Longest a preview plays for. */
const MAX_PREVIEW_MS = 2500;

function lengthTicks(length: ChordLength, beat: number, bar: number) {
  return { beat, "2beats": 2 * beat, bar, "2bars": 2 * bar, "4bars": 4 * bar }[length];
}

/** Notes for the current settings, starting at 0. */
function chordNotes(c: ChordSettings, length: number, ppq: number, velocity: number): ChordNote[] {
  const pitches = chordPitches(c.root, c.typeId, c.octave, c.inversion);
  if (c.mode === "chord") return blockChord(pitches, length, velocity);
  return arpeggio(arpSequence(pitches, c.pattern, c.range), rollGridTicks(ppq, c.rate), length, velocity);
}

/** The Chord tool card: build a chord (or pick one from the key) and add it at the insert marker. */
export function ChordCard({ target }: { target: RollTarget }) {
  const { project, clip, track } = target;
  const c = useRoll((s) => s.chord);
  const insertTick = useRoll((s) => s.insertTick);
  const velocity = useRoll((s) => s.velocity);
  const key = project.key;

  const at = clip.startTick + insertTick;
  const meter = tickToPosition(project.ppq, project.meterMap, at).meter;
  const length = lengthTicks(c.length, beatTicks(project.ppq, meter.den), barTicksFor(project.ppq, meter));
  const notes = useMemo(() => chordNotes(c, length, project.ppq, velocity), [c, length, project.ppq, velocity]);
  const degrees = useMemo(() => (key ? diatonicChords(key, c.sevenths) : []), [key, c.sevenths]);
  const name = chordName(c.root, c.typeId);
  const pitches = chordPitches(c.root, c.typeId, c.octave, c.inversion);
  const inversions = chordType(c.typeId).intervals.length;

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
        window.setTimeout(() => {
          engine.previewNote(channel, n.pitch, 0, false);
          sounding.current.delete(n.pitch);
        }, Math.max(on + 30, off - 10)),
      );
    }
  };

  const change = (patch: Partial<ChordSettings>) => {
    const next = { ...c, ...patch };
    if (patch.typeId && next.inversion >= chordType(next.typeId).intervals.length) next.inversion = 0;
    setChord(next);
    preview(chordNotes(next, length, project.ppq, velocity));
  };

  const add = () => {
    silence();
    noteEdits.insertChord(notes, length, c.mode === "chord" ? `Add ${name} chord` : `Add ${name} arpeggio`);
  };

  return (
    <div className="chord-card">
      <div className="segmented full">
        <button className={c.mode === "chord" ? "on" : ""} onClick={() => change({ mode: "chord" })}>
          Chord
        </button>
        <button className={c.mode === "arp" ? "on" : ""} onClick={() => change({ mode: "arp" })}>
          Arpeggio
        </button>
      </div>

      {degrees.length > 0 && key && (
        <div className="card-section" title={`Chords in ${keyName(key)}. Click to choose, double-click to add`}>
          <div className="card-label">
            In {keyName(key)}
            <label className="inline-check" title="Use seventh chords for the key's chords">
              <input type="checkbox" checked={c.sevenths} onChange={(e) => setChord({ sevenths: e.target.checked })} />
              7ths
            </label>
          </div>
          <div className="degrees">
            {degrees.map((d) => (
              <button
                key={d.degree}
                className={d.root === c.root && d.typeId === c.typeId ? "on" : ""}
                title={chordName(d.root, d.typeId)}
                onClick={() => change({ root: d.root, typeId: d.typeId, inversion: 0 })}
                onDoubleClick={add}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="card-grid">
        <span className="card-label">Chord</span>
        <span className="card-controls">
          <select value={c.root} onChange={(e) => change({ root: Number(e.target.value) })} title="Root" aria-label="Root">
            {NOTE_NAMES.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </select>
          <select className="grow" value={c.typeId} onChange={(e) => change({ typeId: e.target.value })} title="Chord type" aria-label="Chord type">
            {CHORD_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </span>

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

        {c.mode === "arp" && (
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
        <span className="chord-notes" title="Notes in the chord">
          {pitches.map(pitchName).join(" ")}
        </span>
        <button className="small" onClick={() => preview(notes)} title="Hear it" aria-label="Preview">
          <PlayIcon size={11} />
        </button>
        <button className="primary" onClick={add} title="Add at the dashed marker; the marker then moves past it, ready for the next chord">
          Add {name}
        </button>
      </div>
    </div>
  );
}
