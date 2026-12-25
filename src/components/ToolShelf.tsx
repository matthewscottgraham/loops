// The editor's tool shelf (right edge) and the cards it opens: Chord, and
// Velocity for aligning how hard notes play. There are no tool modes
// (useRollGestures.ts): a shelf button opens its card docked beside the shelf
// (the grid narrows) until closed. The Chords view keeps the Chord card open
// (narrower, no close button) and needs no shelf; a drum loop's step grid has
// Velocity but no Chord tool. Notes always snap to the Grid setting.

import type { ReactNode } from "react";
import { gridLabel, ROLL_GRIDS, type RollGrid } from "../model/notes";
import { closeCard, setGrid, toggleCard, useRoll, type RollCard, type RollTarget } from "../state/roll";
import { ChordCard } from "./ChordCard";
import { ChordIcon, CloseIcon, VelocityIcon } from "./Icons";
import { VelocityCard } from "./VelocityCard";
import { t } from "../i18n";

export function ToolShelf({ isDrum }: { isDrum: boolean }) {
  const card = useRoll((s) => s.card);
  const chordsView = useRoll((s) => s.chordView === "chords");
  if (chordsView) return null;
  return (
    <div className="tool-shelf" role="toolbar" aria-label={t("Tools")} aria-orientation="vertical">
      {!isDrum && (
        <ShelfButton label={t("Chord")} hint={t("Add chords and arpeggios")} active={card === "chord"} onClick={() => toggleCard("chord")}>
          <ChordIcon size={15} />
        </ShelfButton>
      )}
      <ShelfButton label={t("Velocity")} hint={isDrum ? t("Align how hard the steps hit") : t("Align how hard notes play")} active={card === "velocity"} onClick={() => toggleCard("velocity")}>
        <VelocityIcon size={15} />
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

/** A tool's card, docked between the shelf and the keyboard (a drum loop has Velocity only). */
export function ToolCard({ target }: { target: RollTarget }) {
  const card = useRoll((s) => s.card);
  const chordsView = useRoll((s) => s.chordView === "chords");
  if (!card || (target.track.isDrum && card !== "velocity")) return null;
  const narrow = chordsView && card === "chord";
  const title = cardTitle(card);
  return (
    <section className={`tool-card ${narrow ? "narrow" : ""}`} aria-label={title}>
      <header>
        <h3>{title}</h3>
        {!narrow && (
          <button className="small ghost" onClick={closeCard} title={t("Close (Esc)")} aria-label={t("Close")}>
            <CloseIcon size={12} />
          </button>
        )}
      </header>
      {card === "chord" ? <ChordCard target={target} /> : <VelocityCard target={target} />}
    </section>
  );
}

const cardTitle = (card: RollCard) => (card === "chord" ? t("Chord") : t("Velocity"));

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
