// The tempo field, with Tap, halve and double in a menu beside it, so the
// transport shows one tempo control instead of four.

import { useRef, useState } from "react";
import { setTempoAt } from "../../model/actions";
import { bpmAt } from "../../model/time";
import { useProject } from "../../state/project";
import { useTransport } from "../../state/transport";
import { CaretIcon } from "../Icons";
import { Popover } from "../Popover";
import { NumberField } from "./NumberField";

const formatBpm = (v: number) => String(Math.round(v * 100) / 100);
const parseBpm = (s: string) => {
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
};

/** Edits the tempo in effect at the cursor. */
export function TempoField() {
  const tempoMap = useProject((s) => s.project.tempoMap);
  const edit = useProject((s) => s.edit);
  const cursorTick = useTransport((s) => s.cursorTick);
  const bpm = bpmAt(tempoMap, cursorTick);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // The toggle button, so the popover leaves presses on it to the button's own click.
  const button = useRef<HTMLButtonElement>(null);
  const setTempo = (label: string, v: number, coalesceKey?: string) =>
    edit(label, (d) => setTempoAt(d, cursorTick, v), coalesceKey ? { coalesceKey } : undefined);

  return (
    <>
      <NumberField
        label="BPM"
        value={bpm}
        format={formatBpm}
        parse={parseBpm}
        onCommit={(v) => setTempo("Change tempo", v)}
        title="Tempo at the cursor"
        after={
          <button
            className={`ghost tempo-menu ${at ? "open" : ""}`}
            aria-label="Tap, halve or double the tempo"
            aria-expanded={!!at}
            title="Tap, halve or double the tempo"
            ref={button}
            onClick={(e) => {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setAt(at ? null : { x: r.left - 40, y: r.bottom + 6 });
            }}
          >
            <CaretIcon />
          </button>
        }
      />
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={button.current}>
          <div className="tempo-panel">
            <TapPad onTempo={(v) => setTempo("Tap tempo", v, "tap")} />
            <div className="tempo-steps">
              <button onClick={() => setTempo("Halve tempo", bpm / 2)} title="Halve the tempo at the cursor">
                ½ Half
              </button>
              <button onClick={() => setTempo("Double tempo", bpm * 2)} title="Double the tempo at the cursor">
                2× Double
              </button>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/** Tap along to set the tempo: the average of the last few taps (a pause of 2 seconds starts over). */
function TapPad({ onTempo }: { onTempo: (bpm: number) => void }) {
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
    onTempo(Math.round(((60000 * (taps.current.length - 1)) / span) * 10) / 10);
  };
  return (
    <button
      className="tap-pad"
      onPointerDown={(e) => {
        // Taps count on press, not release, so they land on the beat.
        e.preventDefault();
        tap();
      }}
      title="Tap along to set the tempo at the cursor"
    >
      Tap
      <span className="tap-hint">{count === 0 ? "in time with the beat" : count === 1 ? "keep tapping…" : `${count} taps`}</span>
    </button>
  );
}
