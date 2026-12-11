// Tempo changes: double-click to add, click to edit, clear to remove.

import { useState } from "react";
import { addTempoChange, removeTempoChange } from "../../model/actions";
import { bpmAt, snapToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { InlineEdit } from "../InlineEdit";
import { laneX } from "./laneX";

export function TempoLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const { ppq, meterMap, tempoMap } = project;

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        if (tempoMap.some((t) => t.tick === tick)) setEditing(tick);
        else setDraft(tick);
      }}
    >
      {draft !== null && (
        <InlineEdit
          value={String(bpmAt(tempoMap, draft))}
          style={{ left: draft * k }}
          onCancel={() => setDraft(null)}
          onCommit={(s) => {
            const tick = draft;
            setDraft(null);
            const v = Number(s);
            if (s.trim() !== "" && Number.isFinite(v) && v > 0) edit("Add tempo change", (d) => addTempoChange(d, tick, v));
          }}
        />
      )}
      {tempoMap.map((t) =>
        editing === t.tick ? (
          <InlineEdit
            key={t.tick}
            value={String(t.bpm)}
            style={{ left: t.tick * k }}
            onCancel={() => setEditing(null)}
            onCommit={(s) => {
              setEditing(null);
              if (s.trim() === "") {
                edit("Remove tempo change", (d) => removeTempoChange(d, t.tick));
                return;
              }
              const v = Number(s);
              if (Number.isFinite(v) && v > 0) edit("Change tempo", (d) => addTempoChange(d, t.tick, v));
            }}
          />
        ) : (
          <button
            key={t.tick}
            className="marker"
            style={{ left: t.tick * k }}
            onClick={() => setEditing(t.tick)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {Math.round(t.bpm * 100) / 100}
            <span className="unit">bpm</span>
          </button>
        ),
      )}
    </div>
  );
}
