// The song's key and key changes, edited in a popover.

import { useState } from "react";
import { keyAt } from "../../model/keys";
import { setSongKey } from "../../model/loopKeys";
import { NOTE_NAMES, SCALES, keyName, noteName, type Key } from "../../model/scales";
import { snapToBar, tickToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { Popover } from "../Popover";
import { laneX } from "./laneX";
import { t } from "../../i18n";

export function KeyLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [open, setOpen] = useState<{ tick: number; at: { x: number; y: number } } | null>(null);
  const { ppq, meterMap } = project;
  const changes = project.keyChanges ?? [];
  const openAt = (tick: number, el: HTMLElement | null, x: number, y: number) => {
    const r = el?.getBoundingClientRect();
    setOpen({ tick, at: r ? { x: r.left, y: r.bottom + 4 } : { x, y: y + 8 } });
  };
  const markers = [{ tick: 0, key: project.key }, ...changes.map((c) => ({ tick: c.tick, key: { root: c.root, scale: c.scale } }))];

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest(".marker")) return;
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        openAt(tick, null, e.clientX, e.clientY);
      }}
    >
      {markers.map((m) => (
        <button
          key={m.tick}
          className={`marker key-marker ${m.key ? "" : "unset"} ${open?.tick === m.tick ? "on" : ""}`}
          style={{ left: m.tick * k }}
          onClick={(e) => openAt(m.tick, e.currentTarget, e.clientX, e.clientY)}
          onDoubleClick={(e) => e.stopPropagation()}
          title={m.tick === 0 ? t("The song's key: click to change it") : t("Key change: click to edit or remove it")}
        >
          {m.key ? keyName(m.key) : t("No key")}
        </button>
      ))}
      {open && (
        <Popover at={open.at} onClose={() => setOpen(null)}>
          <KeyEditor
            tick={open.tick}
            project={project}
            onChange={(key) => edit(open.tick === 0 ? t("Change key") : t("Key change"), (d) => setSongKey(d, open.tick, key))}
            onRemove={() => {
              edit(t("Remove key change"), (d) => setSongKey(d, open.tick, null));
              setOpen(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function KeyEditor({ tick, project, onChange, onRemove }: { tick: number; project: Project; onChange: (key: Key | null) => void; onRemove: () => void }) {
  const isStart = tick === 0;
  const exists = isStart || (project.keyChanges ?? []).some((c) => c.tick === tick);
  // A new change starts from the key already playing there.
  const key = keyAt(project, tick);
  const bar = tickToBar(project.ppq, project.meterMap, tick) + 1;
  return (
    <div className="marker-editor">
      <div className="marker-editor-title">{isStart ? t("Song key") : exists ? t("Key from bar {bar}", { bar }) : t("New key from bar {bar}", { bar })}</div>
      <div className="marker-editor-row">
        <select
          value={key ? String(key.root) : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : { root: Number(e.target.value), scale: key?.scale ?? "major" })}
          aria-label={t("Key")}
        >
          {isStart && <option value="">{t("None")}</option>}
          {NOTE_NAMES.map((n, i) => (
            <option key={n} value={i}>
              {noteName(i)}
            </option>
          ))}
        </select>
        <select value={key?.scale ?? "major"} disabled={!key} onChange={(e) => key && onChange({ root: key.root, scale: e.target.value })} aria-label={t("Scale")}>
          {Object.entries(SCALES).map(([id, sc]) => (
            <option key={id} value={id}>
              {t(sc.name)}
            </option>
          ))}
        </select>
      </div>
      {!isStart && exists && (
        <button className="danger-text" onClick={onRemove}>
          {t("Remove key change")}
        </button>
      )}
      {!exists && <p className="marker-editor-note">{t("Pick a different key to add the change.")}</p>}
    </div>
  );
}
