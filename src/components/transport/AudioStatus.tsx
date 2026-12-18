// The audio engine's state as a small badge: a dot when all is well, words
// while loading or when audio has failed. It opens the details and the
// SoundFont choices, so a failure is visible and has a way out.

import { useRef, useState } from "react";
import type { EngineStatus } from "../../engine/types";
import { soundfontCommands } from "../../state/soundfont";
import { useTransport } from "../../state/transport";
import { Popover } from "../Popover";
import { t } from "../../i18n";

const summary = (s: EngineStatus) =>
  s.state === "loading" ? t("Loading sounds…") : s.state === "error" ? t("No audio") : t("Audio ready");

export function AudioStatus() {
  const status = useTransport((s) => s.status);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // The toggle button, so the popover leaves presses on it to the button's own click.
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setAt(null);
  const pick = (action: () => unknown) => () => {
    close();
    action();
  };

  return (
    <>
      <button
        className={`audio-status ${status.state}`}
        aria-label={summary(status)}
        aria-expanded={!!at}
        title={t("{status}: click for details", { status: summary(status) })}
        ref={button}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.right - 260, y: r.bottom + 6 });
        }}
      >
        <span className="audio-dot" aria-hidden />
        {status.state !== "ready" && <span className="audio-label">{summary(status)}</span>}
      </button>
      {at && (
        <Popover at={at} onClose={close} anchor={button.current}>
          <div className="audio-panel" role="dialog" aria-label={t("Audio")}>
            <div className="audio-panel-title">{summary(status)}</div>
            {status.state === "ready" && (
              <dl>
                <dt>{t("Output")}</dt>
                <dd>{status.device}</dd>
                {status.sampleRate > 0 && (
                  <>
                    <dt>{t("Rate")}</dt>
                    <dd>{status.sampleRate / 1000} kHz</dd>
                  </>
                )}
                <dt>{t("Sounds")}</dt>
                <dd>{status.soundfont || t("Built-in")}</dd>
              </dl>
            )}
            {status.state === "error" && <p className="audio-error">{status.message}</p>}
            {status.state === "loading" && <p className="audio-note">{t("Playback starts once it's loaded.")}</p>}
            <div className="audio-actions">
              <button onClick={pick(soundfontCommands.choose)}>{t("Choose SoundFont…")}</button>
              <button onClick={pick(soundfontCommands.useBundled)}>{t("Use built-in")}</button>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}
