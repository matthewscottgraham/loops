// Tap, halve and double the tempo, from a button on the Tempo track's header.
// They change the tempo in effect at the cursor; the Tempo lane edits the
// values themselves.

import { useRef, useState } from "react";
import { setTempoAt } from "../../model/actions";
import { bpmAt } from "../../model/time";
import { useProject } from "../../state/project";
import { useTransport } from "../../state/transport";
import { Popover } from "../Popover";
import { t } from "../../i18n";

/** The Tempo header's Tap button and its panel. */
export function TempoTap() {
  const edit = useProject((s) => s.edit);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // The toggle button, so the popover leaves presses on it to the button's own click.
  const button = useRef<HTMLButtonElement>(null);
  // Read when used, so each change lands on the tempo at the cursor right now.
  const setTempo = (label: string, v: (bpm: number) => number, coalesceKey?: string) => {
    const tick = useTransport.getState().cursorTick;
    const bpm = bpmAt(useProject.getState().project.tempoMap, tick);
    edit(label, (d) => setTempoAt(d, tick, v(bpm)), coalesceKey ? { coalesceKey } : undefined);
  };

  return (
    <>
      <button
        ref={button}
        className={`small ghost tempo-tap ${at ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title={t("Tap, halve or double the tempo at the cursor")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 6 });
        }}
      >
        {t("Tap")}
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={button.current}>
          <div className="tempo-panel">
            <TapPad onTempo={(v) => setTempo(t("Tap tempo"), () => v, "tap")} />
            <div className="tempo-steps">
              <button onClick={() => setTempo(t("Halve tempo"), (b) => b / 2)} title={t("Halve the tempo at the cursor")}>
                {t("½ Half")}
              </button>
              <button onClick={() => setTempo(t("Double tempo"), (b) => b * 2)} title={t("Double the tempo at the cursor")}>
                {t("2× Double")}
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
      title={t("Tap along to set the tempo at the cursor")}
    >
      {t("Tap")}
      <span className="tap-hint">{count === 0 ? t("in time with the beat") : count === 1 ? t("keep tapping…") : t("{n} taps", { n: count })}</span>
    </button>
  );
}
