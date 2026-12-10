// Compact layout for small screens (a phone in landscape is ~380px tall).
// The CSS uses the same media query; components that size things in JS
// (the track header width, the piano roll's lanes) read it through useCompact.
import { useSyncExternalStore } from "react";

export const COMPACT_QUERY = "(max-height: 520px), (max-width: 700px)";

/** A finger rather than a mouse: hit zones grow (the CSS has its own (pointer: coarse) rules). */
export const coarsePointer = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

const query = typeof matchMedia === "function" ? matchMedia(COMPACT_QUERY) : null;

export const isCompact = () => query?.matches ?? false;

const subscribe = (onChange: () => void) => {
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
};

export const useCompact = () => useSyncExternalStore(subscribe, isCompact);

/** Width of the track header column; matches --header-w in styles.css. */
export const headerWidth = (compact: boolean) => (compact ? 176 : 240);
