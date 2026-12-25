// The editor's Velocity panel: align how hard notes are played, and Humanize
// to vary them again a little. Soft, Regular and Loud set everything it
// applies to — the selected notes, or the whole loop when nothing is
// selected — to one velocity; the slider sets any other value. A drum loop's
// steps have no selection, so it picks a sound instead: every hit of it, or
// every step in the loop. The value is also the one new notes and steps are
// drawn with.

import { useEffect, useMemo, useState } from "react";
import { drumName } from "../model/drumKit";
import { HUMANIZE_VELOCITY, noteEdits, selectedNotes, useRoll, VELOCITY_PRESETS, type RollTarget } from "../state/roll";
import { coarsePointer } from "../compact";
import { t, tn } from "../i18n";

export function VelocityCard({ target }: { target: RollTarget }) {
  // Follows the selection, so what the buttons apply to stays right.
  useRoll((s) => s.selectedNoteIds);
  const velocity = useRoll((s) => s.velocity);
  const notes = target.pattern.notes;
  const isDrum = target.track.isDrum;
  const selected = isDrum ? 0 : selectedNotes().length;

  // Drums: the sounds this loop plays, in pitch order, plus All sounds.
  const [sound, setSound] = useState<number | "all">("all");
  const sounds = useMemo(() => (isDrum ? [...new Set(notes.map((n) => n.pitch))].sort((a, b) => a - b) : []), [isDrum, notes]);
  // Clearing a sound's last step (or opening another loop) takes its row away.
  useEffect(() => {
    if (sound !== "all" && !sounds.includes(sound)) setSound("all");
  }, [sounds, sound]);

  const pitch = isDrum && sound !== "all" ? sound : undefined;
  const count = pitch !== undefined ? notes.filter((n) => n.pitch === pitch).length : selected || notes.length;
  const align = (v: number, coalesce = false) => noteEdits.alignVelocity(v, { coalesce, pitch });

  return (
    <div className="card-body">
      <div className="card-section">
        {isDrum ? (
          <select value={sound} onChange={(e) => setSound(e.target.value === "all" ? "all" : Number(e.target.value))} aria-label={t("Sound")} title={t("Which hits this applies to")}>
            <option value="all">{t("All sounds")}</option>
            {sounds.map((p) => (
              <option key={p} value={p}>
                {drumName(p)}
              </option>
            ))}
          </select>
        ) : (
          <div className="card-label">{selected ? tn("{n} note selected", "{n} notes selected", selected) : t("Whole loop")}</div>
        )}
        <div className="segmented full">
          {VELOCITY_PRESETS.map((p) => (
            <button
              key={p.value}
              className={velocity === p.value ? "on" : ""}
              aria-pressed={velocity === p.value}
              disabled={!count}
              title={t("Velocity {n}", { n: p.value })}
              onClick={() => align(p.value)}
            >
              {t(p.label)}
            </button>
          ))}
        </div>
      </div>

      <div className="card-actions">
        <button disabled={!count} title={t("Vary them by up to {n} either way; press again for more", { n: HUMANIZE_VELOCITY })} onClick={() => noteEdits.humanizeVelocity({ pitch })}>
          {t("Humanize")}
        </button>
      </div>

      <div className="card-grid">
        <span className="card-label">{t("Set to")}</span>
        <span className="card-controls">
          <input
            type="range"
            min={1}
            max={127}
            value={velocity}
            disabled={!count}
            aria-label={t("Velocity")}
            onChange={(e) => align(Number(e.target.value), true)}
          />
          <span className="card-value">{velocity}</span>
        </span>
      </div>

      <p className="card-note">{count ? hint(isDrum) : isDrum ? t("Set some steps first.") : t("Draw some notes first.")}</p>
    </div>
  );
}

/** How to shape them one by one, once they're aligned. */
const hint = (isDrum: boolean) =>
  isDrum
    ? coarsePointer
      ? t("Long press a step for accent or soft.")
      : t("Right-click a step for accent or soft.")
    : t("Drag in the velocity lane to shape notes one by one.");
