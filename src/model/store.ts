// Project store: the single source of truth for song data, with undo/redo
// built on Immer patches. Transient UI state lives in ../state/ui.ts.

import { applyPatches, enablePatches, produceWithPatches, type Patch } from "immer";
import { create } from "zustand";
import type { Project } from "./types";

enablePatches();

const MAX_HISTORY = 500;
/** Edits sharing a coalesce key within this window merge into one undo step. */
const COALESCE_MS = 1500;

export interface HistoryEntry {
  label: string;
  patches: Patch[];
  inverse: Patch[];
  coalesceKey?: string;
  time: number;
}

export interface EditOptions {
  /** e.g. "track-volume:<id>" so a fader drag is one undo step. */
  coalesceKey?: string;
}

export interface ProjectStore {
  project: Project;
  past: HistoryEntry[];
  future: HistoryEntry[];
  edit: (label: string, recipe: (draft: Project) => void, opts?: EditOptions) => void;
  undo: () => void;
  redo: () => void;
  /** Replace the whole project and clear history (new/open/import). */
  load: (project: Project) => void;
}

export function createProjectStore(initial: Project, now: () => number = Date.now) {
  return create<ProjectStore>()((set, get) => ({
    project: initial,
    past: [],
    future: [],

    edit(label, recipe, opts = {}) {
      const { project, past } = get();
      const [next, patches, inverse] = produceWithPatches(project, recipe);
      if (patches.length === 0) return;
      const t = now();
      const last = past[past.length - 1];
      let newPast: HistoryEntry[];
      if (opts.coalesceKey && last && last.coalesceKey === opts.coalesceKey && t - last.time < COALESCE_MS) {
        newPast = [
          ...past.slice(0, -1),
          { ...last, patches: [...last.patches, ...patches], inverse: [...inverse, ...last.inverse], time: t },
        ];
      } else {
        newPast = [...past, { label, patches, inverse, coalesceKey: opts.coalesceKey, time: t }].slice(-MAX_HISTORY);
      }
      set({ project: next, past: newPast, future: [] });
    },

    undo() {
      const { project, past, future } = get();
      const entry = past[past.length - 1];
      if (!entry) return;
      set({
        project: applyPatches(project, entry.inverse),
        past: past.slice(0, -1),
        // A redone step must never merge with a later edit.
        future: [{ ...entry, coalesceKey: undefined }, ...future],
      });
    },

    redo() {
      const { project, past, future } = get();
      const entry = future[0];
      if (!entry) return;
      set({ project: applyPatches(project, entry.patches), past: [...past, entry], future: future.slice(1) });
    },

    load(project) {
      set({ project, past: [], future: [] });
    },
  }));
}
