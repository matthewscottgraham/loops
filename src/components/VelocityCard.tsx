// The piano roll's Velocity panel: align how hard notes are played. Soft,
// Regular and Loud set every note it applies to — the selected ones, or the
// whole loop when nothing is selected — to one velocity; the slider sets any
// other value. The velocity lane under the grid shapes them note by note.

import { noteEdits, selectedNotes, useRoll, VELOCITY_PRESETS, type RollTarget } from "../state/roll";
import { t, tn } from "../i18n";

export function VelocityCard({ target }: { target: RollTarget }) {
  // Follows the selection, so what the buttons apply to stays right.
  useRoll((s) => s.selectedNoteIds);
  const velocity = useRoll((s) => s.velocity);
  const selected = selectedNotes().length;
  const count = selected || target.pattern.notes.length;

  return (
    <div className="card-body">
      <div className="card-section">
        <div className="card-label">{selected ? tn("{n} note selected", "{n} notes selected", selected) : t("Whole loop")}</div>
        <div className="segmented full">
          {VELOCITY_PRESETS.map((p) => (
            <button
              key={p.value}
              className={velocity === p.value ? "on" : ""}
              aria-pressed={velocity === p.value}
              disabled={!count}
              title={t("Velocity {n}", { n: p.value })}
              onClick={() => noteEdits.alignVelocity(p.value)}
            >
              {t(p.label)}
            </button>
          ))}
        </div>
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
            onChange={(e) => noteEdits.alignVelocity(Number(e.target.value), true)}
          />
          <span className="card-value">{velocity}</span>
        </span>
      </div>

      <p className="card-note">{count ? t("Drag in the velocity lane to shape notes one by one.") : t("Draw some notes first.")}</p>
    </div>
  );
}
