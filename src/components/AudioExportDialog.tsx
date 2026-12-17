// Progress while audio export renders (with Cancel), then on iPhone/iPad a
// Share button: the share sheet only opens from a fresh tap (audioExport.ts).

import { useEffect, useRef } from "react";
import { cancelAudioExport, discardRenderedAudio, shareRenderedAudio, useAudioExport } from "../state/audioExport";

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
          <p aria-live="polite">{state.cancelling ? "Cancelling…" : `Rendering audio… ${percent}%`}</p>
          <div className="name-dialog-buttons">
            <button ref={first} type="button" onClick={cancelAudioExport} disabled={state.cancelling}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" onKeyDown={onKeyDown}>
      <div className="choice-dialog audio-export" role="dialog" aria-modal="true" aria-labelledby="audio-export-title" aria-describedby="audio-export-ready">
        <h2 id="audio-export-title">{state.kind === "bank" ? "Bank ready" : "Audio ready"}</h2>
        <p id="audio-export-ready">{state.fileName} is ready to share: send it to Files, AirDrop or another app.</p>
        <div className="name-dialog-buttons">
          <button type="button" onClick={discardRenderedAudio}>
            Close
          </button>
          <button ref={first} type="button" className="primary" onClick={() => void shareRenderedAudio()}>
            Share…
          </button>
        </div>
      </div>
    </div>
  );
}
