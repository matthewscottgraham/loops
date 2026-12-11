// Sounds a note while the pointer is on it (one at a time), unless the song
// or an audition is playing.

import { useCallback, useEffect, useRef } from "react";
import { engine } from "../../engine/api";
import { useTransport } from "../../state/transport";

export function useNotePreview(channel: number) {
  /** The pitch sounding now, if any (the keyboard highlights it). */
  const sounding = useRef<number | null>(null);

  const previewOff = useCallback(() => {
    if (sounding.current !== null) engine.previewNote(channel, sounding.current, 0, false);
    sounding.current = null;
  }, [channel]);

  const previewOn = useCallback(
    (pitch: number, velocity: number) => {
      if (sounding.current === pitch) return;
      previewOff();
      if (useTransport.getState().playing || useTransport.getState().auditionClipId) return;
      sounding.current = pitch;
      engine.previewNote(channel, pitch, velocity, true);
    },
    [channel, previewOff],
  );

  useEffect(() => previewOff, [previewOff]);

  return { previewOn, previewOff, sounding };
}
