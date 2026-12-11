// The piano roll's toolbar: loop name, linked clips, view switches, grid,
// loop length, audition and close.

import { useState } from "react";
import { barTicksFor, beatTicks, tickToPosition } from "../../model/time";
import { clipEdits } from "../../state/clipEdits";
import { closeRoll, noteEdits, setChordView, setDrumView, toggleOtherTracks, useRoll, type RollTarget } from "../../state/roll";
import { toggleAudition, useTransport } from "../../state/transport";
import { CloseIcon, LinkIcon, LoopIcon } from "../Icons";
import { InlineEdit } from "../InlineEdit";
import { GridSelect } from "../ToolShelf";

export function RollToolbar({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const auditioning = useTransport((s) => s.auditionClipId === clip.id);
  const ready = useTransport((s) => s.status.state === "ready");
  const [renaming, setRenaming] = useState(false);
  const [editingLength, setEditingLength] = useState(false);
  const drumView = useRoll((s) => s.drumView);
  const chordView = useRoll((s) => s.chordView);
  const showOthers = useRoll((s) => s.showOtherTracks);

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
      {linked > 1 && (
        <span className="roll-group">
          <span className="linked-note" title={`${linked} clips play this loop; edits change all of them`}>
            <LinkIcon size={12} /> {linked}<span className="linked-word"> linked</span>
          </span>
          <button onClick={noteEdits.makeUnique} title="Give this clip its own copy of the loop (⌘U)">
            Make unique
          </button>
        </span>
      )}

      {track.isDrum && (
        <span className="segmented" role="group" aria-label="Drum view">
          <button className={drumView === "steps" ? "on" : ""} onClick={() => setDrumView("steps")} title="A row per drum sound: click steps on and off">
            Steps
          </button>
          <button className={drumView === "roll" ? "on" : ""} onClick={() => setDrumView("roll")} title="The full piano roll, with lengths and free timing">
            Notes
          </button>
        </span>
      )}
      {!track.isDrum && (
        <span className="segmented" role="group" aria-label="Editor view">
          <button className={chordView === "notes" ? "on" : ""} onClick={() => setChordView("notes")} title="Edit the loop note by note">
            Notes
          </button>
          <button className={chordView === "chords" ? "on" : ""} onClick={() => setChordView("chords")} title="Lay out chords and set their rhythm">
            Chords
          </button>
        </span>
      )}
      {(track.isDrum ? drumView === "roll" : chordView === "notes") && (
        <label className="roll-group" title="Draw the notes other tracks play here, faintly, for reference">
          <input type="checkbox" checked={showOthers} onChange={toggleOtherTracks} />
          Other tracks
        </label>
      )}

      <label className="roll-group" title="Grid for drawing, moving and quantizing">
        Grid
        <GridSelect />
      </label>

      <span className="roll-group" title="Loop length; drag the marker in the ruler for finer steps">
        Length
        <button className="small" onClick={() => setBars(bars - 1)} disabled={bars <= 1}>
          −
        </button>
        {editingLength ? (
          <InlineEdit
            value={barsLabel}
            width={44}
            style={{ position: "static" }}
            onCommit={(v) => {
              setEditingLength(false);
              setBars(parseFloat(v));
            }}
            onCancel={() => setEditingLength(false)}
          />
        ) : (
          <span className="roll-length" onClick={() => setEditingLength(true)} title="Click to type a length in bars">
            {barsLabel} {bars === 1 ? "bar" : "bars"}
          </span>
        )}
        <button className="small" onClick={() => setBars(Math.floor(bars) + 1)}>
          +
        </button>
      </span>

      </div>
      <div className="roll-toolbar-end">
        <button className={auditioning ? "on" : ""} onClick={() => toggleAudition(clip.id)} disabled={!ready} title="Loop just this clip from its start (Space stops it)">
          <LoopIcon size={12} /> Audition
        </button>
        <button className="small ghost" onClick={closeRoll} title="Close the editor (Esc with nothing selected)" aria-label="Close the editor">
          <CloseIcon size={12} />
        </button>
      </div>
    </div>
  );
}
