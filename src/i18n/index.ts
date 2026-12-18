// Localisation. The UI's text is written in English, and that English is the
// key: t("Delete track") shows it in the chosen language, or as written when
// a table has no entry. Placeholders are named, {n} or {name}; tn() picks the
// singular or plural form. msg() marks English that's kept in a table and
// translated where it's shown (with t()), so the coverage test finds it.
// A word with two meanings carries its context after a bar, "Chorus|section":
// English shows what's before the bar, and the tables tell the two apart.
// The setting (System, English or Español) is remembered in localStorage;
// changing it redraws the whole UI, and onLanguage listeners (the native
// menus) follow.

import { create } from "zustand";
import { es } from "./es";

export type Language = "en" | "es";
export type LanguageSetting = "system" | Language;
export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ["system", "en", "es"];

const TABLES: Record<Language, Readonly<Record<string, string>>> = { en: {}, es };
const STORAGE_KEY = "loops.language";

export const isLanguageSetting = (v: unknown): v is LanguageSetting => typeof v === "string" && (LANGUAGE_SETTINGS as readonly string[]).includes(v);

/** The system's language, if it's one the app has. */
function systemLanguage(): Language {
  const langs = typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]);
  for (const l of langs) {
    const base = (l ?? "").toLowerCase().split("-")[0];
    if (base === "es" || base === "en") return base;
  }
  return "en";
}

const resolve = (s: LanguageSetting): Language => (s === "system" ? systemLanguage() : s);

function stored(): LanguageSetting {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLanguageSetting(v) ? v : "system";
  } catch {
    return "system";
  }
}

interface LanguageState {
  setting: LanguageSetting;
  language: Language;
}

const initial = stored();
export const useLanguage = create<LanguageState>()(() => ({ setting: initial, language: resolve(initial) }));

/** Choose System, English or Español, and remember it. */
export function setLanguage(setting: LanguageSetting) {
  if (!isLanguageSetting(setting)) return;
  try {
    localStorage.setItem(STORAGE_KEY, setting);
  } catch {
    // Storage can be unavailable (private mode); the choice still applies for this session.
  }
  const language = resolve(setting);
  useLanguage.setState({ setting, language });
  applyLanguage(language);
}

const listeners = new Set<(language: Language) => void>();

/** Call fn with the language now and after every change (the native menus follow it this way). */
export function onLanguage(fn: (language: Language) => void): () => void {
  listeners.add(fn);
  fn(useLanguage.getState().language);
  return () => listeners.delete(fn);
}

/** Tell the page and the listeners which language is in use. */
export function applyLanguage(language: Language = useLanguage.getState().language) {
  if (typeof document !== "undefined") document.documentElement.lang = language;
  for (const fn of listeners) fn(language);
}

/** `text` with `{name}` placeholders filled in. */
function fill(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
}

/** English `text` in the language in use, its placeholders filled in. */
export function t(text: string, vars?: Record<string, string | number>): string {
  return fill(TABLES[useLanguage.getState().language][text] ?? text.replace(/\|.*$/s, ""), vars);
}

/** The singular (n is 1) or plural form, in the language in use; `{n}` is filled in with `n`. */
export function tn(one: string, other: string, n: number, vars?: Record<string, string | number>): string {
  return t(n === 1 ? one : other, { n, ...vars });
}

/** Marks English kept in a table, translated where it's shown with t(). */
export const msg = <T extends string>(text: T): T => text;
