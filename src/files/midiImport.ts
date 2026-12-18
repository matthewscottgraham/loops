// MIDI file → Project. Each source track (split by channel where a track
// uses several) becomes a project track with one long clip, which the
// extract-loop tool can then cut loops from.

import { DRUM_CHANNEL } from "../model/compile";
import { GM_PROGRAMS } from "../model/gm";
import { barTicksFor, barToTick, meterAtBar, normalizeMeterMap, normalizeTempoMap, tickToBar } from "../model/time";
import { autoLabel } from "../model/automation";
import { PPQ, type AutoParam, type MeterChange, type Note, type Project, type TempoChange } from "../model/types";

export type { ImportResult };
import { buildImportedProject, type ImportedTrack, type ImportResult } from "./importCommon";
import { mixFromControls, type ControlEvent } from "./importAutomation";
import { readMidi, type MidiEvent } from "./smf";
import { t, tn } from "../i18n";


const VALID_DENS = [1, 2, 4, 8, 16, 32];
/** Controllers the importer reads: modulation, volume, pan, expression, reverb, chorus. */
const MIXER_CCS = new Set([1, 7, 10, 11, 91, 93]);
/** Lanes by name, as in "pan and reverb". */
const list = (params: AutoParam[]) => {
  const xs = params.map((p) => autoLabel(p).toLowerCase());
  return xs.length > 1 ? t("{list} and {last}", { list: xs.slice(0, -1).join(", "), last: xs[xs.length - 1] }) : xs[0];
};

interface Group {
  trackIndex: number;
  channel: number;
  name: string;
  program: number | null;
  /** Controller changes (all of them; importAutomation decides what they become). */
  controls: ControlEvent[];
  notes: Omit<Note, "id">[];
}

export function importMidi(bytes: Uint8Array, name: string): ImportResult {
  const file = readMidi(bytes);
  const warnings: string[] = [];
  const scale = PPQ / file.ppq;
  const scaled = (tick: number) => Math.round(tick * scale);
  const all = file.tracks.flatMap((events, trackIndex) => events.map((e) => ({ e, trackIndex })));

  // Conductor data can live in any track.
  const tempoMap = conductorTempo(all.map((x) => x.e), scaled);
  const { meterMap, skipped } = conductorMeter(all.map((x) => x.e), scaled);
  if (skipped) warnings.push(tn("{n} time signature change was unusual and left out.", "{n} time signature changes were unusual and left out.", skipped));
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
        g = { trackIndex, channel, name: trackName, program: null, controls: [], notes: [] };
        groups.set(id, g);
      }
      return g;
    };
    const close = (channel: number, pitch: number, tick: number) => {
      const stack = open.get(`${channel}:${pitch}`);
      const on = stack?.shift();
      if (!on) return;
      group(channel).notes.push({ pitch, startTick: scaled(on.tick), durationTicks: Math.max(1, scaled(tick) - scaled(on.tick)), velocity: on.velocity });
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
          if (MIXER_CCS.has(e.controller)) group(e.channel).controls.push({ tick: scaled(e.tick), controller: e.controller, value: e.value });
          break;
        }
      }
    }
    // Notes never switched off end with the track (or after a beat).
    for (const [k, stack] of open) {
      const [channel, pitch] = k.split(":").map(Number);
      for (const on of stack) {
        group(channel).notes.push({ pitch, startTick: scaled(on.tick), durationTicks: Math.max(scaled(lastTick) - scaled(on.tick), PPQ), velocity: on.velocity });
      }
    }
  });

  const used = [...groups.values()].filter((g) => g.notes.length > 0);
  // Some files keep a channel's controllers (and program) on a track of their
  // own: hand them to the tracks that play that channel.
  for (const g of groups.values()) {
    if (g.notes.length) continue;
    for (const to of used.filter((u) => u.channel === g.channel)) {
      to.controls.push(...g.controls);
      if (to.program === null) to.program = g.program;
    }
  }
  // Name tracks split from one source track by channel.
  const perTrack = new Map<number, number>();
  for (const g of used) perTrack.set(g.trackIndex, (perTrack.get(g.trackIndex) ?? 0) + 1);
  let key: Project["key"] = null;
  if (keyEvent?.type === "keySignature") {
    const major = (((keyEvent.sharps * 7) % 12) + 12) % 12;
    key = keyEvent.minor ? { root: (major + 9) % 12, scale: "minor" } : { root: major, scale: "major" };
  }
  const tracks: ImportedTrack[] = used.map((g) => {
    const isDrum = g.channel === DRUM_CHANNEL;
    let trackName = g.name || (isDrum ? t("Drums") : GM_PROGRAMS[g.program ?? 0]);
    if ((perTrack.get(g.trackIndex) ?? 0) > 1 && g.name) trackName = t("{name} (ch {n})", { name: g.name, n: g.channel + 1 });
    if (!g.name && !isDrum && g.program === null) trackName = t("Channel {n}", { n: g.channel + 1 });
    const { drumLosses, dropped, ...mix } = mixFromControls(g.controls, isDrum);
    if (drumLosses.length) warnings.push(t("{track}: drum tracks share one channel, so changing {params} can't be followed; the first value is used.", { track: trackName, params: list(drumLosses) }));
    if (dropped.length) warnings.push(t("{track}: {params} changed too often to keep as automation.", { track: trackName, params: list(dropped) }));
    return { name: trackName, isDrum, program: g.program ?? 0, ...mix, notes: g.notes };
  });
  return buildImportedProject({ name, tempoMap, meterMap, key }, tracks, warnings);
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
