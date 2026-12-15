// The arrangement: ruler, marker lanes (sections, tempo, signature, key),
// track lanes and playhead, with zoom. The pieces are in ./timeline.

import { useMemo, useRef, useState } from "react";
import { songEndTick } from "../model/compile";
import { barLines, barToTick, tickToBar, type SnapMode } from "../model/time";
import { useProject } from "../state/project";
import { setAutomationFollows } from "../state/automation";
import { setFocus, setSnap, setZoom, useView, zoomBy } from "../state/view";
import { FollowIcon } from "./Icons";
import { InstrumentCard } from "./InstrumentCard";
import { headerWidth, useCompact } from "../compact";
import { TrackLanes } from "./Clips";
import { LoopsPanel } from "./LoopsPanel";
import { PlayPanel } from "./PlayPanel";
import { ZoomControls } from "./ZoomControls";
import { ArrangeShelf } from "./timeline/ArrangeShelf";
import { Grid } from "./timeline/Grid";
import { KeyLane } from "./timeline/KeyLane";
import { MeterLane } from "./timeline/MeterLane";
import { Playhead } from "./timeline/Playhead";
import { Ruler } from "./timeline/Ruler";
import { SectionLane } from "./timeline/SectionLane";
import { TempoLane } from "./timeline/TempoLane";
import { TempoTap } from "./timeline/TempoTap";
import { useTimelineZoom } from "./timeline/useTimelineZoom";

const MIN_BARS = 32;
const EXTRA_BARS = 8;

export function Timeline() {
  const project = useProject((s) => s.project);
  const pxPerQuarter = useView((s) => s.pxPerQuarter);
  const snap = useView((s) => s.snap);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerW = headerWidth(useCompact());
  const { ppq, meterMap } = project;
  const k = pxPerQuarter / ppq; // px per tick

  const endTick = useMemo(() => {
    const furthest = Math.max(songEndTick(project), project.loopRegion?.endTick ?? 0, 1);
    const lastBar = Math.max(MIN_BARS, tickToBar(ppq, meterMap, furthest) + EXTRA_BARS);
    return barToTick(ppq, meterMap, lastBar);
  }, [project, ppq, meterMap]);
  const bars = useMemo(() => barLines(ppq, meterMap, endTick), [ppq, meterMap, endTick]);
  const width = endTick * k;

  useTimelineZoom(scrollRef, pxPerQuarter);

  // Fit the song (and loop region), at least four bars, into the visible lanes.
  const fitSong = () => {
    const el = scrollRef.current;
    if (!el) return;
    const end = Math.max(songEndTick(project), project.loopRegion?.endTick ?? 0, barToTick(ppq, meterMap, 4));
    setZoom((el.clientWidth - headerW - 32) / (end / ppq));
    el.scrollLeft = 0;
  };

  const loopsPanel = useView((s) => s.loopsPanel);
  const playPanel = useView((s) => s.playPanel);
  const follows = useProject((s) => s.project.view?.automationFollows !== false);
  const [addingTrack, setAddingTrack] = useState(false);

  return (
    <div className="timeline-area">
    <div className="timeline-wrap">
    <div className="timeline" ref={scrollRef} onPointerDownCapture={() => setFocus("timeline")}>
      <div className="timeline-content" style={{ width: headerW + width }}>
        <Grid bars={bars} k={k} ppq={ppq} />
        <div className="header-gutter">
          <div style={{ width: headerW }} />
        </div>

        <div className="row ruler-row">
          <div className="row-header zoom">
            <button
              className="add-track-button"
              aria-haspopup="dialog"
              aria-expanded={addingTrack}
              title="Add an instrument or drum track"
              onClick={() => setAddingTrack(true)}
            >
              + Add Track
            </button>
            <label className="snap" title="Snap clips to the grid">
              <span className="snap-label">Snap</span>
              <select value={snap} aria-label="Snap" onChange={(e) => setSnap(e.target.value as SnapMode)}>
                <option value="bar">Bar</option>
                <option value="beat">Beat</option>
                <option value="16th">1/16</option>
                <option value="off">Off</option>
              </select>
            </label>
            <button
              className={`ghost follow-toggle ${follows ? "on" : ""}`}
              aria-pressed={follows}
              aria-label="Automation follows clips"
              title={follows ? "Automation follows clips: moving, copying or pasting a clip takes the automation under it. Click to leave automation in place." : "Automation stays put when clips move. Click to make it follow clips."}
              onClick={() => setAutomationFollows(!follows)}
            >
              <FollowIcon />
            </button>
          </div>
          <Ruler project={project} bars={bars} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to mark a section (Intro, Verse…). Click a section for options; double-click to rename.">Sections</div>
          <SectionLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a tempo change. Click a value to edit it; clear it to remove.">
            Tempo
            <TempoTap />
          </div>
          <TempoLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="Double-click the lane to add a time signature change. Click a value to edit it; clear it to remove.">Signature</div>
          <MeterLane project={project} k={k} />
        </div>
        <div className="row lane-row">
          <div className="row-header label" title="The song's key. Double-click the lane to change key from that bar; click a key to edit or remove it.">Key</div>
          <KeyLane project={project} k={k} />
        </div>

        <TrackLanes project={project} k={k} width={width} />

        <Playhead k={k} scrollRef={scrollRef} />
      </div>
    </div>
    <ZoomControls className="floating" fits="the song" onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)} onFit={fitSong} />
    </div>
    {addingTrack && <InstrumentCard onClose={() => setAddingTrack(false)} />}
    {loopsPanel && <LoopsPanel />}
    {playPanel && <PlayPanel />}
    {/* The shelf docks on the right, as in the loop editor (PianoRoll.tsx). */}
    <ArrangeShelf />
    </div>
  );
}
