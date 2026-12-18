// Loops dragged from the Loops panel (dragOut.ts): show where they'll land,
// then place a linked copy there.

import { useEffect, useRef, useState, type RefObject } from "react";
import { placePattern } from "../../model/arrange";
import { newId } from "../../model/types";
import { dropTargets } from "../../dragOut";
import { useProject } from "../../state/project";
import { selectClips, selectTrack, useView } from "../../state/view";
import { snapAtOrBefore } from "./previewClips";
import { t } from "../../i18n";

export interface LoopDrop {
  trackId: string;
  tick: number;
  length: number;
}

/** Registers the track lanes as the drop target for loops; returns where one would land. */
export function useLoopDrop(containerRef: RefObject<HTMLDivElement | null>, k: number): LoopDrop | null {
  const [drop, setDrop] = useState<LoopDrop | null>(null);

  const laneAt = (x: number, y: number) => {
    const lane = document.elementFromPoint(x, y)?.closest<HTMLElement>(".clip-lane[data-track-id]");
    if (!lane || !containerRef.current?.contains(lane)) return null;
    const p = useProject.getState().project;
    const raw = (x - lane.getBoundingClientRect().left) / k;
    const tick = snapAtOrBefore(p, raw, useView.getState().snap);
    return { trackId: lane.dataset.trackId!, tick: Math.max(0, tick) };
  };

  const dropRef = useRef(drop);
  dropRef.current = drop;
  useEffect(() => {
    dropTargets.loop = {
      hover(x, y, patternId) {
        const pattern = patternId ? useProject.getState().project.patterns[patternId] : null;
        const at = pattern ? laneAt(x, y) : null;
        const d = dropRef.current;
        if (!at || !pattern) {
          if (d) setDrop(null);
          return false;
        }
        if (!d || d.trackId !== at.trackId || d.tick !== at.tick) setDrop({ ...at, length: pattern.lengthTicks });
        return true;
      },
      drop(x, y, patternId) {
        const at = laneAt(x, y);
        if (!at) return false;
        const id = newId("clip");
        useProject.getState().edit(t("Place loop"), (d) => void placePattern(d, patternId, at.trackId, at.tick, id));
        if (useProject.getState().project.clips.some((c) => c.id === id)) {
          selectClips([id]);
          selectTrack(at.trackId);
        }
        return true;
      },
    };
    return () => {
      dropTargets.loop = null;
    };
  });

  return drop;
}
