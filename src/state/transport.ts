// Transport state and engine synchronisation.
//
// The engine reports its tick ~30x/second; between reports the UI
// extrapolates using the tempo map so the playhead moves smoothly.

import { create } from "zustand";
import { engine } from "../engine/api";
import type { EngineStatus, JumpWhen, PresetInfo } from "../engine/types";
import { instrumentPreviewModel } from "../model/instrumentPreview";
import { compileAudition, compileMixer, compileProject, isMixerOnlyChange } from "../model/compile";
import type { Parameter, Project } from "../model/types";
import { bpmAt } from "../model/time";
import { useMetronome } from "./metronome";
import { useProject } from "./project";
import { compileParameters } from "../model/parameters";
import { useParameterValues } from "./parameters";
import { followSong, useSongs } from "./songs";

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
  /** Song playing as a preview from the song picker, through the audition player; the editor stays put. */
  previewSongId: string | null;
  /** Count-in beats still to play before the song starts (0 when not counting in). */
  countIn: number;
  /** A requested jump waiting to happen: [at tick, to tick], or null. */
  pendingJump: [number, number] | null;
  /** The song waiting to start: pendingJump then says when, and where in that song. */
  pendingSongId: string | null;
  /** The tempo playing, as the engine last reported it: a parameter may drive it. */
  bpm: number | null;
  /** The stinger waiting or playing. */
  stinger: { songId: string; waiting: boolean } | null;
}

export const useTransport = create<TransportState>()(() => ({
  status: { state: "loading" },
  playing: false,
  cursorTick: 0,
  displayTick: 0,
  level: 0,
  presets: [],
  auditionClipId: null,
  previewSongId: null,
  countIn: 0,
  pendingJump: null,
  pendingSongId: null,
  stinger: null,
  bpm: null,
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
  if (get().auditionClipId || get().previewSongId) set({ auditionClipId: null, previewSongId: null }); // the engine stops the audition itself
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
 * With a loop or stinger playing on its own, that's what stops; the cursor stays put.
 */
export async function stop() {
  if (get().auditionClipId) return stopAudition();
  if (get().previewSongId) return stopSongPreview();
  if (!get().playing && get().stinger) {
    set({ stinger: null });
    return engine.stop();
  }
  lastLocalCommandAt = performance.now();
  const wasPlaying = get().playing;
  const cursorTick = wasPlaying ? get().cursorTick : 0;
  holdForCountIn = false;
  cue = null;
  set({ playing: false, cursorTick, displayTick: cursorTick, countIn: 0, pendingJump: null, pendingSongId: null, bpm: null });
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

/** Fade the music out over `seconds`, then stop. Stopped (or with a loop playing alone), it's Stop. */
export async function fadeOut(seconds: number) {
  if (!get().playing) return stop();
  cue = null;
  // The engine plays on while it fades; its report that it has stopped does the rest.
  await engine.stop(seconds);
}

// --- Which song the engine has ----------------------------------------------

/**
 * The engine's number for the song on screen (see engine.setPlaybackModel).
 * Each load of a song takes a new one, so its reports can be told apart from
 * an earlier song's.
 */
let songNumber = 0;
let lastNumber = 0;
/** What was last sent under that number. */
let lastSent: Project | null = null;
let lastParameters: Parameter[] = [];
/** The song that number was given to; null sends the song again under a new one. */
let loadedId: string | null = null;
/** A song sent to the engine to start later. */
let cue: { number: number; songId: string; project: Project; parameters: Parameter[]; tick: number } | null = null;

const compileSong = (project: Project, parameters: Parameter[]) => ({ ...compileProject(project), ...compileParameters(project, parameters, useParameterValues.getState()) });

/**
 * Play a song from `tick` at the moment `when` says, crossing over from the
 * music playing in `fade` seconds (0: a cut). Stopped, it starts at once.
 * The editor moves to the song when the music does.
 */
export async function playSong(songId: string, project: Project, tick: number, when: JumpWhen, fade = 0) {
  if (get().status.state !== "ready") return;
  const { parameters } = useSongs.getState();
  cue = { number: ++lastNumber, songId, project, parameters, tick };
  const model = compileSong(project, parameters);
  const starting = !get().playing;
  const number = cue.number;
  if (starting) {
    lastLocalCommandAt = performance.now();
    holdForCountIn = false;
    set({ auditionClipId: null, previewSongId: null, playing: true });
    adoptCue(tick);
  }
  await engine.playSong(model, number, tick, when, fade);
  if (starting) startAnimation();
}

/** The last stinger asked for. */
let stingerSongId: string | null = null;

/**
 * Play a song once over the music, its hit point landing at `when`, with the
 * music at `duckTo` (0–1) of its level. The editor stays where it is.
 */
export async function playStinger(songId: string, project: Project, when: JumpWhen, duckTo: number) {
  if (get().status.state !== "ready") return;
  await stopAudition();
  stingerSongId = songId;
  await engine.playStinger(compileSong(project, useSongs.getState().parameters), project.hitTick ?? 0, when, duckTo, project.keepsTempo === true);
}

/** The song waiting has started: show it, at the engine's `tick`. */
function adoptCue(tick: number) {
  if (!cue) return;
  const { number, songId, project, parameters, tick: from } = cue;
  const moved = songId !== useSongs.getState().activeId;
  cue = null;
  if (!followSong(songId)) {
    // Deleted while it waited.
    loadedId = null;
    schedulePush();
    return void stop();
  }
  songNumber = number;
  loadedId = songId;
  lastSent = project;
  lastParameters = parameters;
  lastEngineTick = tick;
  lastEngineAt = performance.now();
  set({ displayTick: tick, ...(moved ? { cursorTick: from } : {}), pendingJump: null, pendingSongId: null });
  schedulePush(); // in case it was edited while it waited
}

let pushPending = false;
/** Send the song on screen to the engine, at most once per frame. */
function schedulePush() {
  if (pushPending) return;
  pushPending = true;
  requestAnimationFrame(push);
}

// Opening or closing automation lanes changes nothing the engine plays.
const onlyViewChanged = (a: Project, b: Project) => (Object.keys({ ...a, ...b }) as (keyof Project)[]).every((k) => k === "view" || a[k] === b[k]);

/**
 * Send the song on screen if it has changed. Mixer-only changes (faders,
 * mute, solo) take a cheap path that doesn't rebuild the song in the engine.
 */
function push() {
  pushPending = false;
  const project = useProject.getState().project;
  const { parameters, activeId } = useSongs.getState();
  // Another song, or parameters with new indices: send all of it.
  const whole = activeId !== loadedId || parameters !== lastParameters;
  if (activeId !== loadedId) {
    songNumber = ++lastNumber;
    loadedId = activeId;
  }
  lastParameters = parameters;
  if (!whole && (project === lastSent || (lastSent && onlyViewChanged(lastSent, project)))) {
    lastSent = project;
    return;
  }
  if (!whole && lastSent && isMixerOnlyChange(lastSent, project)) engine.setMixer(compileMixer(project), songNumber);
  else engine.setPlaybackModel(compileSong(project, parameters), songNumber);
  lastSent = project;
  // Keep an audition in step with edits (it keeps its position).
  const clipId = get().auditionClipId;
  if (clipId && project !== auditionSent) {
    const model = compileAudition(project, clipId);
    if (model) engine.auditionUpdate(model);
    else stopAudition();
    auditionSent = project;
  }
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
  set({ auditionClipId: clipId, previewSongId: null });
  await engine.auditionStart(model);
}

export async function stopAudition() {
  if (!get().auditionClipId) return;
  lastLocalCommandAt = performance.now();
  set({ auditionClipId: null });
  await engine.auditionStop();
}


// --- Song preview (song picker) --------------------------------------------

/** Play `project` (song `songId`) from its start through the audition player, without switching to it. Stops the song. */
export async function previewSong(songId: string, project: Project) {
  if (get().status.state !== "ready") return;
  if (get().playing) await stop();
  lastLocalCommandAt = performance.now();
  previewingInstrument = false;
  set({ auditionClipId: null, previewSongId: songId });
  await engine.auditionStart(compileSong(project, useSongs.getState().parameters));
}

export async function stopSongPreview() {
  if (!get().previewSongId) return;
  lastLocalCommandAt = performance.now();
  set({ previewSongId: null });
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
  if (get().auditionClipId || get().previewSongId) set({ auditionClipId: null, previewSongId: null });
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
    let tick = lastEngineTick + (elapsed * (get().bpm ?? bpmAt(project.tempoMap, lastEngineTick)) * project.ppq) / 60000;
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

  push();
  useProject.subscribe((s, prev) => {
    if (s.project !== prev.project) schedulePush();
  });
  // Adding, removing or reordering parameters changes their indices: send the song again.
  useSongs.subscribe((s, prev) => {
    if (s.parameters !== prev.parameters) schedulePush();
  });

  const poll = async () => {
    const status = await engine.status();
    set({ status });
    if (status.state === "loading") setTimeout(poll, 250);
    else if (status.state === "ready") set({ presets: await engine.presets() });
  };
  poll();

  engine.onTransport((e) => {
    if (cue && e.song === cue.number) adoptCue(e.tick);
    if (e.song === songNumber) {
      // Not another song's tick: one just left, or not shown yet.
      lastEngineTick = e.tick;
      lastEngineAt = performance.now();
      const bpm = get().playing && e.playing ? (e.bpm ?? null) : null;
      if (bpm !== get().bpm) set({ bpm });
    } else if (!e.playing && !e.auditioning && !get().playing) {
      // Stopped just as another song started: put the one on screen back.
      loadedId = null;
      schedulePush();
    }
    const pendingSongId = cue && e.pendingSong === cue.number ? cue.songId : null;
    if (pendingSongId !== get().pendingSongId) set({ pendingSongId });
    const s = get().stinger;
    const next = e.stinger && stingerSongId ? { songId: stingerSongId, waiting: e.stinger === "waiting" } : null;
    if (s?.songId !== next?.songId || s?.waiting !== next?.waiting) set({ stinger: next });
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
    const active = e.playing || e.auditioning || !!e.stinger;
    set((s) => ({ level: active ? Math.max(e.peak, s.level * LEVEL_DECAY) : 0 }));
    const recentLocal = performance.now() - lastLocalCommandAt < STALE_MS;
    if (recentLocal) return;
    if (!e.auditioning && (get().auditionClipId || get().previewSongId)) set({ auditionClipId: null, previewSongId: null });
    if (!e.playing && get().playing) {
      // The engine stopped by itself (end of song).
      stop();
    }
  });
}
