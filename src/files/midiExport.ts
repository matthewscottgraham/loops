// Project → type-1 MIDI file: a conductor track (tempo, time signatures,
// key) and one track per audible project track (what you hear).

import { barToTick, bpmAt, meterAtBar, tickToBar } from "../model/time";
import type { Project } from "../model/types";
import { exportModel, sliceMaps, type ExportRange } from "./exportModel";
import { writeMidi, type MidiEvent } from "./smf";

export type { ExportRange } from "./exportModel";

/** The song, or just `range` of it, as a type-1 MIDI file. */
export function exportMidi(project: Project, range?: ExportRange): Uint8Array {
  const src = range ? sliceMaps(project, range) : project;
  const model = exportModel(project, range);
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
    for (const c of compiled.controls ?? []) events.push({ tick: c.tick, type: "controller", channel: ch, controller: c.controller, value: c.value });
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
