// The project's signals: editing them (not undo steps, like the song list
// and parameters) and firing them. Firing runs each action in order, through
// the same engine calls the runtime will use: a song or section to play, a
// parameter glide, or stop. One that points at something gone is skipped.

import { songEndTick } from "../model/compile";
import { MAX_ACTIONS, MAX_SIGNALS, newSignal } from "../model/signals";
import type { Project, Signal, SignalAction } from "../model/types";
import { setParameterValue } from "./parameters";
import { useProject } from "./project";
import { switchSong, useSongs } from "./songs";
import { fadeOut, jumpTo, playSong, playStinger, seek, stop, useTransport } from "./transport";
import { t } from "../i18n";

const signals = () => useSongs.getState().signals;
const update = (id: string, f: (s: Signal) => Signal) => useSongs.setState({ signals: signals().map((s) => (s.id === id ? f(s) : s)) });

export function addSignal(): string | null {
  if (signals().length >= MAX_SIGNALS) return null;
  const s = newSignal(signals());
  useSongs.setState({ signals: [...signals(), s] });
  return s.id;
}

export function renameSignal(id: string, name: string) {
  const clean = name.trim().slice(0, 40);
  if (clean) update(id, (s) => ({ ...s, name: clean }));
}

export function removeSignal(id: string) {
  useSongs.setState({ signals: signals().filter((s) => s.id !== id) });
}

export function addAction(id: string, action: SignalAction) {
  update(id, (s) => (s.actions.length >= MAX_ACTIONS ? s : { ...s, actions: [...s.actions, action] }));
}

export function setAction(id: string, index: number, action: SignalAction) {
  update(id, (s) => ({ ...s, actions: s.actions.map((a, i) => (i === index ? action : a)) }));
}

export function removeAction(id: string, index: number) {
  update(id, (s) => ({ ...s, actions: s.actions.filter((_, i) => i !== index) }));
}

/** A song as it is now, or undefined if it's gone. */
function songNow(id: string): Project | undefined {
  const { activeId, entries } = useSongs.getState();
  return id === activeId ? useProject.getState().project : entries.find((e) => e.id === id)?.project;
}

const sectionTick = (songId: string, sectionId: string) => songNow(songId)?.sections.find((s) => s.id === sectionId)?.tick;

/** Why an action won't run, or null if it will. */
export function actionProblem(a: SignalAction): string | null {
  const { parameters } = useSongs.getState();
  if (a.kind === "playSong" && !songNow(a.songId)) return t("Song missing");
  if (a.kind === "stinger") {
    const song = songNow(a.songId);
    if (!song) return t("Song missing");
    if (songEndTick(song) === 0) return t("Song is empty");
  }
  if (a.kind === "goToSection" && sectionTick(a.songId, a.sectionId) === undefined) return t("Section missing");
  if (a.kind === "setParameter" && !parameters.some((p) => p.id === a.parameterId)) return t("Parameter missing");
  return null;
}

/** Go to a section. Playing, the music cuts or fades there; stopped, the playhead moves. */
async function goToSection(a: Extract<SignalAction, { kind: "goToSection" }>) {
  const tick = sectionTick(a.songId, a.sectionId)!;
  const sameSong = a.songId === useSongs.getState().activeId;
  if (!useTransport.getState().playing) {
    if (!sameSong) await switchSong(a.songId);
    return seek(tick);
  }
  if (sameSong && !a.fade) return jumpTo(tick, a.when);
  return playSong(a.songId, songNow(a.songId)!, tick, a.when, a.fade);
}

/** Run a signal's actions in order. */
export async function fireSignal(id: string) {
  const signal = signals().find((s) => s.id === id);
  if (!signal) return;
  for (const a of signal.actions) {
    if (actionProblem(a)) continue;
    if (a.kind === "playSong") await playSong(a.songId, songNow(a.songId)!, 0, a.when, a.fade);
    else if (a.kind === "stinger") await playStinger(a.songId, songNow(a.songId)!, a.when, a.duckTo);
    else if (a.kind === "goToSection") await goToSection(a);
    else if (a.kind === "setParameter") setParameterValue(a.parameterId, a.value, a.seconds);
    else if (a.fade) await fadeOut(a.fade);
    else await stop();
  }
}
