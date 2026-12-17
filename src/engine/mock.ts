// Silent stand-in for the Rust engine, used when the UI runs in a plain
// browser (vite dev server) for layout work. Simulates the transport only.

import { GM_DRUM_KITS, GM_PROGRAMS } from "../model/gm";
import { drivenTempo } from "../model/parameters";
import type { BankContent, EngineStatus, JumpWhen, MetronomeSettings, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

let model: PlaybackModel | null = null;
/** The number of the song loaded. */
let song = 0;
let playing = false;
let tick = 0;
let last = 0;
let timer: ReturnType<typeof setInterval> | undefined;
/** A requested jump: at this tick, go to that one (as the engine does). */
let pending: { at: number; to: number } | null = null;
/** A song waiting to start at tick `at` of this one. No sound, so no fade. */
let cue: { model: PlaybackModel; song: number; tick: number; at: number } | null = null;
let stinger: "waiting" | "playing" | null = null;
let stingerTimer: ReturnType<typeof setTimeout> | undefined;
let fadeOut: ReturnType<typeof setTimeout> | undefined;
let audition: { model: PlaybackModel; tick: number; last: number; timer: ReturnType<typeof setInterval> } | null = null;
const listeners = new Set<(e: TransportEvent) => void>();
let metronome: MetronomeSettings = { enabled: false, volume: 0.7, countInBars: 0 };

let parameters: number[] = [];

function bpmAt(t: number) {
  let bpm = model?.tempoMap[0]?.bpm ?? 120;
  for (const p of model?.tempoMap ?? []) if (p.tick <= t) bpm = p.bpm;
  return bpm * drivenTempo(model?.mappings ?? [], parameters);
}

/** The first section end after `t` that goes somewhere. */
function sectionJumpAfter(t: number): { at: number; to: number } | null {
  const s = (model?.sections ?? []).find((x) => x.end > t && x.next !== undefined);
  return s ? { at: s.end, to: s.next! } : null;
}

/** The next beat (or bar) line after `t`. */
function nextLine(t: number, bar: boolean): number {
  const ppq = model?.ppq ?? 960;
  const meters = model?.meterMap.length ? model.meterMap : [{ tick: 0, num: 4, den: 4 }];
  const m = [...meters].reverse().find((x) => x.tick <= t) ?? meters[0];
  const len = ((ppq * 4) / m.den) * (bar ? m.num : 1);
  return m.tick + Math.floor((t - m.tick) / len + 1) * len;
}

/** The tick at which `when` comes, or null for straight away. */
function moment(when: JumpWhen): number | null {
  if (!playing || when === "now") return null;
  const section = (model?.sections ?? []).find((s) => s.start <= tick && tick < s.end);
  const at = when === "beat" ? nextLine(tick, false) : when === "bar" ? nextLine(tick, true) : (section?.end ?? model?.endTick ?? nextLine(tick, true));
  // Never past where playback next goes somewhere else.
  const lr = model?.loopRegion;
  const turn = lr && tick < lr.endTick ? lr.endTick : (sectionJumpAfter(tick)?.at ?? model?.endTick ?? at);
  return turn > tick ? Math.min(at, turn) : at;
}

function startCue() {
  if (!cue) return;
  ({ model, song, tick } = cue);
  cue = null;
}

function run() {
  clearTimeout(fadeOut);
  clearInterval(timer);
  playing = true;
  last = performance.now();
  timer = setInterval(step, 33);
}

function setStinger(state: typeof stinger) {
  clearTimeout(stingerTimer);
  stinger = state;
  emit();
}

function halt() {
  clearTimeout(fadeOut);
  clearInterval(timer);
  playing = false;
  pending = null;
  cue = null;
  emit();
}

function step() {
  const now = performance.now();
  const ppq = model?.ppq ?? 960;
  const prev = tick;
  tick += ((now - last) * bpmAt(tick) * ppq) / 60000;
  last = now;
  if (cue && cue.at <= tick) {
    startCue();
    return emit();
  }
  const lr = model?.loopRegion;
  const inRegion = lr && prev < lr.endTick;
  const section = inRegion ? null : sectionJumpAfter(prev);
  const jump = pending && (!section || pending.at <= section.at) ? pending : section;
  if (jump && jump.at <= tick && (!inRegion || jump.at <= lr.endTick)) {
    if (jump === pending) pending = null;
    tick = jump.to + (tick - jump.at);
  } else if (inRegion && tick >= lr.endTick) tick = lr.startTick + (tick - lr.endTick);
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
    l({ playing, tick, auditioning: audition !== null, auditionTick: audition?.tick ?? 0, peak: active ? 0.3 + Math.random() * 0.3 : 0, countIn: 0, pendingJump: cue ? [cue.at, cue.tick] : pending ? [pending.at, pending.to] : null, song, pendingSong: cue?.song ?? null, stinger, bpm: bpmAt(tick) }),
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
  setPlaybackModel: async (m: PlaybackModel, number: number) => {
    if (number < song) return;
    model = m;
    parameters = [...(m.parameterValues ?? [])];
    song = number;
  },
  // Roughly timed: it starts late rather than waiting for the next point.
  playStinger: async (m: PlaybackModel, hit: number, when: JumpWhen, _duckTo: number, _ownTempo: boolean) => {
    const at = moment(when);
    const msPerTick = 60000 / (bpmAt(tick) * m.ppq);
    const wait = at === null ? 0 : Math.max(0, (at - tick - hit) * msPerTick);
    setStinger("waiting");
    stingerTimer = setTimeout(() => {
      setStinger("playing");
      stingerTimer = setTimeout(() => setStinger(null), m.endTick * msPerTick);
    }, wait);
  },
  setMixer: async (_m: MixerModel, _song: number) => {},
  playSong: async (m: PlaybackModel, number: number, t: number, when: JumpWhen, _fade: number) => {
    stopAudition();
    const at = moment(when);
    pending = null;
    cue = { model: m, song: number, tick: t, at: at ?? tick };
    if (at === null) startCue();
    if (!playing) run();
  },
  canRenderAudio: false as boolean,
  renderAudio: async (_m: PlaybackModel, _loopPass: boolean, _onProgress: (done: number) => void): Promise<Uint8Array | null> => {
    throw new Error("Audio export needs the Crusty Loops app: the browser preview has no synth.");
  },
  cancelRender: async () => {},
  exportBank: async (_content: BankContent): Promise<Uint8Array> => {
    throw new Error("Bank export needs the Crusty Loops app: the browser preview has no sounds.");
  },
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
    run();
  },
  stop: async (fade?: number) => {
    if (!fade || !playing) {
      setStinger(null);
      return halt();
    }
    pending = null;
    cue = null;
    clearTimeout(fadeOut);
    fadeOut = setTimeout(halt, fade * 1000);
  },
  seek: async (t: number) => {
    tick = t;
    pending = null;
    cue = null;
  },
  // At once: no glide.
  setParameter: async (index: number, value: number, _seconds?: number) => {
    parameters[index] = value;
  },
  jump: async (t: number, when: JumpWhen) => {
    cue = null;
    const at = moment(when);
    pending = at === null ? null : { at, to: t };
    if (at === null) tick = t;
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
