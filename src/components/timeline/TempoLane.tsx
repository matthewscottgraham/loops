// Tempo changes: double-click to add, click to edit, clear to remove.

import { useState } from "react";
import { addTempoChange, removeTempoChange } from "../../model/actions";
import { bpmAt, snapToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { InlineEdit } from "../InlineEdit";
import { laneX } from "./laneX";
import { t } from "../../i18n";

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
            if (s.trim() !== "" && Number.isFinite(v) && v > 0) edit(t("Add tempo change"), (d) => addTempoChange(d, tick, v));
          }}
        />
      )}
      {tempoMap.map((change) =>
        editing === change.tick ? (
          <InlineEdit
            key={change.tick}
            value={String(change.bpm)}
            style={{ left: change.tick * k }}
            onCancel={() => setEditing(null)}
            onCommit={(s) => {
              setEditing(null);
              if (s.trim() === "") {
                edit(t("Remove tempo change"), (d) => removeTempoChange(d, change.tick));
                return;
              }
              const v = Number(s);
              if (Number.isFinite(v) && v > 0) edit(t("Change tempo"), (d) => addTempoChange(d, change.tick, v));
            }}
          />
        ) : (
          <button
            key={change.tick}
            className="marker"
            style={{ left: change.tick * k }}
            onClick={() => setEditing(change.tick)}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {Math.round(change.bpm * 100) / 100}
            <span className="unit">bpm</span>
          </button>
        ),
      )}
    </div>
  );
}
