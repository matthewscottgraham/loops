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
import { t, tn } from "../../i18n";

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
                edit(t("Rename bus"), (d) => renameBus(d, bus.id, name));
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <span className="bus-name" title={t("Double-click to rename")} onDoubleClick={() => setRenaming(true)}>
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
            aria-label={t("{bus} volume", { bus: bus.name })}
            aria-valuetext={formatDb(bus.volume)}
            title={t("Volume {db} (double-click to reset)", { db: formatDb(bus.volume) })}
            onChange={(e) => edit(t("Bus volume"), (d) => setBusVolume(d, bus.id, Number(e.target.value)), { coalesceKey: `bus-vol:${bus.id}` })}
            onDoubleClick={() => edit(t("Bus volume"), (d) => setBusVolume(d, bus.id, 1))}
          />
          <button
            className={`ms auto ${automated ? "flagged" : ""} ${open ? "on" : ""}`}
            onClick={() => toggleAutomation(bus.id)}
            aria-label={t("Automation for {bus}: filters and echo", { bus: bus.name })}
            aria-expanded={open}
            title={open ? t("Hide {bus}'s lanes", { bus: bus.name }) : t("Show {bus}'s lanes", { bus: bus.name })}
          >
            A
          </button>
          <button
            className="ghost auto-more"
            aria-label={t("Options for {bus}", { bus: bus.name })}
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
                  { label: t("Rename"), onSelect: () => setRenaming(true) },
                  "separator",
                  { label: t("Delete bus"), onSelect: () => edit(t("Delete bus"), (d) => removeBus(d, bus.id)), danger: true, title: t("Its tracks go straight to the master") },
                ]}
                onClose={() => setAt(null)}
              />
            </Popover>
          )}
        </div>
        <div className="lane master-lane">
          {!open && <span className="master-hint">{tracks ? tn("{n} track · A for filters and echo", "{n} tracks · A for filters and echo", tracks) : t("No tracks yet: choose it in a track's ⋯ menu")}</span>}
        </div>
      </div>
      {lanes.map((param, slot) => (
        <AutomationLane key={param} owner={view} param={param} slot={slot} lanes={lanes} k={k} width={width} />
      ))}
    </>
  );
}
