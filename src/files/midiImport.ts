// MIDI file → Project. Each source track (split by channel where a track
// uses several) becomes a project track with one long clip, which the
// extract-loop tool can then cut loops from.

import { MAX_MELODIC_TRACKS, TRACK_COLORS } from "../model/actions";
import { DRUM_CHANNEL } from "../model/compile";
import { GM_PROGRAMS } from "../model/gm";
import { barTicksFor, barToTick, meterAtBar, normalizeMeterMap, normalizeTempoMap, tickToBar } from "../model/time";
import { PPQ, newId, type MeterChange, type Note, type Project, type TempoChange, type Track } from "../model/types";
import { emptyProject } from "./projectFile";
import { readMidi, type MidiEvent } from "./smf";

export interface ImportResult {
  project: Project;
  /** Things that couldn't be brought over, for telling the user. */
  warnings: string[];
}

const VALID_DENS = [1, 2, 4, 8, 16, 32];

interface Group {
  trackIndex: number;
  channel: number;
  name: string;
  program: number | null;
  volume: number | null;
  pan: number | null;
  notes: Omit<Note, "id">[];
}

export function importMidi(bytes: Uint8Array, name: string): ImportResult {
  const file = readMidi(bytes);
  const warnings: string[] = [];
  const scale = PPQ / file.ppq;
  const t = (tick: number) => Math.round(tick * scale);
  const all = file.tracks.flatMap((events, trackIndex) => events.map((e) => ({ e, trackIndex })));

  // Conductor data can live in any track.
  const tempoMap = conductorTempo(all.map((x) => x.e), t);
  const { meterMap, skipped } = conductorMeter(all.map((x) => x.e), t);
  if (skipped) warnings.push(`${skipped} time signature change${skipped > 1 ? "s were" : " was"} unusual and left out.`);
  const keyEvent = all.map((x) => x.e).find((e) => e.type === "keySignature");

  // Notes and controls, grouped by source track and channel.
  const groups = new Map<string, Group>();
  file.tracks.forEach((events, trackIndex) => {
    const nameEvent = events.find((e) => e.type === "trackName");
    const trackName = nameEvent?.type === "trackName" ? nameEvent.text : "";
    const open = new Map<string, { tick: number; velocity: number }[]>();
    const lastTick = events.reduce((m, e) => Math.max(m, e.tick), 0);
    const group = (channel: number) => {
      const id = `${trackIndex}:${channel}`;
      let g = groups.get(id);
      if (!g) {
        g = { trackIndex, channel, name: trackName, program: null, volume: null, pan: null, notes: [] };
        groups.set(id, g);
      }
      return g;
    };
    const close = (channel: number, pitch: number, tick: number) => {
      const stack = open.get(`${channel}:${pitch}`);
      const on = stack?.shift();
      if (!on) return;
      group(channel).notes.push({ pitch, startTick: t(on.tick), durationTicks: Math.max(1, t(tick) - t(on.tick)), velocity: on.velocity });
    };
    for (const e of events) {
      switch (e.type) {
        case "noteOn": {
          const k = `${e.channel}:${e.pitch}`;
          open.set(k, [...(open.get(k) ?? []), { tick: e.tick, velocity: e.velocity }]);
          group(e.channel);
          break;
        }
        case "noteOff":
          close(e.channel, e.pitch, e.tick);
          break;
        case "program": {
          const g = group(e.channel);
          if (g.program === null) g.program = e.program;
          break;
        }
        case "controller": {
          const g = group(e.channel);
          if (e.controller === 7 && g.volume === null) g.volume = e.value / 127;
          if (e.controller === 10 && g.pan === null) g.pan = Math.max(-1, Math.min(1, (e.value - 64) / (e.value < 64 ? 64 : 63)));
          break;
        }
      }
    }
    // Notes never switched off end with the track (or after a beat).
    for (const [k, stack] of open) {
      const [channel, pitch] = k.split(":").map(Number);
      for (const on of stack) {
        group(channel).notes.push({ pitch, startTick: t(on.tick), durationTicks: Math.max(t(lastTick) - t(on.tick), PPQ), velocity: on.velocity });
      }
    }
  });

  let used = [...groups.values()].filter((g) => g.notes.length > 0);
  // Name tracks split from one source track by channel.
  const perTrack = new Map<number, number>();
  for (const g of used) perTrack.set(g.trackIndex, (perTrack.get(g.trackIndex) ?? 0) + 1);
  const melodic = used.filter((g) => g.channel !== DRUM_CHANNEL);
  if (melodic.length > MAX_MELODIC_TRACKS) {
    const dropped = melodic.slice(MAX_MELODIC_TRACKS);
    warnings.push(
      `Only ${MAX_MELODIC_TRACKS} instrument tracks fit; ${dropped.length} track${dropped.length > 1 ? "s were" : " was"} left out (${dropped.map((g) => g.name || `channel ${g.channel + 1}`).join(", ")}).`,
    );
    const drop = new Set(dropped);
    used = used.filter((g) => !drop.has(g));
  }

  const project = emptyProject(name);
  project.tempoMap = tempoMap;
  project.meterMap = meterMap;
  if (keyEvent?.type === "keySignature") {
    const major = (((keyEvent.sharps * 7) % 12) + 12) % 12;
    project.key = keyEvent.minor ? { root: (major + 9) % 12, scale: "minor" } : { root: major, scale: "major" };
  }

  const lastEnd = used.reduce((m, g) => Math.max(m, ...g.notes.map((n) => n.startTick + n.durationTicks)), 0);
  const endTick = lastEnd > 0 ? barToTick(PPQ, meterMap, tickToBar(PPQ, meterMap, lastEnd - 1) + 1) : 0;

  const names = new Set<string>();
  used.forEach((g, i) => {
    const isDrum = g.channel === DRUM_CHANNEL;
    let base = g.name || (isDrum ? "Drums" : GM_PROGRAMS[g.program ?? 0]);
    if ((perTrack.get(g.trackIndex) ?? 0) > 1 && g.name) base = `${g.name} (ch ${g.channel + 1})`;
    let trackName = base.slice(0, 40);
    for (let n = 2; names.has(trackName); n++) trackName = `${base.slice(0, 36)} ${n}`;
    names.add(trackName);
    const track: Track = {
      id: newId("trk"),
      name: trackName,
      color: TRACK_COLORS[i % TRACK_COLORS.length],
      program: g.program ?? 0,
      isDrum,
      volume: g.volume ?? 0.8,
      pan: g.pan ?? 0,
      mute: false,
      solo: false,
    };
    project.tracks.push(track);
    const patId = newId("pat");
    project.patterns[patId] = {
      id: patId,
      name: trackName,
      lengthTicks: endTick,
      notes: g.notes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch).map((n) => ({ ...n, id: newId("n") })),
    };
    project.clips.push({ id: newId("clip"), trackId: track.id, patternId: patId, startTick: 0, lengthTicks: endTick, offsetTicks: 0 });
  });

  if (!used.length) warnings.push("The file has no notes.");
  return { project, warnings };
}

function conductorTempo(events: MidiEvent[], t: (tick: number) => number): TempoChange[] {
  const byTick = new Map<number, number>();
  for (const e of events.filter((e) => e.type === "tempo").sort((a, b) => a.tick - b.tick)) {
    if (e.type !== "tempo") continue;
    const bpm = Math.round((60_000_000 / e.microsPerQuarter) * 100) / 100;
    byTick.set(t(e.tick), Math.min(400, Math.max(10, bpm)));
  }
  const map = [...byTick].map(([tick, bpm]) => ({ tick, bpm }));
  // Drop changes that don't change anything.
  const out = map.filter((p, i) => i === 0 || p.bpm !== map[i - 1].bpm);
  return normalizeTempoMap(out.length ? out : [{ tick: 0, bpm: 120 }]);
}

/** Time signatures land on bar lines; a change in mid-bar takes effect at the next bar. */
function conductorMeter(events: MidiEvent[], t: (tick: number) => number): { meterMap: MeterChange[]; skipped: number } {
  const sigs = events.filter((e) => e.type === "timeSignature").sort((a, b) => a.tick - b.tick);
  let map: MeterChange[] = [{ bar: 0, num: 4, den: 4 }];
  let skipped = 0;
  for (const e of sigs) {
    if (e.type !== "timeSignature") continue;
    if (e.num < 1 || e.num > 32 || !VALID_DENS.includes(e.den)) {
      skipped++;
      continue;
    }
    const tick = t(e.tick);
    const bar = tickToBar(PPQ, map, tick);
    const onLine = barToTick(PPQ, map, bar) === tick;
    const at = onLine ? bar : bar + 1;
    map = normalizeMeterMap([...map.filter((m) => m.bar < at), { bar: at, num: e.num, den: e.den }]);
  }
  // Drop repeats of the meter already in effect.
  const out = map.filter((m, i) => {
    if (i === 0) return true;
    const prev = meterAtBar(map, m.bar - 1);
    return barTicksFor(PPQ, prev) !== barTicksFor(PPQ, m) || prev.num !== m.num || prev.den !== m.den;
  });
  return { meterMap: out, skipped };
}
