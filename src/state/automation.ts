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
  selected: PointRef | null;
}

/** The selected point. Which lanes are open is saved with the project (`project.view.lanes`). */
export const useAutomation = create<AutomationView>()(() => ({ selected: null }));

const shownLanes = () => project().view?.lanes ?? {};
const setLanes = (trackId: string, lanes: AutoParam[]) =>
  useProject.getState().setView((v) => {
    const all = { ...(v.lanes ?? {}) };
    if (lanes.length) all[trackId] = lanes;
    else delete all[trackId];
    v.lanes = all;
  });

const project = () => useProject.getState().project;
const trackById = (p: Project, id: string) => p.tracks.find((t) => t.id === id);
const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);

/** Lanes to show when a track's automation is opened: those with points, else Volume. */
function defaultLanes(t: Track): AutoParam[] {
  const withPoints = paramsFor(t).filter((p) => lanePoints(t, p).length > 0);
  return withPoints.length ? withPoints : ["volume"];
}

/** The lanes a track shows now (dropping any its kind can't have, e.g. after becoming a drum track). */
export function openLanes(p: Project, t: Track): AutoParam[] {
  return (p.view?.lanes?.[t.id] ?? []).filter((param) => paramsFor(t).includes(param));
}

export function toggleAutomation(trackId: string) {
  const t = trackById(project(), trackId);
  if (!t) return;
  const opening = !shownLanes()[trackId];
  setLanes(trackId, opening ? defaultLanes(t) : []);
  const sel = useAutomation.getState().selected;
  if (!opening && sel?.trackId === trackId) useAutomation.setState({ selected: null });
}

/** Show `param` in the lane at `slot` (or add it as a new lane when `slot` is past the end). */
export function showLane(trackId: string, param: AutoParam, slot?: number) {
  const lanes = [...(shownLanes()[trackId] ?? [])];
  if (slot !== undefined && slot < lanes.length) lanes.splice(slot, 1, param);
  else lanes.push(param);
  // A parameter shows in one lane at most: drop it from any other slot.
  setLanes(trackId, lanes.filter((p, i) => p !== param || i === lanes.indexOf(param)));
  useAutomation.setState({ selected: null });
}

export function hideLane(trackId: string, param: AutoParam) {
  setLanes(trackId, (shownLanes()[trackId] ?? []).filter((p) => p !== param));
  useAutomation.setState({ selected: null });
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
