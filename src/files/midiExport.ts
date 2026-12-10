// Project → type-1 MIDI file: a conductor track (tempo, time signatures,
// key) and one track per audible project track (what you hear).

import { compileProject } from "../model/compile";
import { barToTick, bpmAt, meterAtBar, tickToBar } from "../model/time";
import type { MeterChange, Project, TempoChange } from "../model/types";
import { writeMidi, type MidiEvent } from "./smf";

/** A stretch of the song, in ticks; exported starting at tick 0. */
export interface ExportRange {
  startTick: number;
  endTick: number;
}

/** The song, or just `range` of it, as a type-1 MIDI file. */
export function exportMidi(project: Project, range?: ExportRange): Uint8Array {
  const src = range ? sliceMaps(project, range) : project;
  const model = compileProject(src);
  if (range) {
    const { startTick: a, endTick: b } = range;
    for (const t of model.tracks) {
      t.notes = t.notes
        .filter((n) => n.tick >= a && n.tick < b)
        .map((n) => ({ ...n, tick: n.tick - a, duration: Math.min(n.duration, b - n.tick) }));
    }
    model.endTick = b - a;
  }
  const anySolo = project.tracks.some((t) => t.solo);
  const audible = project.tracks.map((t) => !t.mute && (!anySolo || t.solo));

  const conductor: MidiEvent[] = [{ tick: 0, type: "trackName", text: project.name }];
  for (const p of model.tempoMap) conductor.push({ tick: p.tick, type: "tempo", microsPerQuarter: 60_000_000 / p.bpm });
  for (const m of src.meterMap) conductor.push({ tick: barToTick(src.ppq, src.meterMap, m.bar), type: "timeSignature", num: m.num, den: m.den });
  if (project.key && (project.key.scale === "major" || project.key.scale === "minor")) {
    const minor = project.key.scale === "minor";
    const majorRoot = minor ? (project.key.root + 3) % 12 : project.key.root;
    // Fifths from C, choosing the spelling with fewer accidentals.
    let sharps = (majorRoot * 7) % 12;
    if (sharps > 6) sharps -= 12;
    conductor.push({ tick: 0, type: "keySignature", sharps, minor });
  }
  conductor.push({ tick: model.endTick, type: "endOfTrack" });

  // Drum tracks share channel 10: its volume is the loudest drum track's,
  // the others are balanced by velocity (as the engine does).
  const drumVols = project.tracks.filter((t, i) => t.isDrum && audible[i]).map((t) => t.volume);
  const drumMax = Math.max(0, ...drumVols);
  let drumControlsWritten = false;

  const tracks: MidiEvent[][] = [conductor];
  project.tracks.forEach((track, i) => {
    if (!audible[i]) return;
    const compiled = model.tracks[i];
    const ch = compiled.channel;
    const events: MidiEvent[] = [{ tick: 0, type: "trackName", text: track.name }];
    let velScale = 1;
    const writeControls = !track.isDrum || !drumControlsWritten;
    if (track.isDrum) {
      velScale = drumMax > 0 ? track.volume / drumMax : 0;
      drumControlsWritten = true;
    }
    if (writeControls) {
      events.push({ tick: 0, type: "program", channel: ch, program: track.program });
      events.push({ tick: 0, type: "controller", channel: ch, controller: 7, value: Math.round((track.isDrum ? drumMax : track.volume) * 127) });
      events.push({ tick: 0, type: "controller", channel: ch, controller: 10, value: Math.round(((track.pan + 1) / 2) * 127) });
      // Drum tracks share channel 10's sends: the largest wins (as in the engine).
      const sends = track.isDrum ? project.tracks.filter((t, j) => t.isDrum && audible[j]) : [track];
      events.push({ tick: 0, type: "controller", channel: ch, controller: 91, value: Math.round(Math.max(...sends.map((t) => t.reverb)) * 127) });
      events.push({ tick: 0, type: "controller", channel: ch, controller: 93, value: Math.round(Math.max(...sends.map((t) => t.chorus)) * 127) });
    }
    for (const n of compiled.notes) {
      const velocity = Math.max(1, Math.min(127, Math.round(n.velocity * velScale)));
      events.push({ tick: n.tick, type: "noteOn", channel: ch, pitch: n.pitch, velocity });
      events.push({ tick: n.tick + n.duration, type: "noteOff", channel: ch, pitch: n.pitch, velocity: 64 });
    }
    events.push({ tick: model.endTick, type: "endOfTrack" });
    tracks.push(events);
  });

  return writeMidi({ format: 1, ppq: project.ppq, tracks });
}

/**
 * The project with its tempo and meter maps cut to start at `range.startTick`
 * (clips are left alone; the caller shifts the notes).
 */
function sliceMaps(project: Project, { startTick, endTick }: ExportRange): Project {
  const { ppq, meterMap, tempoMap } = project;
  const tempo: TempoChange[] = [{ tick: 0, bpm: bpmAt(tempoMap, startTick) }];
  for (const t of tempoMap) if (t.tick > startTick && t.tick < endTick) tempo.push({ tick: t.tick - startTick, bpm: t.bpm });
  const startBar = tickToBar(ppq, meterMap, startTick);
  const first = meterAtBar(meterMap, startBar);
  const meter: MeterChange[] = [{ bar: 0, num: first.num, den: first.den }];
  for (const m of meterMap) if (m.bar > startBar && barToTick(ppq, meterMap, m.bar) < endTick) meter.push({ ...m, bar: m.bar - startBar });
  return { ...project, tempoMap: tempo, meterMap: meter };
}

/**
 * One pass of a clip's loop on its own (its track's instrument, mixer and
 * effects; the tempo and time signature where the clip starts), so it can be
 * dropped into another app as a loop.
 */
export function exportLoopMidi(project: Project, clipId: string): Uint8Array | null {
  const clip = project.clips.find((c) => c.id === clipId);
  const pattern = clip && project.patterns[clip.patternId];
  const track = clip && project.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !pattern || !track || pattern.lengthTicks <= 0) return null;
  const meter = meterAtBar(project.meterMap, tickToBar(project.ppq, project.meterMap, clip.startTick));
  const solo: Project = {
    ...project,
    name: pattern.name,
    tempoMap: [{ tick: 0, bpm: bpmAt(project.tempoMap, clip.startTick) }],
    meterMap: [{ bar: 0, num: meter.num, den: meter.den }],
    tracks: [{ ...track, mute: false, solo: false }],
    clips: [{ ...clip, startTick: 0, lengthTicks: pattern.lengthTicks, offsetTicks: 0 }],
    patterns: { [pattern.id]: pattern },
    loopRegion: null,
  };
  return exportMidi(solo, { startTick: 0, endTick: pattern.lengthTicks });
}
