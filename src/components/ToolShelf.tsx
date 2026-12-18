// The piano roll's tool shelf (right edge) and the Chord card it opens.
// There are no tool modes (useRollGestures.ts): the shelf holds Chord, which
// opens a card docked beside it (the grid narrows) until closed. The Chords
// view keeps the card open (narrower, no close button) and needs no shelf;
// drum tracks have neither. Notes always snap to the Grid setting.

import type { ReactNode } from "react";
import { gridLabel, ROLL_GRIDS, type RollGrid } from "../model/notes";
import { closeCard, setGrid, toggleCard, useRoll, type RollTarget } from "../state/roll";
import { ChordCard } from "./ChordCard";
import { ChordIcon, CloseIcon } from "./Icons";
import { t } from "../i18n";

export function ToolShelf({ isDrum }: { isDrum: boolean }) {
  const card = useRoll((s) => s.card);
  const chordsView = useRoll((s) => s.chordView === "chords");
  if (isDrum || chordsView) return null;
  return (
    <div className="tool-shelf" role="toolbar" aria-label={t("Tools")} aria-orientation="vertical">
      <ShelfButton label={t("Chord")} hint={t("Add chords and arpeggios")} active={card === "chord"} onClick={() => toggleCard("chord")}>
        <ChordIcon size={15} />
      </ShelfButton>
    </div>
  );
}

export function ShelfButton({ label, hint, active, onClick, children }: { label: string; hint: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className={`shelf-button ${active ? "on" : ""}`} onClick={onClick} title={`${label}: ${hint}`} aria-label={label} aria-pressed={active}>
      {children}
    </button>
  );
}

/** The Chord card, docked between the shelf and the keyboard (drum tracks have no Chord tool). */
export function ToolCard({ target }: { target: RollTarget }) {
  const card = useRoll((s) => s.card);
  const chordsView = useRoll((s) => s.chordView === "chords");
  if (!card || target.track.isDrum) return null;
  return (
    <section className={`tool-card ${chordsView ? "narrow" : ""}`} aria-label={t("Chord")}>
      <header>
        <h3>{t("Chord")}</h3>
        {!chordsView && (
          <button className="small ghost" onClick={closeCard} title={t("Close (Esc)")} aria-label={t("Close")}>
            <CloseIcon size={12} />
          </button>
        )}
      </header>
      <ChordCard target={target} />
    </section>
  );
}

function GridSelect() {
  const grid = useRoll((s) => s.grid);
  return (
    <select value={grid} onChange={(e) => setGrid(e.target.value as RollGrid)} aria-label={t("Grid")}>
      {ROLL_GRIDS.map((g) => (
        <option key={g} value={g}>
          {gridLabel(g)}
        </option>
      ))}
    </select>
  );
}

export { GridSelect };
