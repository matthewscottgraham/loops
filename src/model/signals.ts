// Signals: named triggers a game fires (Combat starts, Player died…), shared
// by every song, each running its actions in order: play a song or a
// stinger, go to a section, set a parameter, or stop. Here are the edits and the checks on reading files;
// state/signals.ts fires them.

import { newId, type JumpTiming, type LoopsDocument, type Signal, type SignalAction } from "./types";
import { t } from "../i18n";

export const MAX_SIGNALS = 128;
export const MAX_ACTIONS = 16;
export const MAX_GLIDE_SECONDS = 60;
export const MAX_FADE_SECONDS = 60;
/** The music's level under a new stinger. */
export const DEFAULT_DUCK = 0.5;
export const JUMP_TIMINGS: JumpTiming[] = ["now", "beat", "bar", "sectionEnd"];

/** A signal name not taken yet ("Signal 1", "Signal 2"…). */
export function nextSignalName(signals: Signal[]): string {
  const names = new Set(signals.map((s) => s.name));
  for (let i = signals.length + 1; ; i++) if (!names.has(t("Signal {n}", { n: i }))) return t("Signal {n}", { n: i });
}

export const newSignal = (signals: Signal[]): Signal => ({ id: newId("sig"), name: nextSignalName(signals), actions: [] });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const goodId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 100;
const unit = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** A time from a file, up to `max` seconds; undefined if it isn't one, or is 0. */
const seconds = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(max, v) : undefined);
const timing = (v: unknown): JumpTiming => (JUMP_TIMINGS.includes(v as JumpTiming) ? (v as JumpTiming) : "bar");

/** An action from a file, or null if it can't be one. Targets are checked against the document separately. */
function readAction(v: unknown): SignalAction | null {
  if (!isObj(v)) return null;
  const fade = seconds(v.fade, MAX_FADE_SECONDS);
  const fading = fade ? { fade } : {};
  if (v.kind === "stop") return { kind: "stop", ...fading };
  if (v.kind === "playSong" && goodId(v.songId)) return { kind: "playSong", songId: v.songId, when: timing(v.when), ...fading };
  if (v.kind === "stinger" && goodId(v.songId)) return { kind: "stinger", songId: v.songId, when: timing(v.when), duckTo: typeof v.duckTo === "number" ? unit(v.duckTo) : DEFAULT_DUCK };
  if (v.kind === "goToSection" && goodId(v.songId) && goodId(v.sectionId)) {
    return { kind: "goToSection", songId: v.songId, sectionId: v.sectionId, when: timing(v.when), ...fading };
  }
  if (v.kind === "setParameter" && goodId(v.parameterId)) {
    const glide = seconds(v.seconds, MAX_GLIDE_SECONDS);
    return { kind: "setParameter", parameterId: v.parameterId, value: unit(v.value), ...(glide ? { seconds: glide } : {}) };
  }
  return null;
}

/** The project's signals from a file: unique ids, names, known actions. */
export function readSignals(v: unknown): Signal[] {
  const out: Signal[] = [];
  const ids = new Set<string>();
  for (const x of (Array.isArray(v) ? v : []).filter(isObj)) {
    if (out.length >= MAX_SIGNALS || !goodId(x.id) || ids.has(x.id)) continue;
    ids.add(x.id);
    const name = (typeof x.name === "string" ? x.name : "").trim().slice(0, 40) || t("Signal {n}", { n: out.length + 1 });
    const actions = (Array.isArray(x.actions) ? x.actions : []).slice(0, MAX_ACTIONS).map(readAction).filter((a): a is SignalAction => a !== null);
    out.push({ id: x.id, name, actions });
  }
  return out;
}

/** Whether an action still points at something: its song and section, or its parameter. */
export function actionIsLive(a: SignalAction, doc: Pick<LoopsDocument, "songs" | "parameters">): boolean {
  if (a.kind === "playSong" || a.kind === "stinger") return doc.songs.some((s) => s.id === a.songId);
  if (a.kind === "goToSection") return doc.songs.some((s) => s.id === a.songId && s.project.sections.some((x) => x.id === a.sectionId));
  if (a.kind === "setParameter") return (doc.parameters ?? []).some((p) => p.id === a.parameterId);
  return true;
}

/** Signals with actions whose song, section or parameter is gone left out (when saving and reading). */
export function liveSignals(doc: Pick<LoopsDocument, "songs" | "parameters" | "signals">): Signal[] {
  return (doc.signals ?? []).map((s) => ({ ...s, actions: s.actions.filter((a) => actionIsLive(a, doc)) }));
}
