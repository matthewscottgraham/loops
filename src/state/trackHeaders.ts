// The track header column: collapsed to a narrow strip (name, mute, solo,
// effects, automation), or expanded to the full headers at a width dragged
// from its right edge. Remembered on this device; a small screen starts
// collapsed. Everything that measures the column reads headerWidth() here.

import { create } from "zustand";
import { isCompact, useCompact } from "../compact";

export const COLLAPSED_WIDTH = 64;
export const MIN_WIDTH = 160;
export const MAX_WIDTH = 400;
const STORAGE_KEY = "loops.trackHeaders";

/** The expanded width before it's dragged. */
export const defaultWidth = (compact: boolean) => (compact ? 176 : 240);

interface TrackHeadersState {
  /** Null until chosen: collapsed on a small screen, expanded otherwise. */
  collapsed: boolean | null;
  /** Null until dragged: defaultWidth(). */
  width: number | null;
}

const clampWidth = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

function stored(): TrackHeadersState {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (v && typeof v === "object") {
      const { collapsed, width } = v as Record<string, unknown>;
      return {
        collapsed: typeof collapsed === "boolean" ? collapsed : null,
        width: typeof width === "number" && Number.isFinite(width) ? clampWidth(width) : null,
      };
    }
  } catch {
    // Unreadable or no storage: start from the defaults.
  }
  return { collapsed: null, width: null };
}

export const useTrackHeaders = create<TrackHeadersState>()(stored);

useTrackHeaders.subscribe((s) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Storage can be unavailable (private mode); the layout still applies for this session.
  }
});

export const isCollapsed = (s: TrackHeadersState, compact: boolean) => s.collapsed ?? compact;

const widthOf = (s: TrackHeadersState, compact: boolean) => (isCollapsed(s, compact) ? COLLAPSED_WIDTH : (s.width ?? defaultWidth(compact)));

/** The column's width now, for code outside React. */
export const headerWidth = () => widthOf(useTrackHeaders.getState(), isCompact());

/** The column's width, following the window size and the user's choice. */
export function useHeaderWidth() {
  const compact = useCompact();
  return useTrackHeaders((s) => widthOf(s, compact));
}

export function useHeadersCollapsed() {
  const compact = useCompact();
  return useTrackHeaders((s) => isCollapsed(s, compact));
}

export function toggleTrackHeaders() {
  useTrackHeaders.setState((s) => ({ collapsed: !isCollapsed(s, isCompact()) }));
}

/** Set the expanded width (clamped); null goes back to the default. */
export function setHeaderWidth(width: number | null) {
  useTrackHeaders.setState({ width: width === null ? null : clampWidth(width) });
}
