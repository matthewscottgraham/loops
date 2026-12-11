import { useRef, useState } from "react";
import { setMasterVolume, setMeterAt, toggleLoop } from "../model/actions";
import { formatPosition, formatSeconds, tickToPosition, tickToSeconds } from "../model/time";
import { useProject } from "../state/project";
import { togglePlay, stop, useTransport } from "../state/transport";
import { parseMeter } from "./InlineEdit";
import { shareInsteadOfSave } from "../files/io";
import { selectedClips } from "../state/clipEdits";
import { fileCommands } from "../state/document";
import { useRoll } from "../state/roll";
import { LoopIcon, PlayIcon, RedoIcon, ShareIcon, StopIcon, UndoIcon } from "./Icons";
import { Menu, Popover } from "./Popover";
import { FileMenuButton } from "./CommandBar";
import { levelFill } from "./rangeFill";
import { AudioStatus } from "./transport/AudioStatus";
import { NumberField } from "./transport/NumberField";
import { TempoField } from "./transport/TempoField";

export function Transport() {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const past = useProject((s) => s.past);
  const future = useProject((s) => s.future);
  const undo = useProject((s) => s.undo);
  const redo = useProject((s) => s.redo);
  const { status, playing, cursorTick } = useTransport();
  const ready = status.state === "ready";

  // The time signature field edits the one in effect at the cursor.
  const pos = tickToPosition(project.ppq, project.meterMap, cursorTick);
  const looping = project.loopRegion?.enabled ?? false;

  return (
    <header className="transport">
      <div className="group">
        <button className="icon stop" onClick={() => stop()} disabled={!ready} title="Stop (returns to cursor; again for start)" aria-label="Stop">
          <StopIcon size={12} />
        </button>
        <button className={`icon play ${playing ? "on" : ""}`} onClick={togglePlay} disabled={!ready} title="Play / Stop (Space)" aria-label="Play" aria-pressed={playing}>
          <PlayIcon size={15} />
        </button>
        <button className={`loop-toggle ${looping ? "active" : ""}`} onClick={() => edit("Toggle loop", toggleLoop)} title="Loop region (L)" aria-label="Loop" aria-pressed={looping}>
          <LoopIcon /> <span className="loop-label">Loop</span>
        </button>
      </div>

      <span className="divider" />

      <div className="group">
        <TempoField />
        <NumberField
          label="Sig"
          value={pos.meter}
          format={(m) => `${m.num}/${m.den}`}
          parse={parseMeter}
          onCommit={(m) => edit("Change time signature", (d) => setMeterAt(d, pos.bar, m.num, m.den))}
          title="Time signature at the cursor"
        />
      </div>

      <Position />

      <div className="group">
        <button className="icon ghost" disabled={!past.length} onClick={undo} title={past.length ? `Undo ${past[past.length - 1].label} (⌘Z)` : "Undo"} aria-label="Undo">
          <UndoIcon />
        </button>
        <button className="icon ghost" disabled={!future.length} onClick={redo} title={future.length ? `Redo ${future[0].label} (⇧⌘Z)` : "Redo"} aria-label="Redo">
          <RedoIcon />
        </button>
        {shareInsteadOfSave && <FileMenuButton />}
        {shareInsteadOfSave && <ShareButton />}
      </div>

      <label className="field master">
        <span className="master-label">Master</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={project.master.volume}
          aria-label="Master volume"
          style={levelFill(project.master.volume)}
          onChange={(e) => edit("Master volume", (d) => setMasterVolume(d, Number(e.target.value)), { coalesceKey: "master" })}
        />
        <LevelMeter />
      </label>

      <AudioStatus />
    </header>
  );
}

/**
 * iPhone/iPad have no File menu: this sends the project or a MIDI export
 * through the share sheet, e.g. AirDrop to the Mac.
 */
function ShareButton() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const hasClips = useProject((s) => s.project.clips.length > 0);
  const hasRegion = useProject((s) => !!s.project.loopRegion && s.project.loopRegion.endTick > s.project.loopRegion.startTick);
  // Read when the menu opens (that re-renders): the clip open in the piano roll, else the selection.
  const hasLoop = !!useRoll.getState().clipId || selectedClips().length > 0;
  const close = () => setAt(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        className="icon ghost"
        aria-label="Share"
        aria-haspopup="menu"
        aria-expanded={!!at}
        title="Send the project or a MIDI file to another device"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <ShareIcon />
      </button>
      {at && (
        <Popover at={at} onClose={close} anchor={button.current}>
          <Menu
            onClose={close}
            items={[
              { label: "Project (.loops)", onSelect: fileCommands.shareProject, title: "Opens in Loops on the Mac" },
              "separator",
              { label: "Song as MIDI", onSelect: fileCommands.exportMidi, disabled: !hasClips },
              { label: "Selected loop as MIDI", onSelect: () => fileCommands.exportLoop(), disabled: !hasLoop },
              { label: "Loop region as MIDI", onSelect: fileCommands.exportRegion, disabled: !hasRegion || !hasClips },
            ]}
          />
        </Popover>
      )}
    </>
  );
}

function Position() {
  const project = useProject((s) => s.project);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const pos = tickToPosition(project.ppq, project.meterMap, tick);
  return (
    <div className="position">
      <span className="bars">{formatPosition(pos, project.ppq)}</span>
      <span className="secs">{formatSeconds(tickToSeconds(project.ppq, project.tempoMap, tick))}</span>
    </div>
  );
}

/** Output level, −60 dBFS to 0 dBFS; turns red when clipping. */
function LevelMeter() {
  const level = useTransport((s) => s.level);
  const db = level > 0 ? 20 * Math.log10(level) : -Infinity;
  const fill = Math.max(0, Math.min(1, (db + 60) / 60));
  return (
    <div className="meter" title={Number.isFinite(db) ? `${db.toFixed(1)} dBFS` : "silent"}>
      <div className={`meter-fill ${level >= 1 ? "clip" : ""}`} style={{ width: `${fill * 100}%` }} />
    </div>
  );
}
