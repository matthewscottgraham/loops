// Clip commands bound to the project store and selection, shared by the
// timeline, keyboard shortcuts and the native menu.

import {
  copyToClipboard,
  createClip,
  deleteClips,
  duplicateClips,
  makeUnique,
  pasteClipboard,
  renamePattern,
  splitClips,
  toggleClipsMuted,
  transposeClips,
  type ClipboardData,
} from "../model/clips";
import { snapTick } from "../model/time";
import { newId } from "../model/types";
import { useProject } from "./project";
import { useTransport } from "./transport";
import { selectClips, selectTrack, useView } from "./view";
import { t } from "../i18n";

let clipboard: ClipboardData | null = null;

const project = () => useProject.getState().project;
const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);

/** Selected clip ids that still exist. */
export function selectedClips(): string[] {
  const ids = new Set(project().clips.map((c) => c.id));
  return useView.getState().selectedClipIds.filter((id) => ids.has(id));
}

/** Playhead position (where pastes and splits happen). */
export function playheadTick(): number {
  const t = useTransport.getState();
  return t.playing ? t.displayTick : t.cursorTick;
}

const freshIds = (n: number) => Array.from({ length: n }, () => newId("clip"));

export const clipEdits = {
  /** Make an empty loop on a track and select it; returns the new clip's id. */
  create(trackId: string, startTick: number, lengthTicks: number): string {
    const id = newId("clip");
    edit(t("New loop"), (d) => void createClip(d, trackId, startTick, lengthTicks, { clip: id }));
    selectClips([id]);
    selectTrack(trackId);
    return id;
  },

  deleteSelected() {
    const ids = selectedClips();
    if (!ids.length) return false;
    edit(ids.length > 1 ? t("Delete clips") : t("Delete clip"), (d) => deleteClips(d, ids));
    selectClips([]);
    return true;
  },

  duplicateSelected() {
    const ids = selectedClips();
    if (!ids.length) return;
    const created = freshIds(ids.length);
    edit(t("Duplicate"), (d) => void duplicateClips(d, ids, created));
    selectClips(created);
  },

  splitSelected() {
    const tick = Math.round(playheadTick());
    // With nothing selected, split whatever is under the playhead on the selected track.
    let ids = selectedClips();
    if (!ids.length) {
      const track = useView.getState().selectedTrackId;
      ids = project()
        .clips.filter((c) => c.trackId === track && c.startTick < tick && c.startTick + c.lengthTicks > tick)
        .map((c) => c.id);
    }
    if (!ids.length) return;
    edit(t("Split at playhead"), (d) => void splitClips(d, ids, tick));
  },

  makeUniqueSelected() {
    const ids = selectedClips();
    if (ids.length) edit(t("Make unique"), (d) => makeUnique(d, ids));
  },

  /** Move the selected clips by `semitones`; `null` resets them. Repeats merge into one undo step. */
  transposeSelected(semitones: number | null) {
    const ids = selectedClips();
    if (!ids.length) return false;
    const p = project();
    const pitched = p.clips.some((c) => ids.includes(c.id) && !p.tracks.find((t) => t.id === c.trackId)?.isDrum);
    if (!pitched) return false;
    edit(semitones === null ? t("Reset transpose") : t("Transpose"), (d) => void transposeClips(d, ids, semitones), { coalesceKey: `transpose:${ids.join(",")}` });
    return true;
  },

  toggleMuteSelected() {
    const ids = selectedClips();
    if (!ids.length) return false;
    const muting = project().clips.some((c) => ids.includes(c.id) && !c.muted);
    edit(muting ? (ids.length > 1 ? t("Mute clips") : t("Mute clip")) : ids.length > 1 ? t("Unmute clips") : t("Unmute clip"), (d) => toggleClipsMuted(d, ids));
    return true;
  },

  rename(patternId: string, name: string) {
    edit(t("Rename loop"), (d) => renamePattern(d, patternId, name));
  },

  copy() {
    const data = copyToClipboard(project(), selectedClips());
    if (data) clipboard = data;
    return !!data;
  },

  cut() {
    if (!clipEdits.copy()) return false;
    const ids = selectedClips();
    edit(t("Cut"), (d) => deleteClips(d, ids));
    selectClips([]);
    return true;
  },

  hasClipboard: () => clipboard !== null,

  /** Paste at `at` (default: the playhead, snapped, on the selected track). */
  paste(at?: { trackId: string; tick: number }) {
    const data = clipboard;
    const p = project();
    const trackId = at?.trackId ?? useView.getState().selectedTrackId ?? p.tracks[0]?.id;
    if (!data || !trackId) return false;
    const tick = snapTick(p.ppq, p.meterMap, at?.tick ?? playheadTick(), useView.getState().snap);
    const created = freshIds(data.clips.length);
    edit(t("Paste"), (d) => void pasteClipboard(d, data, trackId, tick, created));
    selectClips(created);
    return true;
  },

  selectAll() {
    selectClips(project().clips.map((c) => c.id));
  },
};
