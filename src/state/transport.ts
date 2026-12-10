// Transport state and engine synchronisation.
//
// The engine reports its tick ~30x/second; between reports the UI
// extrapolates using the tempo map so the playhead moves smoothly.

import { create } from "zustand";
import { engine, onMenu } from "../engine/api";
import type { EngineStatus } from "../engine/types";
import { compileProject } from "../model/compile";
import { bpmAt } from "../model/time";
import { useProject } from "./project";

interface TransportState {
  status: EngineStatus;
  playing: boolean;
  /** Where playback starts, and returns to on stop. */
  cursorTick: number;
  /** Interpolated playhead position, updated every animation frame while playing. */
  displayTick: number;
}

export const useTransport = create<TransportState>()(() => ({
  status: { state: "loading" },
  playing: false,
  cursorTick: 0,
  displayTick: 0,
}));

const set = useTransport.setState;
const get = useTransport.getState;

let lastEngineTick = 0;
let lastEngineAt = 0;
/** Engine events that arrive just after a local play/stop can be stale. */
let lastLocalCommandAt = 0;
const STALE_MS = 300;
/** Never extrapolate further than this past the last engine report. */
const MAX_EXTRAPOLATE_MS = 120;

export async function play() {
  if (get().playing || get().status.state !== "ready") return;
  lastLocalCommandAt = performance.now();
  lastEngineTick = get().cursorTick;
  lastEngineAt = performance.now();
  set({ playing: true });
  await engine.play();
  startAnimation();
}

/** Stop, returning to the cursor. Stopping while stopped returns to the start. */
export async function stop() {
  lastLocalCommandAt = performance.now();
  const wasPlaying = get().playing;
  const cursorTick = wasPlaying ? get().cursorTick : 0;
  set({ playing: false, cursorTick, displayTick: cursorTick });
  await engine.stop();
  await engine.seek(cursorTick);
}

export const togglePlay = () => (get().playing ? stop() : play());

/** Move the playhead (and the return-to point). Works while playing. */
export async function seek(tick: number) {
  const t = Math.max(0, Math.round(tick));
  lastEngineTick = t;
  lastEngineAt = performance.now();
  set({ cursorTick: t, displayTick: t });
  await engine.seek(t);
}

let rafId = 0;
function startAnimation() {
  cancelAnimationFrame(rafId);
  const frame = () => {
    if (!get().playing) return;
    const { project } = useProject.getState();
    const elapsed = Math.min(performance.now() - lastEngineAt, MAX_EXTRAPOLATE_MS);
    let tick = lastEngineTick + (elapsed * bpmAt(project.tempoMap, lastEngineTick) * project.ppq) / 60000;
    const lr = project.loopRegion;
    if (lr?.enabled && lastEngineTick < lr.endTick && tick >= lr.endTick) {
      tick = lr.startTick + (tick - lr.endTick);
    }
    set({ displayTick: tick });
    rafId = requestAnimationFrame(frame);
  };
  rafId = requestAnimationFrame(frame);
}

let initialised = false;

/** Wire the project store and engine together. Call once at startup. */
export function initTransport() {
  if (initialised) return;
  initialised = true;

  // Send the compiled project whenever it changes (at most once per frame).
  let pending = false;
  const push = () => {
    pending = false;
    engine.setPlaybackModel(compileProject(useProject.getState().project));
  };
  push();
  useProject.subscribe((s, prev) => {
    if (s.project !== prev.project && !pending) {
      pending = true;
      requestAnimationFrame(push);
    }
  });

  const poll = async () => {
    const status = await engine.status();
    set({ status });
    if (status.state === "loading") setTimeout(poll, 250);
  };
  poll();

  engine.onTransport((e) => {
    lastEngineTick = e.tick;
    lastEngineAt = performance.now();
    const recentLocal = performance.now() - lastLocalCommandAt < STALE_MS;
    if (recentLocal) return;
    if (!e.playing && get().playing) {
      // The engine stopped by itself (end of song).
      stop();
    }
  });

  onMenu((id) => {
    if (id === "undo") useProject.getState().undo();
    if (id === "redo") useProject.getState().redo();
  });
}
