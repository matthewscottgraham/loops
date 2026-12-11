import { useEffect, type RefObject } from "react";
import { headerWidth, useCompact } from "../../compact";
import { useTransport } from "../../state/transport";

/** The playhead's grab handle in the ruler; dragging it is handled by the bar-number strip it sits in. */
export function PlayheadHandle({ k }: { k: number }) {
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  return <div className="playhead-handle" style={{ left: tick * k }} />;
}

export function Playhead({ k, scrollRef }: { k: number; scrollRef: RefObject<HTMLDivElement | null> }) {
  const playing = useTransport((s) => s.playing);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const headerW = headerWidth(useCompact());
  const x = headerW + tick * k;

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!playing || !el) return;
    const left = el.scrollLeft + headerW;
    const right = el.scrollLeft + el.clientWidth - 40;
    if (x > right || x < left) el.scrollLeft = x - headerW - 40;
  }, [x, headerW, playing, scrollRef]);

  return <div className={`playhead ${playing ? "playing" : ""}`} style={{ left: x }} />;
}
