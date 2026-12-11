// ⌘/Ctrl-wheel and pinch zoom for the arrangement. A pinch keeps the same
// time under the fingers: the scroll is applied once the new width renders.

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { headerWidth, isCompact } from "../../compact";
import { registerPinch } from "../../touch";
import { useView, zoomBy } from "../../state/view";

export function useTimelineZoom(scrollRef: RefObject<HTMLDivElement | null>, pxPerQuarter: number) {
  const pinchScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && pinchScroll.current !== null) el.scrollLeft = pinchScroll.current;
    pinchScroll.current = null;
  }, [pxPerQuarter]);

  // Cmd/Ctrl + wheel zooms.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    // Pinch: zoom about the pinch centre (the same time stays under the fingers).
    // The scroll is applied once the new width has rendered (below); quick
    // pinch steps build on the one still waiting.
    const unpinch = registerPinch(el, (factor, clientX) => {
      const x = clientX - el.getBoundingClientRect().left - headerWidth(isCompact());
      const before = useView.getState().pxPerQuarter;
      const quarter = ((pinchScroll.current ?? el.scrollLeft) + x) / before;
      zoomBy(factor);
      pinchScroll.current = Math.max(0, quarter * useView.getState().pxPerQuarter - x);
    });
    return () => {
      el.removeEventListener("wheel", onWheel);
      unpinch();
    };
  }, []);
}
