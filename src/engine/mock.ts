// Silent stand-in for the Rust engine, used when the UI runs in a plain
// browser (vite dev server) for layout work. Simulates the transport only.

import type { EngineStatus, PlaybackModel, TransportEvent } from "./types";

let model: PlaybackModel | null = null;
let playing = false;
let tick = 0;
let last = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<(e: TransportEvent) => void>();

function bpmAt(t: number) {
  let bpm = model?.tempoMap[0]?.bpm ?? 120;
  for (const p of model?.tempoMap ?? []) if (p.tick <= t) bpm = p.bpm;
  return bpm;
}

function step() {
  const now = performance.now();
  const ppq = model?.ppq ?? 960;
  const prev = tick;
  tick += ((now - last) * bpmAt(tick) * ppq) / 60000;
  last = now;
  const lr = model?.loopRegion;
  if (lr && prev < lr.endTick && tick >= lr.endTick) tick = lr.startTick + (tick - lr.endTick);
  else if (!lr && model && model.endTick > 0 && tick >= model.endTick) {
    playing = false;
    tick = 0;
    clearInterval(timer);
  }
  listeners.forEach((l) => l({ playing, tick }));
}

export const mockEngine = {
  status: async (): Promise<EngineStatus> => ({ state: "ready", sampleRate: 0, device: "Browser preview (no audio)" }),
  setPlaybackModel: async (m: PlaybackModel) => {
    model = m;
  },
  play: async () => {
    if (playing) return;
    playing = true;
    last = performance.now();
    timer = setInterval(step, 33);
  },
  stop: async () => {
    playing = false;
    clearInterval(timer);
    listeners.forEach((l) => l({ playing, tick }));
  },
  seek: async (t: number) => {
    tick = t;
  },
  onTransport: async (cb: (e: TransportEvent) => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
