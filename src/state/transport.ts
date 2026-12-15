// Transport state and engine synchronisation.
//
// The engine reports its tick ~30x/second; between reports the UI
// extrapolates using the tempo map so the playhead moves smoothly.

import { create } from "zustand";
import { engine } from "../engine/api";
import type { EngineStatus, JumpWhen, PresetInfo } from "../engine/types";
import { instrumentPreviewModel } from "../model/instrumentPreview";
import { compileAudition, compileMixer, compileProject, isMixerOnlyChange } from "../model/compile";
import type { Project } from "../model/types";
import { bpmAt } from "../model/time";
import { useMetronome } from "./metronome";
import { useProject } from "./project";
import { compileParameters } from "../model/parameters";
import { useParameterValues } from "./parameters";
import { useSongs } from "./songs";

interface TransportState {
  status: EngineStatus;
  playing: boolean;
  /** Where playback starts, and returns to on stop. */
  cursorTick: number;
  /** Interpolated playhead position, updated every animation frame while playing. */
  displayTick: number;
  /** Master output level (linear peak, with decay) for meters. */
  level: number;
  /** Presets in the loaded SoundFont (empty until the engine is ready). */
  presets: PresetInfo[];
  /** Clip whose loop is auditioning (looping alone) in the piano roll. */
  auditionClipId: string | null;
  /** Count-in beats still to play before the song starts (0 when not counting in). */
  countIn: number;
  /** A requested jump waiting to happen: [at tick, to tick], or null. */
  pendingJump: [number, number] | null;
}

export const useTransport = create<TransportState>()(() => ({
  status: { state: "loading" },
  playing: false,
  cursorTick: 0,
  displayTick: 0,
  level: 0,
  presets: [],
  auditionClipId: null,
  countIn: 0,
  pendingJump: null,
}));

const set = useTransport.setState;
const get = useTransport.getState;

let lastEngineTick = 0;
let lastEngineAt = 0;
/** Engine events that arrive just after a local play/stop can be stale. */
let lastLocalCommandAt = 0;
const STALE_MS = 300;
/**
 * Playing with a count-in: the playhead stays at the cursor until the engine
 * reports that the song has started.
 */
let holdForCountIn = false;
/** Never extrapolate further than this past the last engine report. */
const MAX_EXTRAPOLATE_MS = 120;
/** Per-event (~33 ms) meter fall-off. */
const LEVEL_DECAY = 0.8;

export async function play() {
  if (get().playing || get().status.state !== "ready") return;
  if (get().auditionClipId) set({ auditionClipId: null }); // the engine stops the audition itself
  lastLocalCommandAt = performance.now();
  lastEngineTick = get().cursorTick;
  lastEngineAt = performance.now();
  holdForCountIn = useMetronome.getState().countInBars > 0;
  set({ playing: true });
  await engine.play();
  startAnimation();
}

/**
 * Stop, returning to the cursor. Stopping while stopped returns to the start.
 * With a loop playing on its own, that's what stops; the cursor stays put.
 */
export async function stop() {
  if (get().auditionClipId) return stopAudition();
  lastLocalCommandAt = performance.now();
  const wasPlaying = get().playing;
  const cursorTick = wasPlaying ? get().cursorTick : 0;
  holdForCountIn = false;
  set({ playing: false, cursorTick, displayTick: cursorTick, countIn: 0, pendingJump: null });
  await engine.stop();
  await engine.seek(cursorTick);
}


/** Move the playhead (and the return-to point). Works while playing. */
export async function seek(tick: number) {
  const t = Math.max(0, Math.round(tick));
  lastEngineTick = t;
  lastEngineAt = performance.now();
  set({ cursorTick: t, displayTick: t });
  await engine.seek(t);
}

/**
 * Go to `tick` at the moment `when` says (the next beat or bar, or when the
 * section playing ends); stopped, or `now`, it's a seek.
 */
export async function jumpTo(tick: number, when: JumpWhen) {
  const t = Math.max(0, Math.round(tick));
  if (!get().playing || when === "now") return seek(t);
  await engine.jump(t, when);
}

// --- Audition (piano roll) -------------------------------------------------

let auditionSent: Project | null = null;
let lastAuditionTick = 0;
let lastAuditionAt = 0;

/** Loop one clip's pattern on its own, from its start. Stops the song. */
export async function startAudition(clipId: string) {
  if (get().status.state !== "ready") return;
  const project = useProject.getState().project;
  const model = compileAudition(project, clipId);
  if (!model) return;
  if (get().playing) await stop();
  lastLocalCommandAt = performance.now();
  lastAuditionTick = 0;
  lastAuditionAt = performance.now();
  auditionSent = project;
  previewingInstrument = false;
  set({ auditionClipId: clipId });
  await engine.auditionStart(model);
}

export async function stopAudition() {
  if (!get().auditionClipId) return;
  lastLocalCommandAt = performance.now();
  set({ auditionClipId: null });
  await engine.auditionStop();
}


// --- Instrument preview (instrument card) ----------------------------------

let previewingInstrument = false;

/** Play a short scale or beat on `program`, through the audition player. Stops the song or a clip audition. */
export async function previewInstrument(isDrum: boolean, program: number) {
  if (get().status.state !== "ready") return;
  const { project } = useProject.getState();
  if (get().playing) await stop();
  lastLocalCommandAt = performance.now();
  if (get().auditionClipId) set({ auditionClipId: null });
  previewingInstrument = true;
  await engine.auditionStart(instrumentPreviewModel(isDrum, program, { ppq: project.ppq, masterVolume: project.master.volume }));
}

/** Silence a preview, if one is playing; the song's instruments come back. */
export async function stopInstrumentPreview() {
  if (!previewingInstrument) return;
  previewingInstrument = false;
  lastLocalCommandAt = performance.now();
  await engine.auditionStop();
}

/** Smoothed audition position in pattern ticks, or null when not auditioning. */
export function auditionDisplayTick(): number | null {
  const id = get().auditionClipId;
  if (!id) return null;
  const project = useProject.getState().project;
  const model = compileAudition(project, id);
  if (!model) return null;
  const elapsed = Math.min(performance.now() - lastAuditionAt, MAX_EXTRAPOLATE_MS);
  const len = model.loopRegion!.endTick;
  return (lastAuditionTick + (elapsed * model.tempoMap[0].bpm * project.ppq) / 60000) % len;
}

let rafId = 0;
function startAnimation() {
  cancelAnimationFrame(rafId);
  const frame = () => {
    if (!get().playing) return;
    if (holdForCountIn) {
      // Counting in: the song (and the playhead) start when it ends.
      lastEngineAt = performance.now();
      rafId = requestAnimationFrame(frame);
      return;
    }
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
  // Mixer-only changes (faders, mute, solo) take a cheap path that doesn't
  // rebuild the song in the engine.
  let pending = false;
  let lastSent: Project | null = null;
  let lastParameters = useSongs.getState().parameters;
  // Opening or closing automation lanes changes nothing the engine plays.
  const onlyViewChanged = (a: Project, b: Project) =>
    (Object.keys({ ...a, ...b }) as (keyof Project)[]).every((k) => k === "view" || a[k] === b[k]);
  const push = () => {
    pending = false;
    const project = useProject.getState().project;
    const parameters = useSongs.getState().parameters;
    const parametersChanged = parameters !== lastParameters;
    lastParameters = parameters;
    if (!parametersChanged && (project === lastSent || (lastSent && onlyViewChanged(lastSent, project)))) {
      lastSent = project;
      return;
    }
    if (!parametersChanged && lastSent && isMixerOnlyChange(lastSent, project)) engine.setMixer(compileMixer(project));
    else engine.setPlaybackModel({ ...compileProject(project), ...compileParameters(project, parameters, useParameterValues.getState()) });
    lastSent = project;
    // Keep an audition in step with edits (it keeps its position).
    const clipId = get().auditionClipId;
    if (clipId && project !== auditionSent) {
      const model = compileAudition(project, clipId);
      if (model) engine.auditionUpdate(model);
      else stopAudition();
      auditionSent = project;
    }
  };
  push();
  useProject.subscribe((s, prev) => {
    if (s.project !== prev.project && !pending) {
      pending = true;
      requestAnimationFrame(push);
    }
  });
  // Adding, removing or reordering parameters changes their indices: send the song again.
  useSongs.subscribe((s, prev) => {
    if (s.parameters !== prev.parameters && !pending) {
      pending = true;
      requestAnimationFrame(push);
    }
  });

  const poll = async () => {
    const status = await engine.status();
    set({ status });
    if (status.state === "loading") setTimeout(poll, 250);
    else if (status.state === "ready") set({ presets: await engine.presets() });
  };
  poll();

  engine.onTransport((e) => {
    lastEngineTick = e.tick;
    lastEngineAt = performance.now();
    if (e.countIn !== get().countIn) set({ countIn: e.countIn });
    const pj = e.pendingJump ?? null;
    const was = get().pendingJump;
    if ((pj === null) !== (was === null) || (pj && was && (pj[0] !== was[0] || pj[1] !== was[1]))) set({ pendingJump: pj });
    // The first report after the count-in lets the playhead go. (A report from
    // just before Play reaches the engine also has no count-in: skip those.)
    if (holdForCountIn && e.playing && e.countIn === 0 && performance.now() - lastLocalCommandAt > STALE_MS) holdForCountIn = false;
    if (e.auditioning) {
      lastAuditionTick = e.auditionTick;
      lastAuditionAt = performance.now();
    }
    const active = e.playing || e.auditioning;
    set((s) => ({ level: active ? Math.max(e.peak, s.level * LEVEL_DECAY) : 0 }));
    const recentLocal = performance.now() - lastLocalCommandAt < STALE_MS;
    if (recentLocal) return;
    if (!e.auditioning && get().auditionClipId) set({ auditionClipId: null });
    if (!e.playing && get().playing) {
      // The engine stopped by itself (end of song).
      stop();
    }
  });
}
