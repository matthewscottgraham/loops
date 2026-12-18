// Track lanes: a row per track with its header and clips. Gestures, the
// Loops-panel drop target and the clip pieces are in ./clips.

import { Fragment, useMemo, useRef, useState } from "react";
import { barTicksFor, tickToPosition } from "../model/time";
import type { Project } from "../model/types";
import { clipEdits } from "../state/clipEdits";
import { useProject } from "../state/project";
import { openRoll, useRoll } from "../state/roll";
import { selectClips, selectTrack, useView } from "../state/view";
import { Menu, Popover } from "./Popover";
import { coarsePointer } from "../compact";
import { TrackHeader } from "./TrackHeader";
import { AutomationLane } from "./timeline/AutomationLane";
import { MasterLanes } from "./timeline/MasterLanes";
import { BusLanes } from "./timeline/BusLanes";
import { openLanes } from "../state/automation";
import { ClipMenu } from "./clips/ClipMenu";
import { ClipView } from "./clips/ClipView";
import { NewLoopButton } from "./clips/NewLoopButton";
import { carriedSpans, previewLanes, snapAtOrBefore } from "./clips/previewClips";
import { useLaneGestures } from "./clips/useLaneGestures";
import { useLoopDrop } from "./clips/useLoopDrop";
import { t } from "../i18n";

export function TrackLanes({ project, k, width }: { project: Project; k: number; width: number }) {
  const selected = useView((s) => s.selectedClipIds);
  const [menu, setMenu] = useState<{ clipId: string; at: { x: number; y: number } } | null>(null);
  const editingClipId = useRoll((s) => s.clipId);
  const [laneMenu, setLaneMenu] = useState<{ trackId: string; tick: number; at: { x: number; y: number } } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  /** The lane's menu (New loop here, Paste…) at a point: right-click, or a tap on a phone. */
  const openLaneMenu = (trackId: string, lane: HTMLElement, clientX: number, clientY: number) => {
    const raw = (clientX - lane.getBoundingClientRect().left) / k;
    const tick = snapAtOrBefore(useProject.getState().project, raw, useView.getState().snap);
    selectTrack(trackId);
    setLaneMenu({ trackId, tick, at: { x: clientX, y: clientY } });
  };
  const { drag, marquee, onLanePointerDown } = useLaneGestures({ k, containerRef, renaming, onEmptyTap: openLaneMenu });
  const drop = useLoopDrop(containerRef, k);

  const display = useMemo(() => previewLanes(project, drag), [project, drag]);
  const carried = useMemo(() => carriedSpans(project, drag), [project, drag]);
  const linkCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of project.clips) m.set(c.patternId, (m.get(c.patternId) ?? 0) + 1);
    return m;
  }, [project.clips]);

  /** Grid position at or before the pointer. */
  const gridFloor = (e: React.MouseEvent) => {
    const raw = (e.clientX - e.currentTarget.getBoundingClientRect().left) / k;
    return snapAtOrBefore(useProject.getState().project, raw, useView.getState().snap);
  };

  /** Make a one-bar loop and open it, ready for notes (as the New loop button does). */
  const newLoop = (trackId: string, start: number) => {
    const p = useProject.getState().project;
    openRoll(clipEdits.create(trackId, start, barTicksFor(p.ppq, tickToPosition(p.ppq, p.meterMap, start).meter)));
  };

  const onLaneDoubleClick = (e: React.MouseEvent, trackId: string) => {
    // Pointer capture from the first click retargets the dblclick to the lane, so look under the pointer.
    const clipEl = document
      .elementsFromPoint(e.clientX, e.clientY)
      .map((el) => el.closest<HTMLElement>(".clip[data-clip-id]"))
      .find(Boolean);
    if (clipEl) {
      openRoll(clipEl.dataset.clipId!);
      return;
    }
    // On empty lane a double-click adds a loop; a finger taps for the lane menu instead (useLaneGestures.ts).
    if ((e.target as HTMLElement).closest(".clip") || coarsePointer) return;
    newLoop(trackId, gridFloor(e));
  };

  const onLaneContextMenu = (e: React.MouseEvent, trackId: string) => {
    const clipEl = (e.target as HTMLElement).closest<HTMLElement>(".clip[data-clip-id]");
    if (!clipEl) {
      e.preventDefault();
      openLaneMenu(trackId, e.currentTarget as HTMLElement, e.clientX, e.clientY);
      return;
    }
    e.preventDefault();
    const id = clipEl.dataset.clipId!;
    if (!useView.getState().selectedClipIds.includes(id)) selectClips([id]);
    setMenu({ clipId: id, at: { x: e.clientX, y: e.clientY } });
  };

  return (
    <div ref={containerRef}>
      {project.tracks.map((track, i) => (
        <Fragment key={track.id}>
        <div className="row track-row">
          <TrackHeader track={track} index={i} count={project.tracks.length} />
          <div
            className="lane clip-lane"
            onPointerDown={(e) => onLanePointerDown(e, track.id)}
            onDoubleClick={(e) => onLaneDoubleClick(e, track.id)}
            onContextMenu={(e) => onLaneContextMenu(e, track.id)}
            data-track-id={track.id}
            title={coarsePointer ? t("Tap for New loop and Paste. Hold, then drag to select.") : t("Double-click to add a loop. Drag to select.")}
          >
            {drop?.trackId === track.id && <div className="drop-preview" style={{ left: drop.tick * k, width: drop.length * k, borderColor: track.color }} />}
            {!project.clips.some((c) => c.trackId === track.id) && !drop && <NewLoopButton trackId={track.id} k={k} hint={i === 0 && project.clips.length === 0} />}
            {display.clips
              .filter((c) => c.trackId === track.id)
              .map((c) => {
                const pattern = display.patterns[c.patternId];
                if (!pattern) return null;
                return (
                  <ClipView
                    key={c.id}
                    clip={c}
                    pattern={pattern}
                    songKey={project.key}
                    keyChanges={project.keyChanges}
                    k={k}
                    color={track.color}
                    drum={track.isDrum}
                    linked={(linkCounts.get(c.patternId) ?? 0) > 1}
                    dim={track.mute}
                    selected={selected.includes(c.id) && !c.ghost}
                    ghost={!!c.ghost}
                    dragging={!!c.dragging}
                    renaming={renaming === c.id}
                    editing={editingClipId === c.id && !c.ghost}
                    onRenameDone={(name) => {
                      setRenaming(null);
                      if (name !== null) clipEdits.rename(c.patternId, name);
                    }}
                  />
                );
              })}
          </div>
        </div>
        {openLanes(project, track.id).map((param, slot, lanes) => (
          <AutomationLane key={param} owner={{ id: track.id, owner: track, name: track.name, color: track.color }} param={param} slot={slot} lanes={lanes} k={k} width={width} carry={carried.get(track.id)} />
        ))}
        </Fragment>
      ))}
      {project.tracks.length > 0 && (project.buses ?? []).map((bus) => <BusLanes key={bus.id} project={project} bus={bus} k={k} width={width} />)}
      {project.tracks.length > 0 && <MasterLanes project={project} k={k} width={width} />}
      {/* Room below the last track (clear of the floating zoom controls). */}
      <div className="row tracks-end" aria-hidden="true">
        <div className="row-header" />
        <div className="lane" />
      </div>
      {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
      {laneMenu && (
        <Popover at={laneMenu.at} onClose={() => setLaneMenu(null)}>
          <Menu
            onClose={() => setLaneMenu(null)}
            items={[
              { label: t("New loop here"), onSelect: () => newLoop(laneMenu.trackId, laneMenu.tick) },
              {
                label: t("Paste here"),
                shortcut: "⌘V",
                onSelect: () => clipEdits.paste({ trackId: laneMenu.trackId, tick: laneMenu.tick }),
                disabled: !clipEdits.hasClipboard(),
              },
            ]}
          />
        </Popover>
      )}
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <ClipMenu project={project} clipId={menu.clipId} onClose={() => setMenu(null)} onRename={() => setRenaming(menu.clipId)} />
        </Popover>
      )}
    </div>
  );
}
