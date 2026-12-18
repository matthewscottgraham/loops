// A bus's row above the master's: its name, volume and automation button (A),
// and when open its low-pass, high-pass and echo lanes. Tracks pick a bus in
// their ⋯ menu; the bus's effects work on those tracks only.

import { useState } from "react";
import { removeBus, renameBus, setBusVolume } from "../../model/buses";
import { formatDb } from "../../model/gm";
import { MASTER_PARAMS, lanePoints } from "../../model/automation";
import type { Bus, Project } from "../../model/types";
import { openLanes, toggleAutomation } from "../../state/automation";
import { useProject } from "../../state/project";
import { MoreIcon } from "../Icons";
import { InlineEdit } from "../InlineEdit";
import { Menu, Popover } from "../Popover";
import { levelFill } from "../rangeFill";
import { AutomationLane, type LaneOwnerView } from "./AutomationLane";

export function BusLanes({ project, bus, k, width }: { project: Project; bus: Bus; k: number; width: number }) {
  const edit = useProject((s) => s.edit);
  const [renaming, setRenaming] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const lanes = openLanes(project, bus.id);
  const open = !!project.view?.lanes?.[bus.id];
  const automated = MASTER_PARAMS.some((p) => lanePoints(bus, p).length > 0);
  const tracks = project.tracks.filter((t) => t.busId === bus.id).length;
  const view: LaneOwnerView = { id: bus.id, owner: bus, name: bus.name, color: "var(--muted)" };
  return (
    <>
      <div className="row master-row bus-row">
        <div className="row-header label master-header bus-header">
          {renaming ? (
            <InlineEdit
              value={bus.name}
              width={90}
              onCommit={(name) => {
                setRenaming(false);
                edit("Rename bus", (d) => renameBus(d, bus.id, name));
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <span className="bus-name" title="Double-click to rename" onDoubleClick={() => setRenaming(true)}>
              {bus.name}
            </span>
          )}
          <input
            type="range"
            min={0}
            max={1}
            step={0.005}
            value={bus.volume}
            className="vol bus-vol"
            style={levelFill(bus.volume)}
            aria-label={`${bus.name} volume`}
            aria-valuetext={formatDb(bus.volume)}
            title={`Volume ${formatDb(bus.volume)} (double-click to reset)`}
            onChange={(e) => edit("Bus volume", (d) => setBusVolume(d, bus.id, Number(e.target.value)), { coalesceKey: `bus-vol:${bus.id}` })}
            onDoubleClick={() => edit("Bus volume", (d) => setBusVolume(d, bus.id, 1))}
          />
          <button
            className={`ms auto ${automated ? "flagged" : ""} ${open ? "on" : ""}`}
            onClick={() => toggleAutomation(bus.id)}
            aria-label={`Automation for ${bus.name}: filters and echo`}
            aria-expanded={open}
            title={`${open ? "Hide" : "Show"} ${bus.name}'s lanes`}
          >
            A
          </button>
          <button
            className="ghost auto-more"
            aria-label={`Options for ${bus.name}`}
            aria-haspopup="menu"
            aria-expanded={!!at}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setAt(at ? null : { x: r.left, y: r.bottom + 4 });
            }}
          >
            <MoreIcon />
          </button>
          {at && (
            <Popover at={at} onClose={() => setAt(null)}>
              <Menu
                items={[
                  { label: "Rename", onSelect: () => setRenaming(true) },
                  "separator",
                  { label: "Delete bus", onSelect: () => edit("Delete bus", (d) => removeBus(d, bus.id)), danger: true, title: "Its tracks go straight to the master" },
                ]}
                onClose={() => setAt(null)}
              />
            </Popover>
          )}
        </div>
        <div className="lane master-lane">
          {!open && <span className="master-hint">{tracks ? `${tracks} track${tracks === 1 ? "" : "s"} · A for filters and echo` : "No tracks yet: choose it in a track's ⋯ menu"}</span>}
        </div>
      </div>
      {lanes.map((param, slot) => (
        <AutomationLane key={param} owner={view} param={param} slot={slot} lanes={lanes} k={k} width={width} />
      ))}
    </>
  );
}
