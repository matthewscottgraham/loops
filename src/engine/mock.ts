// Silent stand-in for the Rust engine, used when the UI runs in a plain
// browser (vite dev server) for layout work. Simulates the transport only.

import { GM_DRUM_KITS, GM_PROGRAMS } from "../model/gm";
import type { EngineStatus, MetronomeSettings, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

let model: PlaybackModel | null = null;
let playing = false;
let tick = 0;
let last = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let audition: { model: PlaybackModel; tick: number; last: number; timer: ReturnType<typeof setInterval> } | null = null;
const listeners = new Set<(e: TransportEvent) => void>();
let metronome: MetronomeSettings = { enabled: false, volume: 0.7, countInBars: 0 };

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
  emit();
}

function emit() {
  const active = playing || audition !== null;
  listeners.forEach((l) =>
    l({ playing, tick, auditioning: audition !== null, auditionTick: audition?.tick ?? 0, peak: active ? 0.3 + Math.random() * 0.3 : 0, countIn: 0 }),
  );
}

function auditionStep() {
  if (!audition) return;
  const now = performance.now();
  const { model: m } = audition;
  const len = m.loopRegion?.endTick ?? 1;
  audition.tick = (audition.tick + ((now - audition.last) * (m.tempoMap[0]?.bpm ?? 120) * m.ppq) / 60000) % len;
  audition.last = now;
  emit();
}

function stopAudition() {
  if (!audition) return;
  clearInterval(audition.timer);
  audition = null;
  emit();
}

export const mockEngine = {
  status: async (): Promise<EngineStatus> => ({ state: "ready", sampleRate: 0, device: "Browser preview (no audio)", soundfont: "" }),
  chooseSoundfont: async () => false,
  useBundledSoundfont: async () => {},
  setPlaybackModel: async (m: PlaybackModel) => {
    model = m;
  },
  setMixer: async (_m: MixerModel) => {},
  canRenderAudio: false as boolean,
  renderAudio: async (_m: PlaybackModel, _loopPass: boolean, _onProgress: (done: number) => void): Promise<Uint8Array | null> => {
    throw new Error("Audio export needs the Loops app: the browser preview has no synth.");
  },
  cancelRender: async () => {},
  // Kept for the session only; the preview makes no sound and doesn't count in.
  metronome: async (): Promise<MetronomeSettings> => ({ ...metronome }),
  setMetronome: async (s: MetronomeSettings): Promise<MetronomeSettings> => {
    metronome = { enabled: s.enabled, volume: Math.min(1, Math.max(0, s.volume)), countInBars: Math.min(2, Math.max(0, Math.round(s.countInBars))) };
    return { ...metronome };
  },
  presets: async (): Promise<PresetInfo[]> => [
    ...GM_PROGRAMS.map((name, program) => ({ bank: 0, program, name })),
    ...GM_DRUM_KITS.map(({ program, name }) => ({ bank: 128, program, name })),
  ],
  play: async () => {
    if (playing) return;
    stopAudition();
    playing = true;
    last = performance.now();
    timer = setInterval(step, 33);
  },
  stop: async () => {
    playing = false;
    clearInterval(timer);
    emit();
  },
  seek: async (t: number) => {
    tick = t;
  },
  auditionStart: async (m: PlaybackModel) => {
    stopAudition();
    playing = false;
    clearInterval(timer);
    audition = { model: m, tick: 0, last: performance.now(), timer: setInterval(auditionStep, 33) };
  },
  auditionUpdate: async (m: PlaybackModel) => {
    if (audition) audition.model = m;
  },
  auditionStop: async () => stopAudition(),
  previewNote: async (_channel: number, _key: number, _velocity: number, _on: boolean) => {},
  onTransport: async (cb: (e: TransportEvent) => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};
