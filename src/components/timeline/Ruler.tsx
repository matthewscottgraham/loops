// Ruler: bar numbers (click or drag to move the playhead) and the loop strip
// (drag to set the loop region, click it to toggle looping).

import { useState } from "react";
import { setLoopRegion, toggleLoop } from "../../model/actions";
import { snapToBar, snapToBeat, type barLines } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { seek } from "../../state/transport";
import { laneX } from "./laneX";
import { PlayheadHandle } from "./Playhead";
import { t } from "../../i18n";

export function Ruler({ project, bars, k }: { project: Project; bars: ReturnType<typeof barLines>; k: number }) {
  const edit = useProject((s) => s.edit);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const { ppq, meterMap } = project;
  const lr = project.loopRegion;
  const minLabelGap = 28;
  let lastLabelX = -Infinity;

  const onLoopPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = laneX(e, el);
    const a = snapToBar(ppq, meterMap, startX / k);
    setDrag({ a, b: a });
    const move = (ev: PointerEvent) => setDrag({ a, b: snapToBar(ppq, meterMap, laneX(ev, el) / k) });
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      setDrag(null);
      const x = laneX(ev, el);
      const b = snapToBar(ppq, meterMap, x / k);
      if (Math.abs(x - startX) < 4 || a === b) {
        const tick = x / k;
        if (lr && tick >= lr.startTick && tick <= lr.endTick) edit(t("Toggle loop"), toggleLoop);
      } else {
        edit(t("Set loop region"), (d) => setLoopRegion(d, a, b));
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  // Click or drag in the bar numbers to place the playhead; it follows the pointer, snapped to beats.
  const onScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last = -1;
    const place = (ev: { clientX: number; metaKey: boolean }) => {
      const raw = Math.max(0, laneX(ev, el) / k);
      const tick = ev.metaKey ? Math.round(raw) : snapToBeat(ppq, meterMap, raw);
      if (tick !== last) seek((last = tick));
    };
    place(e);
    el.classList.add("scrubbing");
    const move = (ev: PointerEvent) => place(ev);
    const up = () => {
      el.classList.remove("scrubbing");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const shown = drag ? { startTick: Math.min(drag.a, drag.b), endTick: Math.max(drag.a, drag.b), enabled: true } : lr;

  return (
    <div className="lane ruler">
      <div className="loop-strip" onPointerDown={onLoopPointerDown} title={t("Drag to set the loop region; click it to toggle looping")}>
        {shown && shown.endTick > shown.startTick && (
          <div
            className={`loop-region ${shown.enabled ? "on" : ""}`}
            style={{ left: shown.startTick * k, width: (shown.endTick - shown.startTick) * k }}
          />
        )}
      </div>
      <div className="bar-numbers" onPointerDown={onScrubPointerDown} title={t("Click or drag to move the playhead (⌘ ignores the beat grid)")}>
        {project.hitTick !== undefined && <i className="hit-point" role="img" aria-label={t("Stinger hit point")} title={t("Stinger hit point")} style={{ left: project.hitTick * k }} />}
        <PlayheadHandle k={k} />
        {bars.map((b) => {
          const x = b.tick * k;
          if (x - lastLabelX < minLabelGap) return null;
          lastLabelX = x;
          return (
            <span key={b.bar} style={{ left: x }}>
              {b.bar + 1}
            </span>
          );
        })}
      </div>
    </div>
  );
}
