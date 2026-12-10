import { useRef, useState } from "react";
import { setMasterVolume, setMeterAt, setTempoAt, toggleLoop } from "../model/actions";
import { bpmAt, formatPosition, formatSeconds, tickToPosition, tickToSeconds } from "../model/time";
import { useProject } from "../state/project";
import { togglePlay, stop, useTransport } from "../state/transport";
import { parseMeter } from "./InlineEdit";
import { LoopIcon, PlayIcon, RedoIcon, StopIcon, UndoIcon } from "./Icons";
import { levelFill } from "./rangeFill";

export function Transport() {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const past = useProject((s) => s.past);
  const future = useProject((s) => s.future);
  const undo = useProject((s) => s.undo);
  const redo = useProject((s) => s.redo);
  const { status, playing, cursorTick } = useTransport();
  const ready = status.state === "ready";

  // Tempo/meter fields edit the values in effect at the cursor.
  const pos = tickToPosition(project.ppq, project.meterMap, cursorTick);
  const bpm = bpmAt(project.tempoMap, cursorTick);
  const looping = project.loopRegion?.enabled ?? false;

  return (
    <header className="transport">
      <div className="group">
        <button className="icon" onClick={() => stop()} disabled={!ready} title="Stop (returns to cursor; again for start)" aria-label="Stop">
          <StopIcon size={12} />
        </button>
        <button className={`icon play ${playing ? "on" : ""}`} onClick={togglePlay} disabled={!ready} title="Play / Stop (Space)" aria-label="Play">
          <PlayIcon size={13} />
        </button>
        <button className={`toggle ${looping ? "on" : ""}`} onClick={() => edit("Toggle loop", toggleLoop)} title="Loop region (L)">
          <LoopIcon /> Loop
        </button>
      </div>

      <span className="divider" />

      <div className="group">
        <NumberField
          label="BPM"
          value={bpm}
          format={(v) => String(Math.round(v * 100) / 100)}
          parse={(s) => {
            const v = Number(s);
            return Number.isFinite(v) && v > 0 ? v : null;
          }}
          onCommit={(v) => edit("Change tempo", (d) => setTempoAt(d, cursorTick, v))}
          title="Tempo at the cursor"
        />
        <TapTempo onTempo={(v) => edit("Tap tempo", (d) => setTempoAt(d, cursorTick, v), { coalesceKey: "tap" })} />
        <button className="ghost small" onClick={() => edit("Halve tempo", (d) => setTempoAt(d, cursorTick, bpm / 2))} title="Halve the tempo at the cursor">
          ½
        </button>
        <button className="ghost small" onClick={() => edit("Double tempo", (d) => setTempoAt(d, cursorTick, bpm * 2))} title="Double the tempo at the cursor">
          2×
        </button>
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
        <button className="icon ghost" disabled={!past.length} onClick={undo} title={past.length ? `Undo ${past[past.length - 1].label} (⌘Z)` : "Undo"}>
          <UndoIcon />
        </button>
        <button className="icon ghost" disabled={!future.length} onClick={redo} title={future.length ? `Redo ${future[0].label} (⇧⌘Z)` : "Redo"}>
          <RedoIcon />
        </button>
      </div>


      <label className="field master">
        Master
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={project.master.volume}
          style={levelFill(project.master.volume)}
          onChange={(e) => edit("Master volume", (d) => setMasterVolume(d, Number(e.target.value)), { coalesceKey: "master" })}
        />
        <LevelMeter />
      </label>

      <span className={`status ${status.state}`} title={status.state === "error" ? status.message : status.state === "ready" ? [status.device, status.soundfont].filter(Boolean).join(" · ") : undefined}>
        {status.state === "loading" && "Loading SoundFont…"}
        {status.state === "ready" &&
          [status.device, status.sampleRate && `${status.sampleRate / 1000} kHz`, status.soundfont].filter(Boolean).join(" · ")}
        {status.state === "error" && `Audio error: ${status.message}`}
      </span>
    </header>
  );
}

/** Tap along to set the tempo: the average of the last few taps (a pause of 2 seconds starts over). */
function TapTempo({ onTempo }: { onTempo: (bpm: number) => void }) {
  const taps = useRef<number[]>([]);
  const [count, setCount] = useState(0);
  const tap = () => {
    const now = performance.now();
    const last = taps.current[taps.current.length - 1];
    if (last === undefined || now - last > 2000) taps.current = [];
    taps.current = [...taps.current, now].slice(-6);
    setCount(taps.current.length);
    if (taps.current.length < 2) return;
    const span = taps.current[taps.current.length - 1] - taps.current[0];
    const bpm = (60000 * (taps.current.length - 1)) / span;
    onTempo(Math.round(bpm * 10) / 10);
  };
  return (
    <button
      className="small tap"
      onPointerDown={(e) => {
        // Taps count on press, not release, so they land on the beat.
        e.preventDefault();
        tap();
      }}
      title={count === 1 ? "Keep tapping…" : "Tap along to set the tempo at the cursor"}
    >
      Tap
    </button>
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

interface NumberFieldProps<T> {
  label: string;
  value: T;
  format: (v: T) => string;
  parse: (s: string) => T | null;
  onCommit: (v: T) => void;
  title?: string;
}

/** Text field that shows `value` and commits a parsed value on Enter/blur. */
function NumberField<T>({ label, value, format, parse, onCommit, title }: NumberFieldProps<T>) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parse(draft);
    if (v !== null) onCommit(v);
    setDraft(null);
  };
  return (
    <label className="field" title={title}>
      {label}
      <input
        type="text"
        value={draft ?? format(value)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(null);
            requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
          }
        }}
      />
    </label>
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
