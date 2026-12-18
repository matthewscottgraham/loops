import { create } from "zustand";
import type { SnapMode } from "../model/time";

export const MIN_PX_PER_QUARTER = 4;
export const MAX_PX_PER_QUARTER = 160;

interface ViewState {
  /** Horizontal zoom of the timeline. */
  pxPerQuarter: number;
  selectedTrackId: string | null;
  selectedClipIds: string[];
  snap: SnapMode;
  shortcutsOpen: boolean;
  /** The Settings card. */
  settingsOpen: boolean;
  /** The Help card (a short tutorial). */
  helpOpen: boolean;
  /** The Acknowledgements sheet (third-party licences). */
  acknowledgementsOpen: boolean;
  /** The Loops panel beside the timeline. */
  loopsPanel: boolean;
  /** The Play mode panel beside the timeline (one side panel at a time). */
  playPanel: boolean;
  /** Which editor keyboard commands (delete, copy, select all…) act on. */
  focus: "timeline" | "roll" | "automation";
  /** The top bar's view switch: the arrangement alone, or with the open loop's editor. */
  page: "sequence" | "loop";
}

export const useView = create<ViewState>()(() => ({
  pxPerQuarter: 28,
  selectedTrackId: null,
  selectedClipIds: [],
  snap: "bar",
  shortcutsOpen: false,
  settingsOpen: false,
  helpOpen: false,
  acknowledgementsOpen: false,
  loopsPanel: false,
  playPanel: false,
  focus: "timeline",
  // A finger scrolls by default; a mouse has the wheel for that.
  page: "sequence",
}));


export const setFocus = (focus: ViewState["focus"]) => {
  if (useView.getState().focus !== focus) useView.setState({ focus });
};

export const setZoom = (pxPerQuarter: number) =>
  useView.setState({ pxPerQuarter: Math.min(MAX_PX_PER_QUARTER, Math.max(MIN_PX_PER_QUARTER, pxPerQuarter)) });

export function zoomBy(factor: number) {
  useView.setState((s) => ({
    pxPerQuarter: Math.min(MAX_PX_PER_QUARTER, Math.max(MIN_PX_PER_QUARTER, s.pxPerQuarter * factor)),
  }));
}

export const toggleLoopsPanel = () => useView.setState((s) => ({ loopsPanel: !s.loopsPanel, playPanel: false }));
export const togglePlayPanel = () => useView.setState((s) => ({ playPanel: !s.playPanel, loopsPanel: false }));

export const selectTrack = (id: string | null) => useView.setState({ selectedTrackId: id });
export const setSnap = (snap: SnapMode) => useView.setState({ snap });
export const selectClips = (ids: string[]) => useView.setState({ selectedClipIds: ids });
export const toggleClipSelected = (id: string) =>
  useView.setState((s) => ({
    selectedClipIds: s.selectedClipIds.includes(id) ? s.selectedClipIds.filter((x) => x !== id) : [...s.selectedClipIds, id],
  }));
