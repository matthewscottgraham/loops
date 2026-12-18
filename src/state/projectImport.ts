// Import from Project… (another .loops file) and Import from Song… (another
// song of this project): the source picked, waiting for the user to choose
// what to bring over (ImportProjectDialog), then one undoable edit. Loops
// from a song of this project link back to it, for Update from source.

import { create } from "zustand";
import { describeSource, importFromProject, type ImportOutcome, type ImportPlan, type SourceTrack } from "../model/importProject";
import type { LoopsDocument, Project } from "../model/types";
import { useProject } from "./project";
import { currentDocument } from "./songs";
import { t } from "../i18n";

type ImportState =
  | { phase: "idle" }
  | {
      phase: "choosing";
      /** The file's name; null when importing from this project. */
      fileName: string | null;
      doc: LoopsDocument;
      songId: string;
      source: Project;
      tracks: SourceTrack[];
    };

export const useProjectImport = create<ImportState>()(() => ({ phase: "idle" }));

/** Show the choices for a document that has been read and checked (parseDocument), starting on the song it was left on. */
export function beginProjectImport(doc: LoopsDocument, fileName: string | null, songId = doc.activeSongId) {
  const song = doc.songs.find((s) => s.id === songId) ?? doc.songs[0];
  useProjectImport.setState({ phase: "choosing", fileName, doc, songId: song.id, source: song.project, tracks: describeSource(song.project) });
}

/** Import from Song…: this project's other songs. False when there are none. */
export function beginSongImport(): boolean {
  const doc = currentDocument();
  const others = doc.songs.filter((s) => s.id !== doc.activeSongId);
  if (!others.length) return false;
  beginProjectImport({ songs: others, activeSongId: others[0].id }, null);
  return true;
}

/** Pick another song of the source document (the choices start over). */
export function chooseImportSong(songId: string) {
  const s = useProjectImport.getState();
  if (s.phase === "choosing") beginProjectImport(s.doc, s.fileName, songId);
}

export const cancelProjectImport = () => useProjectImport.setState({ phase: "idle" });

/** Bring the chosen tracks and loops in as one undo step. */
export function finishProjectImport(plan: ImportPlan): ImportOutcome | null {
  const s = useProjectImport.getState();
  if (s.phase !== "choosing") return null;
  let outcome: ImportOutcome = { tracks: 0, loops: 0, skipped: [] };
  const from = s.fileName ?? s.doc.songs.find((x) => x.id === s.songId)?.name ?? "another song";
  const linkSongId = s.fileName === null ? s.songId : undefined;
  useProject.getState().edit(t("Import from {from}", { from }), (d) => void (outcome = importFromProject(d, s.source, { ...plan, linkSongId })));
  useProjectImport.setState({ phase: "idle" });
  return outcome;
}
