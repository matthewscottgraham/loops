// The appearance setting (System, Light or Dark) and the theme it resolves to.
// The theme's tokens are set as custom properties on <html>; the setting is
// remembered in localStorage, and "System" follows the OS as it changes.

import { syncAppearanceMenu } from "../engine/api";
import { THEMES, themeFor, type Theme, type ThemeMode } from "./themes";

export type Appearance = "system" | ThemeMode;
export const APPEARANCES: readonly Appearance[] = ["system", "light", "dark"];

const STORAGE_KEY = "loops.appearance";
const TOKEN_NAMES = new Set(THEMES.flatMap((t) => Object.keys(t.tokens)));
const DARK_QUERY = "(prefers-color-scheme: dark)";

let appearance: Appearance = "system";
let current: Theme | null = null;
let version = 0;
const listeners = new Set<(t: Theme) => void>();

export const currentAppearance = () => appearance;
/** Bumped on every theme change, so cached colours (canvas drawing) know to re-read. */
export const themeVersion = () => version;

export const isAppearance = (v: unknown): v is Appearance => typeof v === "string" && (APPEARANCES as readonly string[]).includes(v);

const systemMode = (): ThemeMode => (typeof matchMedia === "function" && !matchMedia(DARK_QUERY).matches ? "light" : "dark");

function applyTheme(theme: Theme) {
  if (theme === current) return;
  const style = document.documentElement.style;
  const prop = (name: string) => (name === "color-scheme" ? name : `--${name}`);
  for (const name of TOKEN_NAMES) style.removeProperty(prop(name));
  for (const [name, value] of Object.entries(theme.tokens)) style.setProperty(prop(name), value);
  current = theme;
  version++;
  for (const fn of listeners) fn(theme);
}

const resolve = () => applyTheme(themeFor(appearance === "system" ? systemMode() : appearance));

/** Choose System, Light or Dark, and remember it. */
export function setAppearance(value: Appearance): void {
  if (!isAppearance(value)) return;
  appearance = value;
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable (private mode); the choice still applies for this session.
  }
  resolve();
  void syncAppearanceMenu(value);
}

/** Call fn after each theme change; returns a function that stops it. */
export function onThemeChange(fn: (t: Theme) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Apply the saved appearance (System when none is saved or it is unknown) and
 * follow the OS while it is System. Called from startApp(); returns a function
 * that stops following.
 */
export function initTheme(): () => void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: use System.
  }
  appearance = isAppearance(saved) ? saved : "system";
  resolve();
  void syncAppearanceMenu(appearance);

  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(DARK_QUERY);
  const onSystemChange = () => {
    if (appearance === "system") resolve();
  };
  query.addEventListener("change", onSystemChange);
  return () => query.removeEventListener("change", onSystemChange);
}
