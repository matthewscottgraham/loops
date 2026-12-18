// The metronome in the transport: a toggle (K), and a menu beside it for
// the count-in and the click's volume. Settings live in state/metronome.ts.

import { useId, useRef, useState } from "react";
import { MAX_COUNT_IN_BARS, setMetronome, toggleMetronome, useMetronome } from "../../state/metronome";
import { CaretIcon, MetronomeIcon } from "../Icons";
import { Popover } from "../Popover";
import { levelFill } from "../rangeFill";
import { t, tn } from "../../i18n";

const COUNT_IN_CHOICES = Array.from({ length: MAX_COUNT_IN_BARS + 1 }, (_, bars) => bars);
const countInLabel = (bars: number) => (bars === 0 ? t("Off") : tn("{n} bar", "{n} bars", bars));

export function MetronomeControl() {
  const { enabled, countInBars } = useMetronome();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const title = countInBars > 0 ? t("Metronome (K); count-in {countIn}", { countIn: countInLabel(countInBars) }) : t("Metronome (K)");

  return (
    <div className="metronome-control">
      <button
        className={`metronome-toggle ${enabled ? "on" : ""}`}
        onClick={toggleMetronome}
        title={title}
        aria-label={t("Metronome")}
        aria-pressed={enabled}
      >
        <MetronomeIcon />
      </button>
      <button
        ref={menuButton}
        className={`metronome-menu-button ${at ? "open" : ""} ${countInBars > 0 ? "flagged" : ""}`}
        aria-label={t("Metronome options: count-in and click volume")}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title={t("Count-in and click volume")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 6 });
        }}
      >
        <CaretIcon size={10} />
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={menuButton.current}>
          <div className="metronome-panel" role="dialog" aria-label={t("Metronome options")}>
            <MetronomeOptions />
          </div>
        </Popover>
      )}
    </div>
  );
}

/** Count-in and click volume: in the menu beside the toggle, and in Settings. */
export function MetronomeOptions() {
  const { volume, countInBars } = useMetronome();
  const percent = Math.round(volume * 100);
  const countInId = useId();
  return (
    <>
      <div className="metronome-row">
        <span className="metronome-label" id={countInId}>
          {t("Count-in")}
        </span>
        <div className="segmented" role="group" aria-labelledby={countInId}>
          {COUNT_IN_CHOICES.map((bars) => (
            <button key={bars} className={countInBars === bars ? "on" : ""} aria-pressed={countInBars === bars} onClick={() => setMetronome({ countInBars: bars })}>
              {countInLabel(bars)}
            </button>
          ))}
        </div>
      </div>
      <p className="metronome-hint">{t("Clicks before Play starts the song, even with the metronome off.")}</p>
      <label className="metronome-row">
        <span className="metronome-label">{t("Click volume")}</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          aria-valuetext={`${percent}%`}
          style={levelFill(volume)}
          onChange={(e) => setMetronome({ volume: Number(e.target.value) })}
        />
      </label>
    </>
  );
}
