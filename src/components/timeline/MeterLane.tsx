// Time signature changes: double-click to add, click to edit, clear to remove.

import { useState } from "react";
import { addMeterChange, removeMeterChange } from "../../model/actions";
import { barToTick, meterAtBar, snapToBar, tickToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { InlineEdit, parseMeter } from "../InlineEdit";
import { laneX } from "./laneX";

export function MeterLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const { ppq, meterMap } = project;

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        const bar = tickToBar(ppq, meterMap, snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k));
        if (meterMap.some((m) => m.bar === bar)) setEditing(bar);
        else setDraft(bar);
      }}
    >
      {draft !== null && (
        <InlineEdit
          value={(({ num, den }) => `${num}/${den}`)(meterAtBar(meterMap, draft))}
          style={{ left: barToTick(ppq, meterMap, draft) * k }}
          onCancel={() => setDraft(null)}
          onCommit={(s) => {
            const bar = draft;
            setDraft(null);
            const v = parseMeter(s);
            if (v) edit("Add time signature", (d) => addMeterChange(d, bar, v.num, v.den));
          }}
        />
      )}
      {meterMap.map((m) => {
        const left = barToTick(ppq, meterMap, m.bar) * k;
        return editing === m.bar ? (
          <InlineEdit
            key={m.bar}
            value={`${m.num}/${m.den}`}
            style={{ left }}
            onCancel={() => setEditing(null)}
            onCommit={(s) => {
              setEditing(null);
              if (s.trim() === "") {
                edit("Remove time signature", (d) => removeMeterChange(d, m.bar));
                return;
              }
              const v = parseMeter(s);
              if (v) edit("Change time signature", (d) => addMeterChange(d, m.bar, v.num, v.den));
            }}
          />
        ) : (
          <button key={m.bar} className="marker" style={{ left }} onClick={() => setEditing(m.bar)} onDoubleClick={(e) => e.stopPropagation()}>
            {m.num}/{m.den}
          </button>
        );
      })}
    </div>
  );
}
