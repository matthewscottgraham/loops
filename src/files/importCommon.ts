// Used by the MIDI importer: turns a list of source tracks
// into a project with one track and one long clip each.

import { MAX_MELODIC_TRACKS, TRACK_COLORS } from "../model/actions";
import { barToTick, tickToBar } from "../model/time";
import { DEFAULT_REVERB, PPQ, newId, type MeterChange, type Note, type Project, type TempoChange, type Track } from "../model/types";
import { emptyProject } from "./projectFile";
import { t, tn } from "../i18n";

export interface ImportResult {
  project: Project;
  /** Things that couldn't be brought over, for telling the user. */
  warnings: string[];
}

export interface ImportedTrack {
  name: string;
  isDrum: boolean;
  program: number;
  volume: number;
  pan: number;
  mute?: boolean;
  solo?: boolean;
  /** Effect sends, 0-1; the default reverb when the file doesn't say. */
  reverb?: number;
  chorus?: number;
  /** Automation lanes, absolute ticks at PPQ 960. */
  automation?: Track["automation"];
  /** Absolute ticks at PPQ 960. */
  notes: Omit<Note, "id">[];
}

export interface ImportedSong {
  name: string;
  tempoMap: TempoChange[];
  meterMap: MeterChange[];
  key: Project["key"];
  /** Length of the clips; defaults to the end of the last bar with notes. */
  endTick?: number;
}

export function buildImportedProject(song: ImportedSong, sources: ImportedTrack[], warnings: string[] = []): ImportResult {
  let used = sources.filter((t) => t.notes.length > 0);
  const melodic = used.filter((t) => !t.isDrum);
  if (melodic.length > MAX_MELODIC_TRACKS) {
    const dropped = melodic.slice(MAX_MELODIC_TRACKS);
    warnings.push(
      tn("Only {max} instrument tracks fit; {n} track was left out ({names}).", "Only {max} instrument tracks fit; {n} tracks were left out ({names}).", dropped.length, { max: MAX_MELODIC_TRACKS, names: dropped.map((d) => d.name).join(", ") }),
    );
    const drop = new Set(dropped);
    used = used.filter((t) => !drop.has(t));
  }

  const project = emptyProject(song.name);
  project.tempoMap = song.tempoMap;
  project.meterMap = song.meterMap;
  project.key = song.key;

  const lastEnd = used.reduce((m, t) => Math.max(m, ...t.notes.map((n) => n.startTick + n.durationTicks)), 0);
  const endTick = song.endTick ?? (lastEnd > 0 ? barToTick(PPQ, song.meterMap, tickToBar(PPQ, song.meterMap, lastEnd - 1) + 1) : 0);

  const names = new Set<string>();
  used.forEach((src, i) => {
    const base = src.name.trim() || (src.isDrum ? t("Drums") : t("Track {n}", { n: i + 1 }));
    let name = base.slice(0, 40);
    for (let n = 2; names.has(name); n++) name = `${base.slice(0, 36)} ${n}`;
    names.add(name);
    const trackId = newId("trk");
    project.tracks.push({
      id: trackId,
      name,
      color: TRACK_COLORS[i % TRACK_COLORS.length],
      program: src.program,
      isDrum: src.isDrum,
      volume: src.volume,
      pan: src.pan,
      mute: !!src.mute,
      solo: !!src.solo,
      reverb: src.reverb ?? DEFAULT_REVERB,
      chorus: src.chorus ?? 0,
      ...(src.automation ? { automation: src.automation } : {}),
    });
    const patId = newId("pat");
    project.patterns[patId] = {
      id: patId,
      name,
      lengthTicks: endTick,
      notes: [...src.notes].sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch).map((n) => ({ ...n, id: newId("n") })),
    };
    project.clips.push({ id: newId("clip"), trackId, patternId: patId, startTick: 0, lengthTicks: endTick, offsetTicks: 0 });
  });

  if (!used.length) warnings.push(t("The file has no notes."));
  return { project, warnings };
}

/** MIDI-style 0-127 pan to -1..1, with 64 exactly centre. */
export const panFrom7bit = (v: number) => Math.max(-1, Math.min(1, (v - 64) / (v < 64 ? 64 : 63)));
