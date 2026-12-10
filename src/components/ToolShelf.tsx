// The piano roll's tool shelf (left edge) and the cards its tools open.
// Select and Draw are modes; Chord, Quantize and Key & scale open a card
// with their controls, docked beside the shelf (the grid narrows) until closed.

import type { ReactNode } from "react";
import { ROLL_GRIDS, type RollGrid } from "../model/notes";
import { NOTE_NAMES, SCALES } from "../model/scales";
import { closeCard, noteEdits, setDrawMode, setGrid, toggleCard, toggleScaleSnap, useRoll, type RollCard, type RollTarget } from "../state/roll";
import { ChordCard } from "./ChordCard";
import { ChordIcon, CloseIcon, KeyIcon, PencilIcon, PointerIcon, QuantizeIcon } from "./Icons";

const CARD_TITLES: Record<RollCard, string> = { chord: "Chord", quantize: "Quantize", key: "Key & scale" };

export function ToolShelf({ isDrum }: { isDrum: boolean }) {
  const drawMode = useRoll((s) => s.drawMode);
  const card = useRoll((s) => s.card);
  return (
    <div className="tool-shelf" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      <ShelfButton label="Select" hint="Drag to select, double-click to add a note" active={!drawMode} onClick={() => setDrawMode(false)}>
        <PointerIcon size={15} />
      </ShelfButton>
      <ShelfButton label="Draw (B)" hint="Click empty space to add notes" active={drawMode} onClick={() => setDrawMode(true)}>
        <PencilIcon size={15} />
      </ShelfButton>
      <span className="shelf-sep" />
      {!isDrum && (
        <ShelfButton label="Chord" hint="Add chords and arpeggios" active={card === "chord"} onClick={() => toggleCard("chord")}>
          <ChordIcon size={15} />
        </ShelfButton>
      )}
      <ShelfButton label="Quantize" hint="Snap notes to the grid" active={card === "quantize"} onClick={() => toggleCard("quantize")}>
        <QuantizeIcon size={15} />
      </ShelfButton>
      {!isDrum && (
        <ShelfButton label="Key & scale" hint="Highlight a scale and keep notes in key" active={card === "key"} onClick={() => toggleCard("key")}>
          <KeyIcon size={15} />
        </ShelfButton>
      )}
    </div>
  );
}

function ShelfButton({ label, hint, active, onClick, children }: { label: string; hint: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className={`shelf-button ${active ? "on" : ""}`} onClick={onClick} title={`${label}: ${hint}`} aria-label={label} aria-pressed={active}>
      {children}
    </button>
  );
}

/** The open tool's card, docked between the shelf and the keyboard (drum tracks have no chord or key tools). */
export function ToolCard({ target }: { target: RollTarget }) {
  const card = useRoll((s) => s.card);
  if (!card || (target.track.isDrum && card !== "quantize")) return null;
  return (
    <section className="tool-card" aria-label={CARD_TITLES[card]}>
      <header>
        <h3>{CARD_TITLES[card]}</h3>
        <button className="small ghost" onClick={closeCard} title="Close (Esc)" aria-label="Close">
          <CloseIcon size={12} />
        </button>
      </header>
      {card === "chord" && <ChordCard target={target} />}
      {card === "quantize" && <QuantizeCard />}
      {card === "key" && <KeyCard target={target} />}
    </section>
  );
}

function GridSelect() {
  const grid = useRoll((s) => s.grid);
  return (
    <select value={grid} onChange={(e) => setGrid(e.target.value as RollGrid)} aria-label="Grid">
      {ROLL_GRIDS.map((g) => (
        <option key={g} value={g}>
          {g === "off" ? "Off" : g}
        </option>
      ))}
    </select>
  );
}

function QuantizeCard() {
  const any = useRoll((s) => s.selectedNoteIds.length > 0);
  return (
    <div className="card-body">
      <div className="card-grid">
        <span className="card-label">Grid</span>
        <span className="card-controls">
          <GridSelect />
        </span>
      </div>
      <p className="card-note">{any ? "Acts on the selected notes." : "Nothing selected: acts on every note in the loop."}</p>
      <div className="card-actions">
        <button onClick={() => noteEdits.quantize(false)} title="Q">
          Starts <kbd>Q</kbd>
        </button>
        <button onClick={() => noteEdits.quantize(true)} title="⇧Q">
          Starts and lengths <kbd>⇧Q</kbd>
        </button>
      </div>
    </div>
  );
}

function KeyCard({ target }: { target: RollTarget }) {
  const key = target.project.key;
  const scaleSnap = useRoll((s) => s.scaleSnap);
  return (
    <div className="card-body">
      <div className="card-grid">
        <span className="card-label">Key</span>
        <span className="card-controls">
          <select
            value={key ? String(key.root) : ""}
            onChange={(e) => noteEdits.setKey(e.target.value === "" ? null : { root: Number(e.target.value), scale: key?.scale ?? "major" })}
            aria-label="Key"
          >
            <option value="">None</option>
            {NOTE_NAMES.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </select>
          {key && (
            <select className="grow" value={key.scale} onChange={(e) => noteEdits.setKey({ root: key.root, scale: e.target.value })} aria-label="Scale">
              {Object.entries(SCALES).map(([id, s]) => (
                <option key={id} value={id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </span>
      </div>
      <label className={`inline-check ${key ? "" : "disabled"}`}>
        <input type="checkbox" checked={scaleSnap} disabled={!key} onChange={toggleScaleSnap} />
        Snap new and moved notes to the scale
      </label>
      <p className="card-note">{key ? "Notes outside the scale show on darker rows. The key applies to the whole project." : "Choose a key to highlight its scale and get its chords in the Chord tool."}</p>
    </div>
  );
}

export { GridSelect };
