// The project's signals: editing them (not undo steps, like the song list
// and parameters) and firing them. Firing runs each action in order, through
// the same engine calls the runtime will use: a jump, a parameter glide, or
// stop. A jump to a section of another song is skipped (playing another
// song from a signal comes with two decks).

import { MAX_ACTIONS, MAX_SIGNALS, newSignal } from "../model/signals";
import type { Signal, SignalAction } from "../model/types";
import { setParameterValue } from "./parameters";
import { useProject } from "./project";
import { useSongs } from "./songs";
import { jumpTo, stop } from "./transport";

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

/** Why an action won't run now, or null if it will. */
export function actionProblem(a: SignalAction): string | null {
  const { activeId, entries, parameters } = useSongs.getState();
  if (a.kind === "goToSection") {
    const song = entries.find((e) => e.id === a.songId);
    const sections = a.songId === activeId ? useProject.getState().project.sections : song?.project.sections;
    if (!song || !sections?.some((s) => s.id === a.sectionId)) return "Section missing";
    if (a.songId !== activeId) return `Only in “${song.name}”`;
  }
  if (a.kind === "setParameter" && !parameters.some((p) => p.id === a.parameterId)) return "Parameter missing";
  return null;
}

/** Run a signal's actions in order. */
export async function fireSignal(id: string) {
  const signal = signals().find((s) => s.id === id);
  if (!signal) return;
  for (const a of signal.actions) {
    if (actionProblem(a)) continue;
    if (a.kind === "goToSection") {
      const tick = useProject.getState().project.sections.find((s) => s.id === a.sectionId)!.tick;
      await jumpTo(tick, a.when);
    } else if (a.kind === "setParameter") setParameterValue(a.parameterId, a.value, a.seconds);
    else await stop();
  }
}
