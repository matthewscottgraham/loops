// The piano roll's toolbar: loop name, linked clips, grid and loop length.
// What's drawn (other tracks, the key), and the grid with the loop length, each open a small card.
// On the desktop it also picks the editor (Notes, Chords, Steps) and closes
// it; on a phone those are in the top bar's view switch. Play loops this loop.

import { useEffect, useRef, useState } from "react";
import { barTicksFor, beatTicks, tickToPosition } from "../../model/time";
import { gridLabel } from "../../model/notes";
import { formatTranspose } from "../../model/clips";
import { clipEdits } from "../../state/clipEdits";
import { useCompact } from "../../compact";
import { keyAt } from "../../model/keys";
import { keyName } from "../../model/scales";
import { noteEdits, showSequence, toggleHighlightKey, toggleOtherTracks, useRoll, type RollTarget } from "../../state/roll";
import { CaretIcon, CloseIcon, LinkIcon } from "../Icons";
import { Popover } from "../Popover";
import { InlineEdit } from "../InlineEdit";
import { GridSelect } from "../ToolShelf";
import { EditorSwitch } from "../transport/ViewSwitch";
import { SourceBadge } from "../SourceBadge";

export function RollToolbar({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const [renaming, setRenaming] = useState(false);
  const [card, setCard] = useState<{ kind: "view" | "length"; at: { x: number; y: number }; anchor: HTMLElement } | null>(null);
  const toggleCard = (kind: "view" | "length", e: React.MouseEvent<HTMLElement>) => {
    if (card?.kind === kind) return setCard(null);
    const r = e.currentTarget.getBoundingClientRect();
    setCard({ kind, at: { x: r.left, y: r.bottom + 4 }, anchor: e.currentTarget });
  };
  const chordView = useRoll((s) => s.chordView);
  const showOthers = useRoll((s) => s.showOtherTracks);
  const grid = useRoll((s) => s.grid);
  const highlightKey = useRoll((s) => s.highlightKey);
  const key = track.isDrum ? null : keyAt(project, clip.startTick);
  // Both only apply to the notes of an instrument track (drums have the step grid).
  const othersApply = !track.isDrum && chordView === "notes";
  const keyApplies = !track.isDrum && chordView === "notes";
  const phone = useCompact();

  const linked = project.clips.filter((c) => c.patternId === pattern.id).length;
  const meter = tickToPosition(project.ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(project.ppq, meter);
  const beatT = beatTicks(project.ppq, meter.den);
  const bars = pattern.lengthTicks / barT;
  const barsLabel = Number.isInteger(bars) ? String(bars) : bars.toFixed(2).replace(/0$/, "");

  const setBars = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return;
    noteEdits.setLength(Math.max(beatT, Math.round((n * barT) / beatT) * beatT));
  };

  return (
    <div className="roll-toolbar">
      <div className="roll-toolbar-main">
      <span className="roll-title">
      <span className="roll-swatch" style={{ background: track.color }} />
      <span className="roll-track">{track.name}</span>
      <span className="roll-sep">/</span>
      {renaming ? (
        <InlineEdit
          value={pattern.name}
          width={140}
          style={{ position: "static" }}
          onCommit={(v) => {
            setRenaming(false);
            clipEdits.rename(pattern.id, v);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <span className="roll-name" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
          {pattern.name}
        </span>
      )}
      </span>
      {!phone && <EditorSwitch target={target} />}
      {!track.isDrum && (clip.transpose ?? 0) !== 0 && (
        <span className="roll-group linked-note" title="The notes here are the loop's own; this clip plays them transposed (audition does too). Change it from the clip's menu in the sequence.">
          Plays {formatTranspose(clip.transpose!)}
          <span className="linked-word"> in this clip</span>
        </span>
      )}
      <SourceBadge pattern={pattern} compact={phone} />
      {clip.muted && (
        <span className="roll-group linked-note" title="This clip is muted in the song; audition still plays it">
          Muted<span className="linked-word"> in the song</span>
        </span>
      )}

      {(othersApply || keyApplies) && (
        <button
          className={`roll-menu-button ${card?.kind === "view" ? "open" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={card?.kind === "view"}
          title="What's drawn behind the notes"
          onClick={(e) => toggleCard("view", e)}
        >
          View <CaretIcon />
        </button>
      )}

      <button
        className={`roll-menu-button roll-length ${card?.kind === "length" ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={card?.kind === "length"}
        aria-label={`Grid ${gridLabel(grid)}, loop length ${barsLabel} ${bars === 1 ? "bar" : "bars"}`}
        title="Change the grid or the loop length"
        onClick={(e) => toggleCard("length", e)}
      >
        <span className="roll-menu-label">Grid</span> {gridLabel(grid)}
        <span className="roll-menu-sep" aria-hidden="true">·</span>
        {barsLabel} {bars === 1 ? "bar" : "bars"} <CaretIcon />
      </button>


      {/* Links sit at the right: they're about the clip, not how the loop is drawn. */}
      {linked > 1 && (
        <span className="roll-group roll-linked">
          <span className="linked-note" title={`${linked} clips play this loop; edits change all of them`}>
            <LinkIcon size={12} /> {linked}<span className="linked-word"> linked</span>
          </span>
          <button onClick={noteEdits.makeUnique} title="Give this clip its own copy of the loop (⌘U)">
            Make unique
          </button>
        </span>
      )}
      </div>
      {!phone && (
        <div className="roll-toolbar-end">
          <button className="small ghost" onClick={showSequence} title="Close the editor (Esc, or E to bring it back)" aria-label="Close the editor">
            <CloseIcon size={12} />
          </button>
        </div>
      )}
      {card && (
        <Popover at={card.at} anchor={card.anchor} onClose={() => setCard(null)}>
          {card.kind === "view" ? (
            <div className="roll-card" role="dialog" aria-label="View">
              <div className="roll-card-title">Show</div>
              {othersApply && (
                <label title="Draw the notes other tracks play here, faintly, for reference">
                  <input type="checkbox" checked={showOthers} onChange={toggleOtherTracks} />
                  Other tracks
                </label>
              )}
              {keyApplies && (
                <label title={key ? `Shade the rows by the key here (${keyName(key)}): notes in it lighter, the rest darker` : undefined}>
                  <input type="checkbox" checked={highlightKey && key !== null} disabled={!key} onChange={toggleHighlightKey} />
                  Highlight key{key ? ` (${keyName(key)})` : ""}
                </label>
              )}
              {keyApplies && !key && <p className="roll-card-note">The song has no key here yet: set one in the Key lane.</p>}
            </div>
          ) : (
            <LengthCard bars={bars} label={barsLabel} onSet={setBars} />
          )}
        </Popover>
      )}
    </div>
  );
}

/** The grid, and the loop length in bars: − and + step a bar, or type one (fractions allowed). */
function LengthCard({ bars, label, onSet }: { bars: number; label: string; onSet: (bars: number) => void }) {
  const [text, setText] = useState(label);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(label), [label]);
  const commit = () => {
    const v = parseFloat(text);
    if (Number.isFinite(v) && v > 0 && v !== bars) onSet(v);
    else setText(label);
  };
  return (
    <div className="roll-card" role="dialog" aria-label="Grid and loop length">
      <label className="roll-card-field" title="Grid for drawing, moving and quantizing">
        <span className="roll-card-title">Grid</span>
        <GridSelect />
      </label>
      <div className="roll-card-title">Loop length</div>
      <div className="roll-card-row">
        <button className="small" onClick={() => onSet(bars - 1)} disabled={bars <= 1} aria-label="One bar shorter">
          −
        </button>
        <input
          ref={input}
          type="text"
          inputMode="decimal"
          value={text}
          aria-label="Bars"
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
        <span>{bars === 1 ? "bar" : "bars"}</span>
        <button className="small" onClick={() => onSet(Math.floor(bars) + 1)} aria-label="One bar longer">
          +
        </button>
      </div>
      <p className="roll-card-note">Or drag the end marker in the ruler for finer steps.</p>
    </div>
  );
}
