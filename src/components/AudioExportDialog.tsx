// Progress while audio export renders (with Cancel), then on iPhone/iPad a
// Share button: the share sheet only opens from a fresh tap (audioExport.ts).

import { useEffect, useRef } from "react";
import { cancelAudioExport, discardRenderedAudio, shareRenderedAudio, useAudioExport } from "../state/audioExport";
import { t } from "../i18n";

export function AudioExportDialog() {
  const state = useAudioExport();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), [state.phase]);
  if (state.phase === "idle") return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // keep editor shortcuts out
    if (e.key !== "Escape") return;
    if (state.phase === "rendering") cancelAudioExport();
    else discardRenderedAudio();
  };

  if (state.phase === "rendering") {
    const percent = Math.round(state.progress * 100);
    return (
      <div className="overlay" onKeyDown={onKeyDown}>
        <div className="choice-dialog audio-export" role="dialog" aria-modal="true" aria-labelledby="audio-export-title">
          <h2 id="audio-export-title">{state.title}</h2>
          <progress max={100} value={percent} aria-labelledby="audio-export-title" aria-valuetext={`${percent}%`} />
          <p aria-live="polite">{state.cancelling ? t("Cancelling…") : t("Rendering audio… {percent}%", { percent })}</p>
          <div className="name-dialog-buttons">
            <button ref={first} type="button" onClick={cancelAudioExport} disabled={state.cancelling}>
              {t("Cancel")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" onKeyDown={onKeyDown}>
      <div className="choice-dialog audio-export" role="dialog" aria-modal="true" aria-labelledby="audio-export-title" aria-describedby="audio-export-ready">
        <h2 id="audio-export-title">{state.kind === "bank" ? t("Bank ready") : t("Audio ready")}</h2>
        <p id="audio-export-ready">{t("{fileName} is ready to share: send it to Files, AirDrop or another app.", { fileName: state.fileName })}</p>
        <div className="name-dialog-buttons">
          <button type="button" onClick={discardRenderedAudio}>
            {t("Close")}
          </button>
          <button ref={first} type="button" className="primary" onClick={() => void shareRenderedAudio()}>
            {t("Share…")}
          </button>
        </div>
      </div>
    </div>
  );
}
