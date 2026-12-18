// Flattens a Project (patterns + clips) into the engine's PlaybackModel.

import type { MeterPoint, MixerModel, PlaybackModel, PlaybackNote, PlaybackTrack, SectionSpan } from "../engine/types";
import { barToTick, bpmAt, meterAtBar, normalizeMeterMap, normalizeTempoMap, tickToBar } from "./time";
import { MAX_BUSES, type Clip, type Pattern, type Project, type Track } from "./types";
import type { SongKeys } from "./keys";
import { loopKeyAt, patternNotes } from "./chordParts";
import { drumVelocity, masterControls, trackControls } from "./automation";

export const DRUM_CHANNEL = 9;

/** MIDI channel per track: drums share channel 10 (index 9), others fill 0-15 skipping 9. */
export function assignChannels(tracks: Track[]): Map<string, number> {
  const out = new Map<string, number>();
  let next = 0;
  for (const t of tracks) {
    if (t.isDrum) {
      out.set(t.id, DRUM_CHANNEL);
      continue;
    }
    if (next === DRUM_CHANNEL) next++;
    out.set(t.id, next % 16);
    next++;
  }
  return out;
}

/**
 * Notes a clip plays, in absolute song ticks (the chord part in the key where
 * each pass plays), moved by the clip's transpose unless it's on a drum track.
 * Muted clips still have notes: callers that play the song skip them.
 */
export function clipNotes(clip: Clip, pattern: Pattern, keys: SongKeys, isDrum = false): PlaybackNote[] {
  const out: PlaybackNote[] = [];
  const shift = isDrum ? 0 : (clip.transpose ?? 0);
  const L = pattern.lengthTicks;
  if (L <= 0 || clip.lengthTicks <= 0) return out;
  const clipEnd = clip.startTick + clip.lengthTicks;
  const offset = ((clip.offsetTicks % L) + L) % L;
  for (let repStart = clip.startTick - offset; repStart < clipEnd; repStart += L) {
    for (const n of patternNotes(pattern, loopKeyAt(keys, repStart), isDrum)) {
      if (n.startTick < 0 || n.startTick >= L) continue;
      const tick = repStart + n.startTick;
      if (tick < clip.startTick || tick >= clipEnd) continue;
      const duration = Math.min(n.durationTicks, clipEnd - tick);
      const pitch = n.pitch + shift;
      if (duration <= 0 || pitch < 0 || pitch > 127) continue;
      out.push({ tick, duration, pitch, velocity: n.velocity });
    }
  }
  return out;
}

/** The time signatures with their bars as ticks, for the metronome. */
export function compileMeters(project: Project): MeterPoint[] {
  return normalizeMeterMap(project.meterMap).map((m) => ({ tick: barToTick(project.ppq, project.meterMap, m.bar), num: m.num, den: m.den }));
}

/** End of the last clip, rounded up to a whole bar. */
export function songEndTick(project: Project): number {
  const last = project.clips.reduce((m, c) => Math.max(m, c.startTick + c.lengthTicks), 0);
  if (last === 0) return 0;
  const bar = tickToBar(project.ppq, project.meterMap, last - 1);
  return barToTick(project.ppq, project.meterMap, bar + 1);
}

/**
 * The sections up to the song's end, each with where it goes when it ends:
 * its own start to loop, another section's start, or nowhere (carry on).
 */
export function compileSections(project: Project, endTick = songEndTick(project)): SectionSpan[] {
  const starts = new Map(project.sections.map((s) => [s.id, s.tick]));
  const out: SectionSpan[] = [];
  project.sections.forEach((s, i) => {
    const end = Math.min(project.sections[i + 1]?.tick ?? endTick, endTick);
    if (end <= s.tick) return;
    const target = s.end?.kind === "loop" ? s.tick : s.end?.kind === "goTo" ? starts.get(s.end.sectionId) : undefined;
    out.push({ start: s.tick, end, ...(target !== undefined && target < endTick ? { next: target } : {}) });
  });
  return out;
}

/** Each bus's number for the engine (from 1), by id. */
const busNumbers = (project: Project) => new Map((project.buses ?? []).slice(0, MAX_BUSES).map((b, i) => [b.id, i + 1]));

export function compileProject(project: Project): PlaybackModel {
  const channels = assignChannels(project.tracks);
  const buses = busNumbers(project);
  const endTick = songEndTick(project);
  const tracks: PlaybackTrack[] = project.tracks.map((t) => {
    let notes = project.clips
      .filter((c) => c.trackId === t.id && !c.muted && project.patterns[c.patternId])
      .flatMap((c) => clipNotes(c, project.patterns[c.patternId], project, t.isDrum));
    // Drums share channel 10, so their volume lane scales each hit instead of a CC.
    if (t.isDrum && t.automation?.volume?.length) notes = notes.map((n) => ({ ...n, velocity: drumVelocity(t, n.tick, n.velocity) }));
    const controls = trackControls(t, Math.max(endTick, project.loopRegion?.endTick ?? 0), project.ppq);
    return {
      channel: channels.get(t.id)!,
      program: t.program,
      volume: t.volume,
      pan: t.pan,
      mute: t.mute,
      solo: t.solo,
      reverb: t.reverb,
      chorus: t.chorus,
      notes,
      ...(controls.length ? { controls } : {}),
      ...(t.busId && buses.has(t.busId) ? { bus: buses.get(t.busId)! } : {}),
    };
  });
  const lr = project.loopRegion;
  const laneEnd = Math.max(endTick, lr?.endTick ?? 0);
  const master = masterControls(project.master, laneEnd, project.ppq);
  const busModels = (project.buses ?? []).slice(0, MAX_BUSES).map((b) => {
    const controls = masterControls(b, laneEnd, project.ppq);
    return { volume: b.volume, ...(controls.length ? { controls } : {}), ...(b.echo ? { echo: { ...b.echo } } : {}) };
  });
  return {
    ppq: project.ppq,
    tempoMap: normalizeTempoMap(project.tempoMap),
    meterMap: compileMeters(project),
    loopRegion: lr && lr.enabled && lr.endTick > lr.startTick ? { startTick: lr.startTick, endTick: lr.endTick } : null,
    endTick,
    masterVolume: project.master.volume,
    tracks,
    ...(master.length ? { masterControls: master } : {}),
    ...(project.master.echo ? { echo: { ...project.master.echo } } : {}),
    ...(busModels.length ? { buses: busModels } : {}),
    ...(project.sections.length ? { sections: compileSections(project, endTick) } : {}),
  };
}

export function compileMixer(project: Project): MixerModel {
  return {
    masterVolume: project.master.volume,
    tracks: project.tracks.map(({ volume, pan, mute, solo, reverb, chorus }) => ({ volume, pan, mute, solo, reverb, chorus })),
    ...(project.buses?.length ? { buses: project.buses.slice(0, MAX_BUSES).map((b) => b.volume) } : {}),
  };
}

/**
 * True when `next` differs from `prev` only in mixer values (track volume,
 * pan, mute, solo, master volume) or in things the engine ignores (names, colours),
 * so a cheap `set_mixer` is enough.
 */
export function isMixerOnlyChange(prev: Project, next: Project): boolean {
  if (
    prev.ppq !== next.ppq ||
    prev.clips !== next.clips ||
    prev.patterns !== next.patterns ||
    prev.tempoMap !== next.tempoMap ||
    prev.meterMap !== next.meterMap ||
    prev.loopRegion !== next.loopRegion ||
    prev.sections !== next.sections ||
    prev.paramMappings !== next.paramMappings ||
    prev.master.automation !== next.master.automation ||
    prev.master.echo !== next.master.echo ||
    prev.tracks.length !== next.tracks.length ||
    (prev.buses?.length ?? 0) !== (next.buses?.length ?? 0)
  ) {
    return false;
  }
  // A bus's volume is a mixer value; its lanes and echo aren't.
  const busesSame = (prev.buses ?? []).every((a, i) => {
    const b = next.buses![i];
    return a.id === b.id && a.automation === b.automation && a.echo === b.echo;
  });
  return (
    busesSame &&
    prev.tracks.every((a, i) => {
      const b = next.tracks[i];
      return a.id === b.id && a.program === b.program && a.isDrum === b.isDrum && a.automation === b.automation && a.busId === b.busId;
    })
  );
}

/**
 * One pass of a clip's loop on its own, looping forever at the tempo where
 * the clip starts: what the piano roll's audition plays.
 */
export function compileAudition(project: Project, clipId: string): PlaybackModel | null {
  const clip = project.clips.find((c) => c.id === clipId);
  const pattern = clip && project.patterns[clip.patternId];
  const track = clip && project.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !pattern || !track || pattern.lengthTicks <= 0) return null;
  const L = pattern.lengthTicks;
  // One pass from the clip's start (in the key there), moved to 0.
  const notes = clipNotes({ ...clip, lengthTicks: L, offsetTicks: 0 }, pattern, project, track.isDrum).map((n) => ({ ...n, tick: n.tick - clip.startTick }));
  return {
    ppq: project.ppq,
    tempoMap: [{ tick: 0, bpm: bpmAt(project.tempoMap, clip.startTick) }],
    meterMap: [{ tick: 0, ...meterAtBar(project.meterMap, tickToBar(project.ppq, project.meterMap, clip.startTick)) }],
    loopRegion: { startTick: 0, endTick: L },
    endTick: L,
    masterVolume: project.master.volume,
    tracks: [
      {
        channel: assignChannels(project.tracks).get(track.id)!,
        program: track.program,
        volume: track.volume,
        pan: track.pan,
        mute: false,
        solo: false,
        reverb: track.reverb,
        chorus: track.chorus,
        notes,
      },
    ],
  };
}
