// The metronome's settings: loaded from the engine (which remembers them
// between launches) and sent back as they change. They belong to the app,
// not the project, so they never touch undo or unsaved changes.

import { create } from "zustand";
import { engine } from "../engine/api";
import type { MetronomeSettings } from "../engine/types";

export const useMetronome = create<MetronomeSettings>()(() => ({ enabled: false, volume: 0.7, countInBars: 0 }));

/** Longest count-in offered, in bars (the engine allows the same). */
export const MAX_COUNT_IN_BARS = 2;

/** Sends to the engine at most this often while a slider is dragged (the last value always goes). */
const SEND_EVERY_MS = 80;
let timer: ReturnType<typeof setTimeout> | undefined;
let unsent = false;

function send() {
  void engine.setMetronome(useMetronome.getState());
}

function sendSoon() {
  if (timer) {
    unsent = true;
    return;
  }
  send();
  timer = setTimeout(() => {
    timer = undefined;
    if (unsent) {
      unsent = false;
      sendSoon();
    }
  }, SEND_EVERY_MS);
}

/** Change some of the settings; the engine hears at once (throttled while dragging). */
export function setMetronome(change: Partial<MetronomeSettings>) {
  useMetronome.setState(change);
  sendSoon();
}

export const toggleMetronome = () => setMetronome({ enabled: !useMetronome.getState().enabled });

/** Load the settings the engine kept. Call once at startup. */
export async function initMetronome() {
  useMetronome.setState(await engine.metronome(), true);
}
