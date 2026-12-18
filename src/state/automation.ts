// Automation in the timeline: which lanes each track (and the master) shows,
// saved with the project; the selected points, the automation clipboard, and
// the edits (bound to the project store, so each is an undo step). Lanes are
// keyed by owner: a track's or bus's id, or MASTER_ID for the master's lanes.

import { create } from "zustand";
import { autoLabel,
  addPoint,
  clearLane,
  copyPoints,
  curveThrough,
  deletePoints,
  lanePoints,
  movedPoints,
  paramsFor,
  pastePoints,
  setLanePoints,
  setPointCurve,
  setPointStep,
} from "../model/automation";
import { barTicksFor, meterAtBar, tickToPosition } from "../model/time";
import { MASTER_ID, type AutoParam, type AutoPoint, type LaneOwner, type Project } from "../model/types";
import { useProject } from "./project";
import { useTransport } from "./transport";
import { selectClips, selectTrack, setFocus, useView } from "./view";
import { t, tn } from "../i18n";

export interface LaneRef {
  /** The lane's owner: a track's id, or MASTER_ID. */
  trackId: string;
  param: AutoParam;
}

export interface PointRef extends LaneRef {
  index: number;
}

export interface PointSelection extends LaneRef {
  /** Sorted indices into the lane's points. */
  indices: number[];
}

interface AutomationView {
  selected: PointSelection | null;
  /** The last lane clicked: where ⌘V pastes when no points are selected. */
  lane: LaneRef | null;
  /** Copied points, ticks from 0. Separate from the clip and note clipboards. */
  clipboard: AutoPoint[];
}

export const useAutomation = create<AutomationView>()(() => ({ selected: null, lane: null, clipboard: [] }));

const project = () => useProject.getState().project;
/** The track with this id, or the master for MASTER_ID (in a draft, the draft's own object, to edit). */
export const ownerById = (p: Project, id: string): LaneOwner | undefined =>
  id === MASTER_ID ? p.master : (p.tracks.find((t) => t.id === id) ?? p.buses?.find((b) => b.id === id));
const trackById = ownerById;
const edit = (...args: Parameters<ReturnType<typeof useProject.getState>["edit"]>) => useProject.getState().edit(...args);
const pointsOf = (ref: LaneRef) => {
  const t = trackById(project(), ref.trackId);
  return t ? lanePoints(t, ref.param) : [];
};

/** Whether clip moves, copies and pastes take the automation under them (saved with the project, not an undo step). */
export const setAutomationFollows = (on: boolean) =>
  useProject.getState().setView((v) => {
    if (on) delete v.automationFollows;
    else v.automationFollows = false;
  });

const shownLanes = () => project().view?.lanes ?? {};
const setLanes = (trackId: string, lanes: AutoParam[]) =>
  useProject.getState().setView((v) => {
    const all = { ...(v.lanes ?? {}) };
    if (lanes.length) all[trackId] = lanes;
    else delete all[trackId];
    v.lanes = all;
  });

/** Lanes to show when automation is opened: those with points, else the first it can have (Volume, or Low-pass). */
function defaultLanes(t: LaneOwner): AutoParam[] {
  const withPoints = paramsFor(t).filter((p) => lanePoints(t, p).length > 0);
  return withPoints.length ? withPoints : [paramsFor(t)[0]];
}

/** The lanes an owner shows now (dropping any its kind can't have, e.g. after becoming a drum track). */
export function openLanes(p: Project, id: string): AutoParam[] {
  const owner = ownerById(p, id);
  return owner ? (p.view?.lanes?.[id] ?? []).filter((param) => paramsFor(owner).includes(param)) : [];
}

export function toggleAutomation(trackId: string) {
  const t = trackById(project(), trackId);
  if (!t) return;
  const opening = !shownLanes()[trackId];
  setLanes(trackId, opening ? defaultLanes(t) : []);
  const sel = useAutomation.getState().selected;
  if (!opening && sel?.trackId === trackId) useAutomation.setState({ selected: null, lane: null });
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

/** Edit commands go to automation while a lane was clicked last. */
export const automationFocused = () => useView.getState().focus === "automation" && useAutomation.getState().lane !== null;

/** A lane was clicked: edit commands now act on automation, pasting there. */
export function focusLane(ref: LaneRef) {
  const { lane, selected } = useAutomation.getState();
  if (lane?.trackId !== ref.trackId || lane.param !== ref.param) useAutomation.setState({ lane: ref, selected: selected && sameLane(selected, ref) ? selected : null });
  setFocus("automation");
  selectClips([]);
  if (useProject.getState().project.tracks.some((t) => t.id === ref.trackId)) selectTrack(ref.trackId);
}

const sameLane = (a: LaneRef, b: LaneRef) => a.trackId === b.trackId && a.param === b.param;

export function selectPoints(sel: PointSelection | null) {
  const clean = sel && sel.indices.length ? { ...sel, indices: [...new Set(sel.indices)].sort((a, b) => a - b) } : null;
  useAutomation.setState({ selected: clean });
  if (clean) focusLane(clean);
}

/** Select one point, or with `add`, toggle it in the lane's selection. */
export function selectPoint(ref: PointRef, add = false) {
  const sel = useAutomation.getState().selected;
  if (add && sel && sameLane(sel, ref)) {
    const has = sel.indices.includes(ref.index);
    selectPoints({ ...sel, indices: has ? sel.indices.filter((i) => i !== ref.index) : [...sel.indices, ref.index] });
  } else selectPoints({ trackId: ref.trackId, param: ref.param, indices: [ref.index] });
}

export const isPointSelected = (sel: PointSelection | null, ref: PointRef) => !!sel && sameLane(sel, ref) && sel.indices.includes(ref.index);

/** A lane's name for undo labels, as in "Add volume automation point". */
const label = (param: AutoParam) => autoLabel(param).toLowerCase();
const playhead = () => {
  const s = useTransport.getState();
  return Math.round(s.playing ? s.displayTick : s.cursorTick);
};

export const automationEdits = {
  /** Add a point and select it; returns its index. */
  add(trackId: string, param: AutoParam, tick: number, value: number): number {
    let index = -1;
    edit(t("Add {param} automation point", { param: label(param) }), (d) => {
      const t = trackById(d, trackId);
      if (t) index = addPoint(t, param, { tick, value });
    });
    selectPoints({ trackId, param, indices: [index] });
    return index;
  },

  /**
   * Move points by a delta from where they were when the drag began
   * (`from`), so passing over other points doesn't delete them for good.
   * `gesture` merges one drag into one undo step. Returns the new indices.
   */
  moveFrom(ref: LaneRef, from: AutoPoint[], indices: number[], dTick: number, dValue: number, gesture: string): number[] {
    const moved = movedPoints(from, indices, dTick, dValue);
    edit(t("Move {param} automation", { param: label(ref.param) }), (d) => {
      const t = trackById(d, ref.trackId);
      if (t) setLanePoints(t, ref.param, moved.points);
    }, { coalesceKey: `auto:${gesture}` });
    useAutomation.setState({ selected: { ...ref, indices: moved.indices } });
    return moved.indices;
  },

  /** Bend the segment after point `ref` so it passes through `mid` halfway; `gesture` as for moves. */
  bend(ref: PointRef, mid: number, gesture: string) {
    const pts = pointsOf(ref);
    const a = pts[ref.index];
    const b = pts[ref.index + 1];
    if (!a || !b) return;
    const curve = curveThrough(a.value, b.value, mid);
    edit(t("Bend automation"), (d) => {
      const t = trackById(d, ref.trackId);
      if (t) setPointCurve(t, ref.param, ref.index, curve);
    }, { coalesceKey: `auto:${gesture}` });
  },

  straighten(ref: PointRef) {
    edit(t("Straighten automation"), (d) => {
      const t = trackById(d, ref.trackId);
      if (t) setPointCurve(t, ref.param, ref.index, 0);
    });
  },

  remove(ref: LaneRef, indices: number[]) {
    if (!indices.length) return;
    edit(tn("Delete {param} automation point", "Delete {param} automation points", indices.length, { param: label(ref.param) }), (d) => {
      const t = trackById(d, ref.trackId);
      if (t) deletePoints(t, ref.param, indices);
    });
    useAutomation.setState({ selected: null });
  },

  setStep(ref: PointRef, step: boolean) {
    edit(step ? t("Hold automation value") : t("Ramp automation value"), (d) => {
      const t = trackById(d, ref.trackId);
      if (t) setPointStep(t, ref.param, ref.index, step);
    });
  },

  clear(trackId: string, param: AutoParam) {
    edit(t("Clear {param} automation", { param: label(param) }), (d) => {
      const t = trackById(d, trackId);
      if (t) clearLane(t, param);
    });
    useAutomation.setState({ selected: null });
  },

  // ── The Editor commands (commands.ts), while automation has the focus ──

  deleteSelected(): boolean {
    const sel = useAutomation.getState().selected;
    if (!sel) return false;
    automationEdits.remove(sel, sel.indices);
    return true;
  },

  copy(): boolean {
    const sel = useAutomation.getState().selected;
    if (!sel) return false;
    useAutomation.setState({ clipboard: copyPoints(pointsOf(sel), sel.indices) });
    return true;
  },

  cut(): boolean {
    return automationEdits.copy() && automationEdits.deleteSelected();
  },

  /** Paste at the playhead into the selected points' lane, else the last lane clicked. */
  paste(at = playhead()): boolean {
    const { clipboard, selected, lane } = useAutomation.getState();
    const target = selected ?? lane;
    if (!clipboard.length || !target || !trackById(project(), target.trackId)) return false;
    let indices: number[] = [];
    edit(t("Paste {param} automation", { param: label(target.param) }), (d) => {
      const t = trackById(d, target.trackId);
      if (t) indices = pastePoints(t, target.param, clipboard, at);
    });
    selectPoints({ trackId: target.trackId, param: target.param, indices });
    return true;
  },

  selectAll() {
    const target = useAutomation.getState().selected ?? useAutomation.getState().lane;
    if (target) selectPoints({ trackId: target.trackId, param: target.param, indices: pointsOf(target).map((_, i) => i) });
  },

  /** Repeat the selection straight after itself, in whole bars (at least one). */
  duplicate() {
    const sel = useAutomation.getState().selected;
    if (!sel) return;
    const pts = pointsOf(sel);
    const chosen = sel.indices.map((i) => pts[i]).filter(Boolean);
    if (!chosen.length) return;
    const p = project();
    const first = chosen[0].tick;
    const span = chosen[chosen.length - 1].tick - first;
    const bar = barTicksFor(p.ppq, meterAtBar(p.meterMap, tickToPosition(p.ppq, p.meterMap, first).bar));
    const clip = copyPoints(pts, sel.indices);
    let indices: number[] = [];
    edit(t("Duplicate {param} automation", { param: label(sel.param) }), (d) => {
      const t = trackById(d, sel.trackId);
      if (t) indices = pastePoints(t, sel.param, clip, first + Math.max(1, Math.ceil((span + 1) / bar)) * bar);
    });
    selectPoints({ ...sel, indices });
  },

  makeUnique() {},
};
