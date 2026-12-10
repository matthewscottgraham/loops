// TuxGuitar song → Project: one track and one long clip per TG track.
// Pitch = string tuning + fret (+ the track's transposition, except drums).
// Tied notes lengthen the note they continue. Effects are left out.

import { normalizeMeterMap, normalizeTempoMap } from "../model/time";
import { PPQ, type MeterChange, type Note, type Project, type TempoChange } from "../model/types";
import { buildImportedProject, panFrom7bit, type ImportedTrack, type ImportResult } from "./importCommon";
import { readTg, TG_QUARTER, type TgSong, type TgTrack } from "./tuxguitar";

const PERCUSSION_CHANNEL = 9;
const VALID_DENS = [1, 2, 4, 8, 16, 32];

export function importTuxGuitar(bytes: Uint8Array, name: string): ImportResult {
  return tgToProject(readTg(bytes), name);
}

export function tgToProject(song: TgSong, name: string): ImportResult {
  const warnings: string[] = [];
  const t = (tick: number) => Math.round((tick * PPQ) / TG_QUARTER);

  const tempoMap: TempoChange[] = [];
  const meterMap: MeterChange[] = [];
  let skippedMeters = 0;
  song.headers.forEach((h, bar) => {
    const prevTempo = tempoMap[tempoMap.length - 1];
    const bpm = Math.min(400, Math.max(10, h.tempo));
    if (!prevTempo || prevTempo.bpm !== bpm) tempoMap.push({ tick: t(h.start), bpm });
    if (!VALID_DENS.includes(h.den) || h.num < 1 || h.num > 32) {
      skippedMeters++;
      return;
    }
    const prev = meterMap[meterMap.length - 1];
    if (!prev || prev.num !== h.num || prev.den !== h.den) meterMap.push({ bar, num: h.num, den: h.den });
  });
  if (skippedMeters) warnings.push("Some unusual time signatures were left out; those bars keep the previous one.");
  if (song.headers.some((h) => h.repeatClose > 0 || h.repeatAlternative > 0)) {
    warnings.push("The song has repeat signs. Repeated sections appear once, as written, rather than played out.");
  }

  const key = keyFromTg(song.tracks.find((tr) => tr.channel !== PERCUSSION_CHANNEL)?.measures[0]?.keySignature ?? 0);
  const tracks: ImportedTrack[] = song.tracks.map((tr) => ({
    name: tr.name,
    isDrum: tr.channel === PERCUSSION_CHANNEL,
    program: tr.channel === PERCUSSION_CHANNEL ? 0 : Math.max(0, Math.min(127, tr.program)),
    volume: Math.max(0, Math.min(127, tr.volume)) / 127,
    pan: panFrom7bit(Math.max(0, Math.min(127, tr.balance))),
    reverb: Math.max(0, Math.min(127, tr.reverb)) / 127,
    chorus: Math.max(0, Math.min(127, tr.chorus)) / 127,
    mute: tr.mute,
    solo: tr.solo,
    notes: trackNotes(tr, t),
  }));

  // Clips cover the whole song, empty bars at the end included.
  const endTick = song.headers.reduce((m, h) => Math.max(m, t(h.start + h.length)), 0);
  return buildImportedProject(
    { name, tempoMap: normalizeTempoMap(tempoMap), meterMap: normalizeMeterMap(meterMap), key, endTick },
    tracks,
    warnings,
  );
}

function trackNotes(tr: TgTrack, t: (tick: number) => number): Omit<Note, "id">[] {
  const isDrum = tr.channel === PERCUSSION_CHANNEL;
  const notes: Omit<Note, "id">[] = [];
  // The last note sounded on each string, which a tied note continues.
  const lastOnString = new Map<number, Omit<Note, "id">>();
  for (const m of tr.measures) {
    for (const beat of m.beats) {
      const start = t(beat.start);
      const end = t(beat.start + beat.duration);
      for (const n of beat.notes) {
        const prev = lastOnString.get(n.string);
        if (n.tied && prev) {
          prev.durationTicks = Math.max(prev.durationTicks, end - prev.startTick);
          continue;
        }
        const tuning = tr.strings[n.string - 1] ?? 0;
        const pitch = tuning + n.value + (isDrum ? 0 : tr.offset);
        if (pitch < 0 || pitch > 127) continue;
        const note = { pitch, startTick: start, durationTicks: Math.max(1, end - start), velocity: Math.max(1, Math.min(127, n.velocity)) };
        notes.push(note);
        lastOnString.set(n.string, note);
      }
    }
  }
  return notes;
}

/** TuxGuitar key signatures: 0 = C, 1-7 = that many sharps, 8-14 = 1-7 flats (major keys). */
function keyFromTg(k: number): Project["key"] {
  if (k <= 0 || k > 14) return null;
  const fifths = k <= 7 ? k : -(k - 7);
  return { root: (((fifths * 7) % 12) + 12) % 12, scale: "major" };
}
