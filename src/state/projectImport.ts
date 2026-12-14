// File → Import from Project…: the other project picked, waiting for the user
// to choose what to bring over (ImportProjectDialog), then one undoable edit.

import { create } from "zustand";
import { describeSource, importFromProject, type ImportOutcome, type ImportPlan, type SourceTrack } from "../model/importProject";
import type { Project } from "../model/types";
import { useProject } from "./project";

type ImportState =
  | { phase: "idle" }
  | { phase: "choosing"; fileName: string; source: Project; tracks: SourceTrack[] };

export const useProjectImport = create<ImportState>()(() => ({ phase: "idle" }));

/** Show the choices for a project that has been read and checked (parseProject). */
export function beginProjectImport(source: Project, fileName: string) {
  useProjectImport.setState({ phase: "choosing", fileName, source, tracks: describeSource(source) });
}

export const cancelProjectImport = () => useProjectImport.setState({ phase: "idle" });

/** Bring the chosen tracks and loops in as one undo step. */
export function finishProjectImport(plan: ImportPlan): ImportOutcome | null {
  const s = useProjectImport.getState();
  if (s.phase !== "choosing") return null;
  let outcome: ImportOutcome = { tracks: 0, loops: 0, skipped: [] };
  useProject.getState().edit(`Import from ${s.fileName}`, (d) => void (outcome = importFromProject(d, s.source, plan)));
  useProjectImport.setState({ phase: "idle" });
  return outcome;
}
