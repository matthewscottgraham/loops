// The piano roll's Chord panel: build a chord (or pick one from the key, or
// from the chords pinned for this song), then add it at the insert marker as
// a block chord or an arpeggio, or drag it onto the grid where it should go.
// In the Chords view chords are scale degrees (I, IV, vi…) that take their
// notes from the key where they're placed.

import { useEffect, useMemo, useRef, useState } from "react";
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
  degreeLabel,
  diatonicChords,
  heptatonicKey,
  resolveDegree,
  toDegreeChord,
  type DegreeChord,
  type ArpPattern,
  type ChordNote,
} from "../model/chords";
import { assignChannels } from "../model/compile";
import { ROLL_GRIDS, rollGridTicks, type RollGrid } from "../model/notes";
import { NOTE_NAMES, keyName, pitchName } from "../model/scales";
import { barTicksFor, beatTicks, bpmAt, tickToPosition } from "../model/time";
import { keyAt } from "../model/keys";
import type { ChordFavourite, Project } from "../model/types";
import { CHORD_LENGTHS, chordEdits, noteEdits, partFields, sameChord, setChord, useRoll, type ChordLength, type ChordSettings, type RollTarget } from "../state/roll";
import { useTransport } from "../state/transport";
import { coarsePointer } from "../compact";
import { dropTargets, startDragOut } from "../dragOut";
import { PlayIcon, StarIcon } from "./Icons";
import { Menu, Popover } from "./Popover";

const ARP_RATES = ROLL_GRIDS.filter((g): g is Exclude<RollGrid, "off"> => g !== "off");
/** Longest a preview plays for. */
const MAX_PREVIEW_MS = 2500;

function lengthTicks(length: ChordLength, beat: number, bar: number) {
  return { beat, "2beats": 2 * beat, bar, "2bars": 2 * bar, "4bars": 4 * bar }[length];
}

/** "C", "Am/C": the chord's name, with its bass note when inverted. */
function chordLabel(f: ChordFavourite): string {
  const name = chordName(f.root, f.typeId);
  if (!f.inversion) return name;
  const intervals = chordType(f.typeId).intervals;
  return `${name}/${NOTE_NAMES[(f.root + intervals[f.inversion % intervals.length]) % 12]}`;
}

/** Degrees for the Chords view's degree menu: the scale's, and the usual borrowed roots between them. */
const DEGREE_CHOICES: [degree: number, shift: number][] = [
  [0, 0],
  [1, -1],
  [1, 0],
  [2, -1],
  [2, 0],
  [3, 0],
  [3, 1],
  [4, 0],
  [5, -1],
  [5, 0],
  [6, -1],
  [6, 0],
];

/** The Chord tool's degree chord. */
const degreeOf = (c: ChordSettings): DegreeChord => ({
  degree: c.degree,
  shift: c.shift,
  quality: c.quality,
  seventh: c.sevenths,
});

/** The chord's length (from the card's Length setting) where it starts, `at` ticks into the song. */
function lengthAt(project: Project, length: ChordLength, at: number) {
  const meter = tickToPosition(project.ppq, project.meterMap, at).meter;
  return lengthTicks(length, beatTicks(project.ppq, meter.den), barTicksFor(project.ppq, meter));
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
  const chordsView = useRoll((s) => s.chordView === "chords") && !track.isDrum;
  const selectedChords = useRoll((s) => s.selectedChordIds.length);

  const at = clip.startTick + insertTick;
  const key = keyAt(project, at);
  // The Chords view works in degrees; the notes it shows are the key's at the marker.
  const resolved = chordsView ? resolveDegree(key, degreeOf(c)) : { root: c.root, typeId: c.typeId };
  const length = lengthAt(project, c.length, at);
  const notes = useMemo(() => chordNotes(c, length, project.ppq, velocity), [c, length, project.ppq, velocity]);
  const pinned = project.chordFavourites ?? [];
  const current: ChordFavourite = {
    root: resolved.root,
    typeId: resolved.typeId,
    inversion: c.inversion,
  };
  const isPinned = pinned.some((f) => sameChord(f, current));
  const [pinMenu, setPinMenu] = useState<{
    f: ChordFavourite;
    at: { x: number; y: number };
  } | null>(null);
  const degreeKey = chordsView ? heptatonicKey(key) : key;
  const degrees = useMemo(() => (degreeKey ? diatonicChords(degreeKey, c.sevenths) : []), [degreeKey, c.sevenths]);
  const name = chordsView ? degreeLabel(key, degreeOf(c)) : chordName(c.root, c.typeId);
  const pitches = chordPitches(resolved.root, resolved.typeId, c.octave, c.inversion);
  const inversions = chordType(resolved.typeId).intervals.length;
  /** How a pinned chord reads here: its Roman numeral in the Chords view. */
  const pinLabel = (f: ChordFavourite) => {
    if (!chordsView) return chordLabel(f);
    const d = toDegreeChord(key, f.root, f.typeId);
    return `${degreeLabel(key, d)}${f.inversion ? ` inv ${f.inversion}` : ""}`;
  };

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
    const type = chordsView ? resolveDegree(key, degreeOf(next)).typeId : next.typeId;
    if (next.inversion >= chordType(type).intervals.length) next.inversion = 0;
    setChord(next);
    if (chordsView) {
      // The card edits the selected chords.
      const keys: (keyof ChordSettings)[] = ["degree", "shift", "quality", "sevenths", "inversion", "octave"];
      if (keys.some((k) => patch[k] !== undefined)) chordEdits.updateSelected(partFields(next));
      const r = resolveDegree(key, degreeOf(next));
      preview(blockChord(chordPitches(r.root, r.typeId, next.octave, next.inversion), project.ppq, velocity));
      return;
    }
    preview(chordNotes(next, length, project.ppq, velocity));
  };

  /** Choose a chord given by its notes: as a degree of the key at the marker in the Chords view. */
  const choose = (f: ChordFavourite) => {
    if (!chordsView) return change({ root: f.root, typeId: f.typeId, inversion: f.inversion });
    const d = toDegreeChord(key, f.root, f.typeId);
    change({
      degree: d.degree,
      shift: d.shift,
      quality: d.quality,
      sevenths: d.seventh,
      inversion: f.inversion,
    });
  };

  const add = () => {
    silence();
    if (chordsView) {
      chordEdits.add(partFields(c), insertTick, length, `Add ${name}`);
      return;
    }
    noteEdits.insertChord(notes, length, c.mode === "chord" ? `Add ${name} chord` : `Add ${name} arpeggio`);
  };

  /** Chords view: drag a chord (as a degree of the key at the marker) into the chord lane. */
  const dragPart = (e: React.PointerEvent, f: ChordFavourite) => {
    const d = toDegreeChord(key, f.root, f.typeId);
    const part = { ...d, inversion: f.inversion, octave: c.octave };
    const spot = (x: number, y: number) => {
      const tick = dropTargets.chordPart?.at(x, y);
      if (tick == null) return null;
      return { tick, len: lengthAt(project, c.length, clip.startTick + tick) };
    };
    startDragOut(e, {
      label: degreeLabel(key, d),
      color: track.color,
      onStart: () => {
        silence();
        setChord({
          degree: d.degree,
          shift: d.shift,
          quality: d.quality,
          sevenths: d.seventh,
          inversion: f.inversion,
        });
      },
      onMove: (x, y) => {
        const s = spot(x, y);
        dropTargets.chordPart?.preview(s ? { id: "", ...part, startTick: s.tick, lengthTicks: s.len } : null);
      },
      onDrop: (x, y) => {
        dropTargets.chordPart?.preview(null);
        const s = spot(x, y);
        if (s) chordEdits.add(part, s.tick, s.len, `Add ${degreeLabel(keyAt(project, clip.startTick + s.tick), d)}`);
      },
      onCancel: () => dropTargets.chordPart?.preview(null),
    });
  };

  /** Drag a chord onto the grid: it lands where it's dropped, its root on the row under the pointer. */
  const drag = (e: React.PointerEvent, f: ChordFavourite) => {
    if (chordsView) return dragPart(e, f);
    const label = chordLabel(f);
    let last: { tick: number; octave: number } | null = null;
    const build = (x: number, y: number) => {
      const spot = dropTargets.chord?.at(x, y);
      if (!spot) return null;
      const octave = Math.max(0, Math.min(8, Math.floor(spot.pitch / 12) - 1));
      const len = lengthAt(project, c.length, clip.startTick + spot.tick);
      const settings = { ...c, ...f, octave };
      return {
        tick: spot.tick,
        octave,
        len,
        notes: chordNotes(settings, len, project.ppq, velocity).map((n) => ({
          ...n,
          startTick: n.startTick + spot.tick,
        })),
      };
    };
    startDragOut(e, {
      label,
      color: track.color,
      onStart: () => {
        silence();
        setChord({ root: f.root, typeId: f.typeId, inversion: f.inversion });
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
        const word = c.mode === "chord" ? "chord" : "arpeggio";
        noteEdits.insertChord(
          b.notes.map((n) => ({ ...n, startTick: n.startTick - b.tick })),
          b.len,
          `Add ${chordName(f.root, f.typeId)} ${word}`,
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

      <div className="card-section">
        <div className="card-label">Pinned for this song</div>
        {pinned.length ? (
          <div className="pinned-chords">
            {pinned.map((f) => (
              <button
                key={`${f.root}:${f.typeId}:${f.inversion}`}
                className={`chord-chip ${sameChord(f, current) ? "on" : ""}`}
                title={`${pinLabel(f)}${chordsView ? ` (${chordLabel(f)} here)` : ""}: tap to choose, double-tap to add at the marker, ${dragHint}. ${coarsePointer ? "Press and hold" : "Right-click"} to unpin.`}
                onPointerDown={(e) => drag(e, f)}
                onClick={() => choose(f)}
                onDoubleClick={add}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPinMenu({ f, at: { x: e.clientX, y: e.clientY } });
                }}
              >
                {pinLabel(f)}
              </button>
            ))}
          </div>
        ) : (
          <p className="card-note">Pin chords you use in this song with the star below to keep them here.</p>
        )}
      </div>

      {degrees.length > 0 && degreeKey && (
        <div className="card-section" title={`Chords in ${keyName(degreeKey)}. Click to choose, double-click to add, ${dragHint}`}>
          <div className="card-label">
            {chordsView ? (key ? `In ${keyName(key)} at the marker` : "No key chosen: notes shown in C major") : `In ${keyName(degreeKey)}`}
            <label className="inline-check" title="Use seventh chords for the key's chords">
              <input type="checkbox" checked={c.sevenths} onChange={(e) => (chordsView ? change({ sevenths: e.target.checked }) : setChord({ sevenths: e.target.checked }))} />
              7ths
            </label>
          </div>
          <div className="degrees">
            {degrees.map((d) => (
              <button
                key={d.degree}
                className={(chordsView ? c.degree === d.degree && !c.shift && c.quality === null : d.root === c.root && d.typeId === c.typeId) ? "on" : ""}
                title={chordName(d.root, d.typeId)}
                onPointerDown={(e) => drag(e, { root: d.root, typeId: d.typeId, inversion: 0 })}
                onClick={() =>
                  chordsView
                    ? change({
                        degree: d.degree,
                        shift: 0,
                        quality: null,
                        inversion: 0,
                      })
                    : change({ root: d.root, typeId: d.typeId, inversion: 0 })
                }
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
        {chordsView ? (
          <span className="card-controls">
            <select
              value={`${c.degree}:${c.shift}`}
              onChange={(e) => {
                const [degree, shift] = e.target.value.split(":").map(Number);
                change({ degree, shift });
              }}
              title="Scale degree: the notes come from the key where the chord is placed"
              aria-label="Scale degree"
            >
              {DEGREE_CHOICES.map(([d, s]) => (
                <option key={`${d}:${s}`} value={`${d}:${s}`}>
                  {degreeLabel(key, { degree: d, shift: s, quality: null, seventh: false })}
                </option>
              ))}
            </select>
            <select
              className="grow"
              value={c.quality ?? ""}
              onChange={(e) => change({ quality: e.target.value || null })}
              title="Chord type: From key uses the key's own chord on the degree"
              aria-label="Chord type"
            >
              <option value="">From key</option>
              {CHORD_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </span>
        ) : (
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
        )}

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
        <span className="chord-notes" title={chordsView ? `Notes in the chord: ${chordName(resolved.root, resolved.typeId)} at the marker` : "Notes in the chord"}>
          {pitches.map(pitchName).join(" ")}
        </span>
        <button
          className={`small pin ${isPinned ? "pinned" : ""}`}
          onClick={() => noteEdits.togglePinnedChord(current)}
          title={isPinned ? "Unpin this chord" : "Pin this chord to the top of the card, for this song"}
          aria-label={isPinned ? "Unpin chord" : "Pin chord"}
          aria-pressed={isPinned}
        >
          <StarIcon size={12} filled={isPinned} />
        </button>
        <button className="small" onClick={() => preview(notes)} title="Hear it" aria-label="Preview">
          <PlayIcon size={11} />
        </button>
        <button
          className="primary chord-add"
          onPointerDown={(e) => drag(e, current)}
          onClick={add}
          title={`Add at the dashed marker (the marker then moves past it, ready for the next chord), or ${dragHint}`}
        >
          Add {chordsView ? name : chordLabel(current)}
        </button>
      </div>
      {pinMenu && (
        <Popover at={pinMenu.at} onClose={() => setPinMenu(null)}>
          <Menu
            onClose={() => setPinMenu(null)}
            items={[
              {
                label: `Unpin ${chordLabel(pinMenu.f)}`,
                onSelect: () => noteEdits.togglePinnedChord(pinMenu.f),
              },
            ]}
          />
        </Popover>
      )}
    </div>
  );
}
