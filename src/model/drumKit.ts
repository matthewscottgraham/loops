// The drum sounds a step grid shows: GM percussion grouped the way a kit is
// laid out, a few preset kits, and the rows for a loop (the song's chosen
// sounds, shared by every drum loop, plus any the loop plays, which can't be
// hidden).

import { GM_DRUM_NAMES } from "./gm";
import type { Project } from "./types";
import { msg, t } from "../i18n";

export interface DrumGroup {
  name: string;
  pitches: number[];
}

/** Every GM drum sound, grouped as a kit is laid out (the Sounds card's order). */
export const DRUM_GROUPS: DrumGroup[] = [
  { name: msg("Kicks and snares"), pitches: [36, 35, 38, 40, 37, 39] },
  { name: msg("Hi-hats"), pitches: [42, 46, 44] },
  { name: msg("Toms"), pitches: [41, 43, 45, 47, 48, 50] },
  { name: msg("Cymbals"), pitches: [49, 57, 51, 59, 53, 55, 52] },
  { name: msg("Hand percussion"), pitches: [54, 56, 82, 69, 70, 75, 76, 77, 80, 81, 83, 84, 85, 58] },
  { name: msg("Latin"), pitches: [60, 61, 62, 63, 64, 65, 66, 67, 68, 73, 74, 78, 79, 86, 87, 71, 72] },
  { name: msg("Effects and clicks"), pitches: [27, 28, 29, 30, 31, 32, 33, 34] },
];

const ORDER = new Map(DRUM_GROUPS.flatMap((g) => g.pitches).map((p, i) => [p, i]));

export interface DrumPreset {
  id: string;
  name: string;
  pitches: number[];
}

/** What every drum loop shows until the song chooses its own sounds. */
export const ROCK_KIT = [36, 38, 42, 46, 44, 41, 45, 48, 49, 57, 51];

export const DRUM_PRESETS: DrumPreset[] = [
  { id: "rock", name: msg("Rock"), pitches: ROCK_KIT },
  { id: "standard", name: msg("Standard"), pitches: [36, 38, 39, 42, 46, 44, 41, 45, 48, 49, 51, 54, 56] },
  { id: "hiphop", name: msg("Hip-hop"), pitches: [36, 38, 37, 39, 42, 46, 54, 56] },
  { id: "jazz", name: msg("Jazz"), pitches: [35, 38, 37, 42, 44, 41, 45, 49, 51, 59, 53] },
  { id: "latin", name: msg("Latin"), pitches: [36, 37, 42, 60, 61, 62, 63, 64, 65, 66, 56, 69, 70, 75] },
];

/** Kit order: grouped as above; anything else after, lowest first. */
export const kitOrder = (a: number, b: number) => (ORDER.get(a) ?? 1000 + a) - (ORDER.get(b) ?? 1000 + b);

/** The rows a loop shows: the song's sounds (or the rock kit) and every sound it plays, highest note at the top (as clips draw them). */
export function drumRows(chosen: readonly number[] | undefined, used: Iterable<number>): number[] {
  return [...new Set([...songDrumSounds(chosen), ...used])].sort((a, b) => b - a);
}

/** A sound's name (a note number off the GM map shows as one). */
export const drumName = (pitch: number) => (GM_DRUM_NAMES[pitch] ? t(GM_DRUM_NAMES[pitch]) : t("Note {pitch}", { pitch }));

/** The sounds every step grid in the song offers (the song's choice, or the rock kit). */
export const songDrumSounds = (sounds: readonly number[] | undefined) => sounds ?? ROCK_KIT;

/** The preset these sounds are, if any (order doesn't matter). */
export function matchingPreset(sounds: readonly number[]): DrumPreset | undefined {
  const have = new Set(sounds);
  return DRUM_PRESETS.find((p) => p.pitches.length === have.size && p.pitches.every((x) => have.has(x)));
}

/** Choose the sounds for every drum loop in the song (in kit order); the rock kit is stored as nothing. */
export function setDrumSounds(p: Project, sounds: readonly number[]): void {
  const clean = [...new Set(sounds)].filter((x) => Number.isInteger(x) && x >= 0 && x <= 127).sort(kitOrder);
  if (matchingPreset(clean)?.id === "rock") delete p.drumSounds;
  else p.drumSounds = clean;
}

/** Chosen sounds read from a file: whole MIDI notes, once each, at most 128. */
export function cleanDrumRows(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.filter((p): p is number => Number.isInteger(p) && p >= 0 && p <= 127))].slice(0, 128);
  return out;
}
