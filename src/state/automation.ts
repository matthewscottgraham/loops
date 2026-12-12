// Automation in the timeline: which lanes each track shows, the selected
// point, and the edits (bound to the project store, so each is an undo step).

import { create } from "zustand";
import { addPoint, clearLane, deletePoints, lanePoints, movePoint, paramsFor, setPointStep } from "../model/automation";
import type { AutoParam, Project, Track } from "../model/types";
import { useProject } from "./project";
import { selectClips, selectTrack } from "./view";

export interface PointRef {
  trackId: string;
  param: AutoParam;
  index: number;
}

interface AutomationView {
  /** Lanes shown under each track, in order. A track missing here shows none. */
  open: Record<string, AutoParam[]>;
  selected: PointRef | null;
}

export const useAutomation = create<AutomationView>()(() => ({ open: {}, selected: null }));

const project = () => useProject.getState().project;
const trackById = (p: Project, id: string) => p.tracks.find((t) => t.id === id);
const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);

/** Lanes to show when a track's automation is opened: those with points, else Volume. */
function defaultLanes(t: Track): AutoParam[] {
  const withPoints = paramsFor(t).filter((p) => lanePoints(t, p).length > 0);
  return withPoints.length ? withPoints : ["volume"];
}

/** The lanes a track shows now (dropping any its kind can't have, e.g. after becoming a drum track). */
export function openLanes(t: Track): AutoParam[] {
  const shown = useAutomation.getState().open[t.id];
  return shown ? shown.filter((p) => paramsFor(t).includes(p)) : [];
}

export function toggleAutomation(trackId: string) {
  const t = trackById(project(), trackId);
  if (!t) return;
  const open = { ...useAutomation.getState().open };
  if (open[trackId]) delete open[trackId];
  else open[trackId] = defaultLanes(t);
  const sel = useAutomation.getState().selected;
  useAutomation.setState({ open, selected: sel && open[sel.trackId] ? sel : null });
}

/** Show `param` in the lane at `slot` (or add it as a new lane when `slot` is past the end). */
export function showLane(trackId: string, param: AutoParam, slot?: number) {
  const lanes = [...(useAutomation.getState().open[trackId] ?? [])].filter((p) => p !== param);
  if (slot === undefined || slot >= lanes.length) lanes.push(param);
  else lanes.splice(slot, 1, param);
  useAutomation.setState((s) => ({ open: { ...s.open, [trackId]: lanes }, selected: null }));
}

export function hideLane(trackId: string, param: AutoParam) {
  const lanes = (useAutomation.getState().open[trackId] ?? []).filter((p) => p !== param);
  const open = { ...useAutomation.getState().open };
  if (lanes.length) open[trackId] = lanes;
  else delete open[trackId];
  useAutomation.setState({ open, selected: null });
}

export function selectPoint(ref: PointRef | null) {
  useAutomation.setState({ selected: ref });
  if (ref) {
    selectClips([]);
    selectTrack(ref.trackId);
  }
}

const label = (param: AutoParam) => `${param[0].toUpperCase()}${param.slice(1)} automation`;

export const automationEdits = {
  /** Add a point and select it; returns its index. */
  add(trackId: string, param: AutoParam, tick: number, value: number): number {
    let index = -1;
    edit(`Add ${label(param).toLowerCase()} point`, (d) => {
      const t = trackById(d, trackId);
      if (t) index = addPoint(t, param, { tick, value });
    });
    selectPoint({ trackId, param, index });
    return index;
  },

  /** Move a point while dragging; `gesture` merges one drag into one undo step. Returns its new index. */
  move(ref: PointRef, to: { tick: number; value: number }, gesture: string): number {
    let index = ref.index;
    edit(`Move ${label(ref.param).toLowerCase()} point`, (d) => {
      const t = trackById(d, ref.trackId);
      if (t) index = movePoint(t, ref.param, ref.index, to);
    }, { coalesceKey: `auto:${gesture}` });
    useAutomation.setState({ selected: { ...ref, index } });
    return index;
  },

  remove(ref: PointRef) {
    edit(`Delete ${label(ref.param).toLowerCase()} point`, (d) => {
      const t = trackById(d, ref.trackId);
      if (t) deletePoints(t, ref.param, [ref.index]);
    });
    useAutomation.setState({ selected: null });
  },

  setStep(ref: PointRef, step: boolean) {
    edit(step ? "Hold automation value" : "Ramp automation value", (d) => {
      const t = trackById(d, ref.trackId);
      if (t) setPointStep(t, ref.param, ref.index, step);
    });
  },

  clear(trackId: string, param: AutoParam) {
    edit(`Clear ${label(param).toLowerCase()}`, (d) => {
      const t = trackById(d, trackId);
      if (t) clearLane(t, param);
    });
    useAutomation.setState({ selected: null });
  },

  /** ⌫ in the timeline: delete the selected point. False when none is selected. */
  deleteSelected(): boolean {
    const sel = useAutomation.getState().selected;
    const t = sel && trackById(project(), sel.trackId);
    if (!sel || !t || !lanePoints(t, sel.param)[sel.index]) return false;
    automationEdits.remove(sel);
    return true;
  },
};
