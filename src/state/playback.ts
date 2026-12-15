// The two things that play: the song, from the top bar's Play and Space, and
// the loop open in the editor, round and round, from the editor's own Play
// and ⇧Space. Starting one stops the other.

import { loopShown, rollTarget } from "./roll";
import { play, startAudition, stop, stopAudition, useTransport } from "./transport";

/** Play / stop the whole song. */
export async function toggleSong() {
  if (useTransport.getState().playing) return stop();
  await stopAudition();
  return play();
}

/** Play / stop just the loop open in the editor. */
export function toggleLoopPlayback() {
  if (useTransport.getState().auditionClipId) return stopAudition();
  const loop = loopShown() ? rollTarget() : null;
  if (loop) return startAudition(loop.clip.id);
}

/** Space: stop whatever is playing, or play the song. */
export function togglePlayback() {
  return useTransport.getState().auditionClipId ? stopAudition() : toggleSong();
}
