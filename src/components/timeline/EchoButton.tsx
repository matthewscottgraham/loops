// The echo lane's timing: a button showing how long each echo waits (as a
// note value), opening a panel to change that and how many repeats come back.
// The lane itself sets how much goes in.

import { useId, useRef, useState } from "react";
import { setEcho } from "../../model/actions";
import { ECHO_DEFAULT, ECHO_LIMITS } from "../../model/types";
import { useProject } from "../../state/project";
import { Popover } from "../Popover";
import { levelFill } from "../rangeFill";

/** Note values, in quarter notes. */
export const ECHO_TIMES: { quarters: number; label: string; name: string }[] = [
  { quarters: 0.25, label: "1/16", name: "sixteenth" },
  { quarters: 1 / 3, label: "1/8T", name: "eighth triplet" },
  { quarters: 0.5, label: "1/8", name: "eighth" },
  { quarters: 0.75, label: "1/8.", name: "dotted eighth" },
  { quarters: 1, label: "1/4", name: "quarter" },
  { quarters: 1.5, label: "1/4.", name: "dotted quarter" },
  { quarters: 2, label: "1/2", name: "half" },
];

const timeFor = (quarters: number) => ECHO_TIMES.find((t) => Math.abs(t.quarters - quarters) < 1e-3);
/** A time as shown: its note value, or beats for one set elsewhere. */
export const echoTimeLabel = (quarters: number) => timeFor(quarters)?.label ?? `${+quarters.toFixed(2)}♩`;

export function EchoButton() {
  const echo = useProject((s) => s.project.master.echo) ?? ECHO_DEFAULT;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = echoTimeLabel(echo.quarters);
  return (
    <>
      <button
        ref={button}
        className={`ghost echo-time ${at ? "open" : ""}`}
        aria-label={`Echo timing: ${timeFor(echo.quarters)?.name ?? label}, repeats ${Math.round(echo.feedback * 100)}%`}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title="Echo time and repeats"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        {label}
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={button.current}>
          <div className="metronome-panel echo-panel" role="dialog" aria-label="Echo">
            <EchoOptions />
          </div>
        </Popover>
      )}
    </>
  );
}

function EchoOptions() {
  const echo = useProject((s) => s.project.master.echo) ?? ECHO_DEFAULT;
  const edit = useProject((s) => s.edit);
  const timeId = useId();
  const repeats = Math.round(echo.feedback * 100);
  return (
    <>
      <div className="metronome-row">
        <span className="metronome-label" id={timeId}>
          Time
        </span>
        <div className="segmented" role="group" aria-labelledby={timeId}>
          {ECHO_TIMES.map((t) => {
            const on = Math.abs(t.quarters - echo.quarters) < 1e-3;
            return (
              <button key={t.label} className={on ? "on" : ""} aria-pressed={on} aria-label={t.name} title={t.name} onClick={() => edit("Echo time", (d) => setEcho(d, { quarters: t.quarters }))}>
                {t.label}
              </button>
            );
          })}
        </div>
      </div>
      <label className="metronome-row">
        <span className="metronome-label">Repeats</span>
        <span className="echo-slider">
          <input
            type="range"
            min={0}
            max={ECHO_LIMITS.maxFeedback}
            step={0.01}
            value={echo.feedback}
            aria-valuetext={`${repeats}%`}
            style={levelFill(echo.feedback / ECHO_LIMITS.maxFeedback)}
            onChange={(e) => edit("Echo repeats", (d) => setEcho(d, { feedback: Number(e.target.value) }), { coalesceKey: "echo-repeats" })}
          />
          <span className="echo-value">{repeats}%</span>
        </span>
      </label>
    </>
  );
}
