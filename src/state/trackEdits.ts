// Track edits bound to the project store, used by the track headers and their menus.

import {
  addTrack,
  canAddMelodic,
  duplicateTrack,
  MAX_MELODIC_TRACKS,
  moveTrack,
  removeTrack,
  renameTrack,
  setTrackColor,
  setTrackInstrument,
  setTrackProgram,
  updateTrack,
  type TrackMixPatch,
} from "../model/actions";
import { importFromProject, type ImportOutcome } from "../model/importProject";
import { newId, type Track } from "../model/types";
import { editSong, useSongs } from "./songs";
import { useProject } from "./project";
import { selectTrack, useView } from "./view";

const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);

export const DEFAULT_VOLUME = 0.8;

export const trackEdits = {
  mix(track: Track, label: string, patch: TrackMixPatch, coalesce?: string) {
    edit(label, (d) => updateTrack(d, track.id, patch), coalesce ? { coalesceKey: `${coalesce}:${track.id}` } : undefined);
  },
  toggleMute: (t: Track) => trackEdits.mix(t, t.mute ? "Unmute" : "Mute", { mute: !t.mute }),
  toggleSolo: (t: Track) => trackEdits.mix(t, t.solo ? "Unsolo" : "Solo", { solo: !t.solo }),
  volume: (t: Track, v: number) => trackEdits.mix(t, "Track volume", { volume: v }, "vol"),
  pan: (t: Track, v: number) => trackEdits.mix(t, "Track pan", { pan: v }, "pan"),
  reverb: (t: Track, v: number) => trackEdits.mix(t, "Track reverb", { reverb: v }, "reverb"),
  chorus: (t: Track, v: number) => trackEdits.mix(t, "Track chorus", { chorus: v }, "chorus"),

  rename: (t: Track, name: string) => edit("Rename track", (d) => renameTrack(d, t.id, name)),
  setProgram: (t: Track, program: number) => edit("Change instrument", (d) => setTrackProgram(d, t.id, program)),
  /** Kit or program in one undo step, switching between drum and instrument track if the kind differs. */
  setInstrument: (t: Track, isDrum: boolean, program: number) =>
    edit(t.isDrum === isDrum ? "Change instrument" : isDrum ? "Make drum track" : "Make instrument track", (d) => setTrackInstrument(d, t.id, isDrum, program)),
  setColor: (t: Track, color: string) => edit("Track colour", (d) => setTrackColor(d, t.id, color)),
  move: (t: Track, delta: number) => edit(delta < 0 ? "Move track up" : "Move track down", (d) => moveTrack(d, t.id, delta)),
  remove(t: Track) {
    edit("Delete track", (d) => removeTrack(d, t.id));
    if (useView.getState().selectedTrackId === t.id) selectTrack(null);
  },
  duplicate(t: Track) {
    let id: string | null = null;
    edit("Duplicate track", (d) => {
      id = duplicateTrack(d, t.id);
    });
    if (id) selectTrack(id);
  },
  /**
   * Copy a track to another song of the project, at the end of its tracks:
   * instrument, mix and effects, and with `withClips` its clips at the same
   * bars, their loops (linked back here, for Update from source) and its
   * automation. An undo step in that song's own history.
   */
  copyToSong(t: Track, songId: string, withClips: boolean): ImportOutcome {
    const source = useProject.getState().project;
    const { activeId, entries } = useSongs.getState();
    const from = entries.find((e) => e.id === activeId)?.name ?? "another song";
    let outcome: ImportOutcome = { tracks: 0, loops: 0, skipped: [] };
    editSong(songId, `Copy ${t.name} from ${from}`, (d) => {
      outcome = importFromProject(d, source, { tracks: [t.id], withClips, loops: [], target: null, at: 0, linkSongId: activeId });
    });
    return outcome;
  },
  /** Adds a track after the selected one, playing `program` and named `name` (both optional). */
  add(isDrum: boolean, program?: number, name?: string) {
    const id = newId("trk");
    const afterId = useView.getState().selectedTrackId ?? undefined;
    edit(isDrum ? "Add drum track" : "Add instrument track", (d) => void addTrack(d, { isDrum, afterId, id, program, name }));
    if (useProject.getState().project.tracks.some((t) => t.id === id)) selectTrack(id);
  },
};

export const canAddInstrument = () => canAddMelodic(useProject.getState().project);
export const INSTRUMENT_LIMIT_HINT = `Up to ${MAX_MELODIC_TRACKS} instrument tracks (one MIDI channel each). Drum tracks share channel 10 and aren't limited.`;
