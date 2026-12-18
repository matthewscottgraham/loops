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
import { t } from "../i18n";

const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);

export const DEFAULT_VOLUME = 0.8;

export const trackEdits = {
  mix(track: Track, label: string, patch: TrackMixPatch, coalesce?: string) {
    edit(label, (d) => updateTrack(d, track.id, patch), coalesce ? { coalesceKey: `${coalesce}:${track.id}` } : undefined);
  },
  toggleMute: (track: Track) => trackEdits.mix(track, track.mute ? t("Unmute") : t("Mute"), { mute: !track.mute }),
  toggleSolo: (track: Track) => trackEdits.mix(track, track.solo ? t("Unsolo") : t("Solo"), { solo: !track.solo }),
  volume: (track: Track, v: number) => trackEdits.mix(track, t("Track volume"), { volume: v }, "vol"),
  pan: (track: Track, v: number) => trackEdits.mix(track, t("Track pan"), { pan: v }, "pan"),
  reverb: (track: Track, v: number) => trackEdits.mix(track, t("Track reverb"), { reverb: v }, "reverb"),
  chorus: (track: Track, v: number) => trackEdits.mix(track, t("Track chorus"), { chorus: v }, "chorus"),

  rename: (track: Track, name: string) => edit(t("Rename track"), (d) => renameTrack(d, track.id, name)),
  setProgram: (track: Track, program: number) => edit(t("Change instrument"), (d) => setTrackProgram(d, track.id, program)),
  /** Kit or program in one undo step, switching between drum and instrument track if the kind differs. */
  setInstrument: (track: Track, isDrum: boolean, program: number) =>
    edit(track.isDrum === isDrum ? t("Change instrument") : isDrum ? t("Make drum track") : t("Make instrument track"), (d) => setTrackInstrument(d, track.id, isDrum, program)),
  setColor: (track: Track, color: string) => edit(t("Track colour"), (d) => setTrackColor(d, track.id, color)),
  move: (track: Track, delta: number) => edit(delta < 0 ? t("Move track up") : t("Move track down"), (d) => moveTrack(d, track.id, delta)),
  remove(track: Track) {
    edit(t("Delete track"), (d) => removeTrack(d, track.id));
    if (useView.getState().selectedTrackId === track.id) selectTrack(null);
  },
  duplicate(track: Track) {
    let id: string | null = null;
    edit(t("Duplicate track"), (d) => {
      id = duplicateTrack(d, track.id);
    });
    if (id) selectTrack(id);
  },
  /**
   * Copy a track to another song of the project, at the end of its tracks:
   * instrument, mix and effects, and with `withClips` its clips at the same
   * bars, their loops (linked back here, for Update from source) and its
   * automation. An undo step in that song's own history.
   */
  copyToSong(track: Track, songId: string, withClips: boolean): ImportOutcome {
    const source = useProject.getState().project;
    const { activeId, entries } = useSongs.getState();
    const from = entries.find((e) => e.id === activeId)?.name ?? t("another song");
    let outcome: ImportOutcome = { tracks: 0, loops: 0, skipped: [] };
    editSong(songId, t("Copy {track} from {song}", { track: track.name, song: from }), (d) => {
      outcome = importFromProject(d, source, { tracks: [track.id], withClips, loops: [], target: null, at: 0, linkSongId: activeId });
    });
    return outcome;
  },
  /** Adds a track after the selected one, playing `program` and named `name` (both optional). */
  add(isDrum: boolean, program?: number, name?: string) {
    const id = newId("trk");
    const afterId = useView.getState().selectedTrackId ?? undefined;
    edit(isDrum ? t("Add drum track") : t("Add instrument track"), (d) => void addTrack(d, { isDrum, afterId, id, program, name }));
    if (useProject.getState().project.tracks.some((t) => t.id === id)) selectTrack(id);
  },
};

export const canAddInstrument = () => canAddMelodic(useProject.getState().project);
/** Why no more instrument tracks can be added. */
export const instrumentLimitHint = () => t("Up to {n} instrument tracks (one MIDI channel each). Drum tracks share channel 10 and aren't limited.", { n: MAX_MELODIC_TRACKS });
