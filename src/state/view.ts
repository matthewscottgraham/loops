import { create } from "zustand";

export const MIN_PX_PER_QUARTER = 4;
export const MAX_PX_PER_QUARTER = 160;

interface ViewState {
  /** Horizontal zoom of the timeline. */
  pxPerQuarter: number;
}

export const useView = create<ViewState>()(() => ({ pxPerQuarter: 28 }));

export function zoomBy(factor: number) {
  useView.setState((s) => ({
    pxPerQuarter: Math.min(MAX_PX_PER_QUARTER, Math.max(MIN_PX_PER_QUARTER, s.pxPerQuarter * factor)),
  }));
}
