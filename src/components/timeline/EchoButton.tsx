// The echo lane's timing: a button showing how long each echo waits (as a
// note value), opening a panel to change that and how many repeats come back.
// The lane itself sets how much goes in.

import { useId, useRef, useState } from "react";
import { setEcho } from "../../model/actions";
import { ECHO_DEFAULT, ECHO_LIMITS, type EchoSettings } from "../../model/types";
import { ownerById } from "../../state/automation";
import { useProject } from "../../state/project";
import { Popover } from "../Popover";
import { levelFill } from "../rangeFill";
import { msg, t } from "../../i18n";

/** Note values, in quarter notes. */
export const ECHO_TIMES: { quarters: number; label: string; name: string }[] = [
  { quarters: 0.25, label: "1/16", name: msg("sixteenth") },
  { quarters: 1 / 3, label: "1/8T", name: msg("eighth triplet") },
  { quarters: 0.5, label: "1/8", name: msg("eighth") },
  { quarters: 0.75, label: "1/8.", name: msg("dotted eighth") },
  { quarters: 1, label: "1/4", name: msg("quarter") },
  { quarters: 1.5, label: "1/4.", name: msg("dotted quarter") },
  { quarters: 2, label: "1/2", name: msg("half") },
];

const timeFor = (quarters: number) => ECHO_TIMES.find((t) => Math.abs(t.quarters - quarters) < 1e-3);
/** A time as shown: its note value, or beats for one set elsewhere. */
export const echoTimeLabel = (quarters: number) => timeFor(quarters)?.label ?? `${+quarters.toFixed(2)}♩`;

/** The echo timing of the master or a bus, by lane owner id. */
const useEcho = (ownerId: string): EchoSettings => useProject((s) => (ownerById(s.project, ownerId) as { echo?: EchoSettings } | undefined)?.echo) ?? ECHO_DEFAULT;

export function EchoButton({ ownerId }: { ownerId: string }) {
  const echo = useEcho(ownerId);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = echoTimeLabel(echo.quarters);
  return (
    <>
      <button
        ref={button}
        className={`ghost echo-time ${at ? "open" : ""}`}
        aria-label={t("Echo timing: {time}, repeats {repeats}%", { time: timeFor(echo.quarters) ? t(timeFor(echo.quarters)!.name) : label, repeats: Math.round(echo.feedback * 100) })}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title={t("Echo time and repeats")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        {label}
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={button.current}>
          <div className="metronome-panel echo-panel" role="dialog" aria-label={t("Echo")}>
            <EchoOptions ownerId={ownerId} />
          </div>
        </Popover>
      )}
    </>
  );
}

function EchoOptions({ ownerId }: { ownerId: string }) {
  const echo = useEcho(ownerId);
  const edit = useProject((s) => s.edit);
  const change = (label: string, c: Partial<EchoSettings>, coalesceKey?: string) =>
    edit(
      label,
      (d) => {
        const owner = ownerById(d, ownerId);
        if (owner && !("isDrum" in owner)) setEcho(owner, c);
      },
      coalesceKey ? { coalesceKey } : undefined,
    );
  const timeId = useId();
  const repeats = Math.round(echo.feedback * 100);
  return (
    <>
      <div className="metronome-row">
        <span className="metronome-label" id={timeId}>
          {t("Time")}
        </span>
        <div className="segmented" role="group" aria-labelledby={timeId}>
          {ECHO_TIMES.map((time) => {
            const on = Math.abs(time.quarters - echo.quarters) < 1e-3;
            return (
              <button key={time.label} className={on ? "on" : ""} aria-pressed={on} aria-label={t(time.name)} title={t(time.name)} onClick={() => change(t("Echo time"), { quarters: time.quarters })}>
                {time.label}
              </button>
            );
          })}
        </div>
      </div>
      <label className="metronome-row">
        <span className="metronome-label">{t("Repeats")}</span>
        <span className="echo-slider">
          <input
            type="range"
            min={0}
            max={ECHO_LIMITS.maxFeedback}
            step={0.01}
            value={echo.feedback}
            aria-valuetext={`${repeats}%`}
            style={levelFill(echo.feedback / ECHO_LIMITS.maxFeedback)}
            onChange={(e) => change(t("Echo repeats"), { feedback: Number(e.target.value) }, `echo-repeats:${ownerId}`)}
          />
          <span className="echo-value">{repeats}%</span>
        </span>
      </label>
    </>
  );
}
