// Time signature changes, edited in a card (as the Key lane's are): double-click
// the lane to add one at a bar, click one to change or remove it.

import { useState } from "react";
import { addMeterChange, MAX_BEATS, removeMeterChange, VALID_DENS } from "../../model/actions";
import { barToTick, meterAtBar, snapToBar, tickToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { Popover } from "../Popover";
import { laneX } from "./laneX";
import { msg, t } from "../../i18n";

export function MeterLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [open, setOpen] = useState<{ bar: number; at: { x: number; y: number } } | null>(null);
  const { ppq, meterMap } = project;
  const openAt = (bar: number, el: HTMLElement | null, x: number, y: number) => {
    const r = el?.getBoundingClientRect();
    setOpen({ bar, at: r ? { x: r.left, y: r.bottom + 4 } : { x, y: y + 8 } });
  };

  return (
    <div
      className="lane marker-lane"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest(".marker")) return;
        const bar = tickToBar(ppq, meterMap, snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k));
        openAt(bar, null, e.clientX, e.clientY);
      }}
    >
      {meterMap.map((m) => (
        <button
          key={m.bar}
          className={`marker ${open?.bar === m.bar ? "on" : ""}`}
          style={{ left: barToTick(ppq, meterMap, m.bar) * k }}
          onClick={(e) => openAt(m.bar, e.currentTarget, e.clientX, e.clientY)}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-haspopup="dialog"
          aria-expanded={open?.bar === m.bar}
          title={m.bar === 0 ? t("The song's time signature: click to change it") : t("Time signature change: click to edit or remove it")}
        >
          {m.num}/{m.den}
        </button>
      ))}
      {open && (
        <Popover at={open.at} onClose={() => setOpen(null)}>
          <MeterEditor
            bar={open.bar}
            project={project}
            onChange={(num, den) => edit(open.bar === 0 ? t("Change time signature") : t("Time signature change"), (d) => addMeterChange(d, open.bar, num, den))}
            onRemove={() => {
              edit(t("Remove time signature"), (d) => removeMeterChange(d, open.bar));
              setOpen(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

const BEATS = Array.from({ length: MAX_BEATS }, (_, i) => i + 1);

function MeterEditor({ bar, project, onChange, onRemove }: { bar: number; project: Project; onChange: (num: number, den: number) => void; onRemove: () => void }) {
  const isStart = bar === 0;
  const exists = isStart || project.meterMap.some((m) => m.bar === bar);
  // A new change starts from the time signature already playing there.
  const { num, den } = meterAtBar(project.meterMap, bar);
  // Choosing what's already playing adds nothing.
  const change = (n: number, d: number) => {
    if (exists || n !== num || d !== den) onChange(n, d);
  };
  return (
    <div className="marker-editor">
      <div className="marker-editor-title">{isStart ? t("Song time signature") : exists ? t("Time signature from bar {bar}", { bar: bar + 1 }) : t("New time signature from bar {bar}", { bar: bar + 1 })}</div>
      <div className="marker-editor-row">
        <select value={num} onChange={(e) => change(Number(e.target.value), den)} aria-label={t("Beats in a bar")}>
          {BEATS.map((b) => (
            <option key={b} value={b}>
              {b} {b === 1 ? t("beat") : t("beats")}
            </option>
          ))}
        </select>
        <span className="marker-editor-sep" aria-hidden="true">
          /
        </span>
        <select value={den} onChange={(e) => change(num, Number(e.target.value))} aria-label={t("Beat note value")}>
          {VALID_DENS.map((d) => (
            <option key={d} value={d}>
              {NOTE_VALUES[d] ? t(NOTE_VALUES[d]) : `1/${d}`}
            </option>
          ))}
        </select>
      </div>
      {!isStart && exists && (
        <button className="danger-text" onClick={onRemove}>
          {t("Remove time signature change")}
        </button>
      )}
      {!exists && <p className="marker-editor-note">{t("Pick a different time signature to add the change.")}</p>}
    </div>
  );
}

/** How each beat value reads ("4" → quarter notes). */
const NOTE_VALUES: Record<number, string> = { 1: msg("Whole notes"), 2: msg("Halves"), 4: msg("Quarters"), 8: msg("Eighths"), 16: msg("Sixteenths"), 32: msg("32nds") };
