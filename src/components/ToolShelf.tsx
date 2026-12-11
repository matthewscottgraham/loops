// The piano roll's tool shelf (left edge) and the cards its tools open.
// Select and Draw are modes; Chord, Quantize and Key & scale open a card
// with their controls, docked beside the shelf (the grid narrows) until closed.

import type { ReactNode } from "react";
import { keyAt } from "../model/keys";
import { ROLL_GRIDS, type RollGrid } from "../model/notes";
import { NOTE_NAMES, SCALES } from "../model/scales";
import { closeCard, noteEdits, setRollTool, setGrid, setGroove, setSwing, swingApplies, toggleCard, toggleScaleSnap, useRoll, type RollCard, type RollTarget } from "../state/roll";
import { levelFill } from "./rangeFill";
import { ChordCard } from "./ChordCard";
import { coarsePointer } from "../compact";
import { ChordIcon, CloseIcon, GrooveIcon, HandIcon, KeyIcon, PencilIcon, PointerIcon, QuantizeIcon } from "./Icons";

const CARD_TITLES: Record<RollCard, string> = { chord: "Chord", quantize: "Quantize", key: "Key & scale", groove: "Groove" };

export function ToolShelf({ isDrum }: { isDrum: boolean }) {
  const tool = useRoll((s) => s.tool);
  const card = useRoll((s) => s.card);
  return (
    <div className="tool-shelf" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      <ShelfButton label="Pan" hint="Drag to scroll; tap a note to select it, then drag it. Double-tap to add a note" active={tool === "pan"} onClick={() => setRollTool("pan")}>
        <HandIcon size={15} />
      </ShelfButton>
      <ShelfButton label="Select" hint="Drag to select, double-click to add a note" active={tool === "select"} onClick={() => setRollTool("select")}>
        <PointerIcon size={15} />
      </ShelfButton>
      <ShelfButton label={coarsePointer ? "Draw" : "Draw (B)"} hint="Click empty space to add notes" active={tool === "draw"} onClick={() => setRollTool("draw")}>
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
      <ShelfButton label="Groove" hint="Humanize timing and velocity, strum chords" active={card === "groove"} onClick={() => toggleCard("groove")}>
        <GrooveIcon size={15} />
      </ShelfButton>
      {!isDrum && (
        <ShelfButton label="Key & scale" hint="Highlight a scale and keep notes in key" active={card === "key"} onClick={() => toggleCard("key")}>
          <KeyIcon size={15} />
        </ShelfButton>
      )}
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

/** The open tool's card, docked between the shelf and the keyboard (drum tracks have no chord or key tools). */
export function ToolCard({ target }: { target: RollTarget }) {
  const card = useRoll((s) => s.card);
  if (!card || (target.track.isDrum && (card === "chord" || card === "key"))) return null;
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
      {card === "groove" && <GrooveCard target={target} />}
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

/** "Straight", "62%", "Triplet"… for a swing amount. */
const swingLabel = (s: number) => (s <= 0.505 ? "Straight" : Math.abs(s - 2 / 3) < 0.01 ? "Triplet feel" : `${Math.round(s * 100)}%`);

function QuantizeCard() {
  const any = useRoll((s) => s.selectedNoteIds.length > 0);
  const swing = useRoll((s) => s.swing);
  const grid = useRoll((s) => s.grid);
  const canSwing = swingApplies(grid);
  return (
    <div className="card-body">
      <div className="card-grid">
        <span className="card-label">Grid</span>
        <span className="card-controls">
          <GridSelect />
        </span>
        <span className="card-label">Swing</span>
        <span className="card-controls" title={canSwing ? "Pushes every second grid step late. 50% is straight; about 67% is a triplet shuffle." : "Swing needs a straight grid (not triplets or off)"}>
          <input
            type="range" min={0.5} max={0.75} step={0.01} value={swing}
            disabled={!canSwing}
            style={levelFill(swing, 0.5, 0.75)}
            onChange={(e) => setSwing(Number(e.target.value))}
            onDoubleClick={() => setSwing(0.5)}
            aria-label="Swing"
          />
          <span className="card-value">{swingLabel(swing)}</span>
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

function GrooveCard({ target }: { target: RollTarget }) {
  const any = useRoll((s) => s.selectedNoteIds.length > 0);
  const g = useRoll((s) => s.groove);
  const slider = (label: string, value: number, max: number, unit: string, onChange: (v: number) => void, title: string) => (
    <>
      <span className="card-label">{label}</span>
      <span className="card-controls" title={title}>
        <input type="range" min={0} max={max} step={1} value={value} style={levelFill(value, 0, max)} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
        <span className="card-value">
          {value}
          {unit}
        </span>
      </span>
    </>
  );
  return (
    <div className="card-body">
      <p className="card-note">{any ? "Acts on the selected notes." : "Nothing selected: acts on every note in the loop."}</p>
      <div className="card-section">
        <div className="card-grid">
          {slider("Timing", g.timingMs, 40, " ms", (v) => setGroove({ timingMs: v }), "Largest change to each note's start")}
          {slider("Velocity", g.velocity, 40, "", (v) => setGroove({ velocity: v }), "Largest change to each note's velocity")}
        </div>
        <div className="card-actions">
          <button onClick={noteEdits.humanize} title="Nudge each note a little, at random, so it sounds less mechanical">
            Humanize
          </button>
        </div>
      </div>
      {!target.track.isDrum && (
        <div className="card-section">
          <div className="card-grid">
            {slider("Strum", g.strumMs, 80, " ms", (v) => setGroove({ strumMs: v }), "Gap between the notes of a chord")}
            <span className="card-label">Direction</span>
            <span className="card-controls">
              <select value={g.strumDirection} onChange={(e) => setGroove({ strumDirection: e.target.value as "up" | "down" })} aria-label="Strum direction">
                <option value="up">Up (low to high)</option>
                <option value="down">Down (high to low)</option>
              </select>
            </span>
          </div>
          <div className="card-actions">
            <button onClick={noteEdits.strum} title="Spread notes that start together, like a strummed guitar">
              Strum
            </button>
          </div>
        </div>
      )}
      <p className="card-note">Swing lives in the Quantize tool.</p>
    </div>
  );
}

function KeyCard({ target }: { target: RollTarget }) {
  const key = keyAt(target.project, target.clip.startTick);
  const changes = (target.project.keyChanges ?? []).length > 0;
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
      <p className="card-note">{key
          ? changes
            ? "Notes outside the scale show on darker rows. This is the key where this clip starts; add or change key changes in the Key lane of the arrangement."
            : "Notes outside the scale show on darker rows. The key applies to the whole song; add key changes in the Key lane of the arrangement."
          : "Choose a key to highlight its scale and get its chords in the Chord tool."}</p>
    </div>
  );
}

export { GridSelect };
