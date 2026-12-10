// Project → type-1 MIDI file: a conductor track (tempo, time signatures,
// key) and one track per audible project track (what you hear).

import { compileProject } from "../model/compile";
import { barToTick } from "../model/time";
import type { Project } from "../model/types";
import { writeMidi, type MidiEvent } from "./smf";

export function exportMidi(project: Project): Uint8Array {
  const model = compileProject(project);
  const anySolo = project.tracks.some((t) => t.solo);
  const audible = project.tracks.map((t) => !t.mute && (!anySolo || t.solo));

  const conductor: MidiEvent[] = [{ tick: 0, type: "trackName", text: project.name }];
  for (const p of model.tempoMap) conductor.push({ tick: p.tick, type: "tempo", microsPerQuarter: 60_000_000 / p.bpm });
  for (const m of project.meterMap) conductor.push({ tick: barToTick(project.ppq, project.meterMap, m.bar), type: "timeSignature", num: m.num, den: m.den });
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
