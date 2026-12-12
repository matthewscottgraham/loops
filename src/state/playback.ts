// What Play does: the song from the cursor, or, while a loop is open in the
// editor (the view switch's Loop), just that loop, round and round.

import { rollTarget, loopShown } from "./roll";
import { play, startAudition, stop, stopAudition, useTransport } from "./transport";

/** Play / Stop (the Play button and Space). */
export function togglePlayback() {
  const t = useTransport.getState();
  if (t.auditionClipId) return stopAudition();
  if (t.playing) return stop();
  const loop = loopShown() ? rollTarget() : null;
  return loop ? startAudition(loop.clip.id) : play();
}

/** Something is playing: the song or the open loop. */
export const usePlaying = () => useTransport((s) => s.playing || s.auditionClipId !== null);
