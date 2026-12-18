// The master's row under the tracks: its automation button (A) and, when
// open, its low-pass, high-pass and echo lanes. They work on the whole mix,
// so they belong to no track.

import { MASTER_PARAMS, lanePoints } from "../../model/automation";
import { addBus } from "../../model/buses";
import { MASTER_ID, MAX_BUSES, type Project } from "../../model/types";
import { openLanes, toggleAutomation } from "../../state/automation";
import { useProject } from "../../state/project";
import { AutomationLane, type LaneOwnerView } from "./AutomationLane";

export function MasterLanes({ project, k, width }: { project: Project; k: number; width: number }) {
  const lanes = openLanes(project, MASTER_ID);
  const open = !!project.view?.lanes?.[MASTER_ID];
  const automated = MASTER_PARAMS.some((p) => lanePoints(project.master, p).length > 0);
  const view: LaneOwnerView = { id: MASTER_ID, owner: project.master, name: "Master", color: "var(--muted)" };
  const edit = useProject((s) => s.edit);
  const full = (project.buses?.length ?? 0) >= MAX_BUSES;
  return (
    <>
      <div className="row master-row">
        <div className="row-header label master-header">
          <span>Master</span>
          <button
            className="ghost add-bus"
            onClick={() => edit("Add bus", (d) => void addBus(d))}
            disabled={full}
            aria-label="Add a bus"
            title={full ? `A song can have ${MAX_BUSES} buses` : "Add a bus: tracks on it share its volume, filters and echo"}
          >
            + Bus
          </button>
          <button
            className={`ms auto ${automated ? "flagged" : ""} ${open ? "on" : ""}`}
            onClick={() => toggleAutomation(MASTER_ID)}
            aria-label="Automation for the master: filters and echo"
            aria-expanded={open}
            title={`${open ? "Hide" : "Show"} the master's lanes${automated ? ": the master has automation" : ""}`}
          >
            A
          </button>
        </div>
        <div className="lane master-lane">
          {!open && <span className="master-hint">{automated ? "Master automation (A to show)" : "Filters and echo on the whole mix: A to add lanes"}</span>}
        </div>
      </div>
      {lanes.map((param, slot) => (
        <AutomationLane key={param} owner={view} param={param} slot={slot} lanes={lanes} k={k} width={width} />
      ))}
    </>
  );
}
