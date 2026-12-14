// The master's row under the tracks: its automation button (A) and, when
// open, its low-pass and high-pass filter lanes. The filters work on the
// whole mix, so they belong to no track.

import { MASTER_PARAMS, lanePoints } from "../../model/automation";
import { MASTER_ID, type Project } from "../../model/types";
import { openLanes, toggleAutomation } from "../../state/automation";
import { AutomationLane, type LaneOwnerView } from "./AutomationLane";

export function MasterLanes({ project, k, width }: { project: Project; k: number; width: number }) {
  const lanes = openLanes(project, MASTER_ID);
  const open = !!project.view?.lanes?.[MASTER_ID];
  const automated = MASTER_PARAMS.some((p) => lanePoints(project.master, p).length > 0);
  const view: LaneOwnerView = { id: MASTER_ID, owner: project.master, name: "Master", color: "var(--muted)" };
  return (
    <>
      <div className="row master-row">
        <div className="row-header label master-header">
          <span>Master</span>
          <button
            className={`ms auto ${automated ? "flagged" : ""} ${open ? "on" : ""}`}
            onClick={() => toggleAutomation(MASTER_ID)}
            aria-label="Automation for the master: low-pass and high-pass filters"
            aria-expanded={open}
            title={`${open ? "Hide" : "Show"} the master's filter lanes${automated ? ": the master has automation" : ""}`}
          >
            A
          </button>
        </div>
        <div className="lane master-lane">
          {!open && <span className="master-hint">{automated ? "Filter automation (A to show)" : "Filters on the whole mix: A to add a low-pass or high-pass sweep"}</span>}
        </div>
      </div>
      {lanes.map((param, slot) => (
        <AutomationLane key={param} owner={view} param={param} slot={slot} lanes={lanes} k={k} width={width} />
      ))}
    </>
  );
}
