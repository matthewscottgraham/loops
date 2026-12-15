// ⌘-scroll and pinch zoom time about the pointer, and ⌥-scroll zooms rows, in
// the editors whose label column scrolls with the content (the drum steps and
// the Chords view). The note editor has its own (RollEditor.tsx): it zooms
// about a pitch as well.

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { setRollZoom } from "../../state/roll";
import { registerPinch } from "../../touch";

interface Options {
  /** Width of the sticky labels: time starts after them. */
  labelW: number;
  /** Pixels per quarter as drawn. */
  px: number;
  /** The narrowest the editor draws. */
  minPx?: number;
  onZoomRows?: (delta: 1 | -1) => void;
}

/** Returns a zoom by a factor, for the zoom buttons. */
export function useTimeZoom(ref: RefObject<HTMLDivElement | null>, { labelW, px, minPx = 0, onZoomRows }: Options): (factor: number) => void {
  const live = useRef({ labelW, px, minPx, onZoomRows });
  live.current = { labelW, px, minPx, onZoomRows };
  const anchor = useRef<{ quarters: number; x: number } | null>(null);

  // Keep the time under the pointer still.
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    if (a && ref.current) ref.current.scrollLeft = a.quarters * px - a.x;
  }, [ref, px]);

  const zoom = useRef((factor: number) => setRollZoom(Math.max(live.current.minPx, live.current.px * factor))).current;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const zoomAt = (factor: number, clientX: number) => {
      const x = Math.max(0, clientX - el.getBoundingClientRect().left - live.current.labelW);
      // Several events can land before the next draw: they share the first's anchor.
      anchor.current ??= { quarters: (x + el.scrollLeft) / live.current.px, x };
      zoom(factor);
      // At the zoom's limits nothing is drawn again, so drop the anchor here too.
      requestAnimationFrame(() => (anchor.current = null));
    };
    const onWheel = (e: WheelEvent) => {
      const rows = live.current.onZoomRows;
      const delta = e.deltaY || e.deltaX;
      if (e.metaKey || e.ctrlKey) zoomAt(Math.exp(-delta * 0.01), e.clientX);
      else if (e.altKey && rows) rows(delta < 0 ? 1 : -1);
      else return;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    const unpinch = registerPinch(el, zoomAt);
    return () => {
      el.removeEventListener("wheel", onWheel);
      unpinch();
    };
  }, [ref, zoom]);

  return zoom;
}
