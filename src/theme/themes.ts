// The colour themes: the Lost Century palette (lospec.com) in a dark and a
// light variant. A variant names a few roles (surfaces, text, accent,
// track-control colours) and buildTokens() derives every other token from
// them, nudging text colours just far enough to keep 4.5:1 contrast.
//
// styles.css still holds the original graphite values as a fallback for the
// moment before startApp() applies a theme.

import { contrast, ensureContrast, luminance, mix, pickInk, shade, tint } from "./color";

export type ThemeMode = "dark" | "light";

/** The colours a theme variant picks; everything else is derived. */
export interface ThemeSpec {
  bg: string; // lanes, wells
  panel: string; // bars, headers
  raised: string; // buttons
  text: string;
  muted: string; // secondary text (raised to 4.5:1 if needed)
  accent: string; // active state, focus
  warn: string; // loading, meter near full
  danger: string; // destructive actions, errors
  ok: string; // playing, meters
}

export interface Palette {
  id: string;
  name: string;
  /** The palette's colours, as published on lospec.com. */
  colors: string[];
  dark: ThemeSpec;
  light: ThemeSpec;
}

export interface Theme {
  id: string; // "<palette>-<mode>"
  name: string;
  mode: ThemeMode;
  /** CSS custom properties, without the leading "--". */
  tokens: Record<string, string>;
}

const LC_PAPER = mix("#d2c9a5", "#ab9b8e", 0.45);

export const PALETTES: Palette[] = [
  {
    id: "lost-century",
    name: "Lost Century",
    colors: ["#d1b187", "#c77b58", "#ae5d40", "#79444a", "#4b3d44", "#ba9158", "#927441", "#4d4539", "#77743b", "#b3a555", "#d2c9a5", "#8caba1", "#4b726e", "#574852", "#847875", "#ab9b8e"],
    dark: { bg: shade("#4b3d44", 0.45), panel: shade("#4b3d44", 0.3), raised: shade("#574852", 0.15), text: "#d2c9a5", muted: "#ab9b8e", accent: "#c77b58", warn: "#d1b187", danger: "#ae5d40", ok: "#b3a555" },
    // Light: the parchment pulled toward the palette's warm grey, then lightened, for near-neutral surfaces.
    light: { bg: tint(LC_PAPER, 0.82), panel: tint(LC_PAPER, 0.66), raised: tint(LC_PAPER, 0.92), text: "#4b3d44", muted: "#574852", accent: "#ae5d40", warn: "#ba9158", danger: "#79444a", ok: "#77743b" },
  },
];

/** Derive the full token set for one variant. `palette` supplies the inks for filled buttons. */
export function buildTokens(spec: ThemeSpec, mode: ThemeMode, palette: string[]): Record<string, string> {
  const dark = mode === "dark";
  const { bg, panel, raised, text, accent, warn, danger, ok } = spec;
  const extreme = dark ? "#ffffff" : "#000000";
  const byLum = [...palette].sort((a, b) => luminance(a) - luminance(b));
  const inks = [byLum[0], byLum[byLum.length - 1], "#000000", "#ffffff"];
  const ink = (fill: string) => pickInk(fill, inks);

  const popover = dark ? mix(panel, text, 0.035) : raised;
  const panel3 = mix(raised, text, 0.08);
  // A panel's header is tinted away from its body, so it's plain where each panel starts.
  const panelHead = mix(panel, text, 0.1);
  const surfaces = [bg, panel, raised, popover, panelHead];
  const textC = ensureContrast(text, surfaces, [extreme], 7);
  const muted = ensureContrast(spec.muted, surfaces, [textC, extreme]);
  const rollRow = dark ? panel : bg;
  const rollOut = dark ? bg : mix(panel, textC, 0.04);
  const keyWhite = dark ? mix(textC, bg, 0.08) : raised;
  const thumb = dark ? textC : raised;

  return {
    "color-scheme": mode,
    bg,
    panel,
    "panel-head": panelHead,
    "panel-2": raised,
    "panel-3": panel3,
    line: mix(panel, textC, 0.14),
    "line-soft": mix(panel, textC, 0.04),
    text: textC,
    muted,
    faint: muted,
    accent,
    "accent-ink": ink(accent),
    "accent-text": ensureContrast(accent, [bg, panel, raised, popover, ...[panel, raised, popover].map((c) => mix(c, accent, 0.16))], [textC, extreme]),
    "accent-soft": `color-mix(in srgb, ${accent} 16%, transparent)`,
    selected: mix(panel, textC, 0.07),
    danger,
    "danger-ink": ink(danger),
    "danger-text": ensureContrast(danger, [popover, panel, bg], [textC, extreme]),
    "meter-ok": ok,
    "ok-ink": ink(ok),
    warn,
    popover,
    tooltip: dark ? panel3 : raised,
    "step-off": popover,
    "step-odd": mix(popover, bg, 0.5),
    "step-beat": mix(popover, textC, 0.03),
    overlay: textC,
    strong: dark ? mix(textC, "#ffffff", 0.5) : textC,
    scrim: dark ? shade(bg, 0.5) : byLum[0],
    outside: dark ? shade(bg, 0.5) : textC,
    "outside-alpha": dark ? "0.55" : "0.1",
    "clip-text": dark ? "#f4f4f5" : textC,
    "lane-shade": dark ? "rgba(0, 0, 0, 0.18)" : `color-mix(in srgb, ${textC} 6%, transparent)`,
    thumb,
    "thumb-hover": dark ? "#ffffff" : mix(raised, textC, 0.1),
    "slider-fill": mix(muted, textC, 0.5),
    "roll-row": rollRow,
    "roll-row-black": mix(rollRow, rollOut, 0.5),
    "roll-row-out": rollOut,
    "key-white": keyWhite,
    "key-white-out": mix(keyWhite, muted, 0.45),
    "key-black": dark ? bg : textC,
    "drum-row": raised,
    "vel-bg": mix(bg, panel, 0.5),
  };
}

export const THEMES: Theme[] = PALETTES.flatMap((p) =>
  (["dark", "light"] as const).map((mode) => ({
    id: `${p.id}-${mode}`,
    name: `${p.name} ${mode === "dark" ? "Dark" : "Light"}`,
    mode,
    tokens: buildTokens(p[mode], mode, p.colors),
  })),
);

/** The theme for light or dark mode. */
export function themeFor(mode: ThemeMode): Theme {
  return THEMES.find((t) => t.mode === mode)!;
}

export function findTheme(id: unknown): Theme | undefined {
  return typeof id === "string" ? THEMES.find((t) => t.id === id) : undefined;
}

/** Contrast pairs every theme must meet (text 4.5:1; used by the tests). */
export function contrastReport(tokens: Record<string, string>): { pair: string; ratio: number }[] {
  const t = tokens;
  const pairs: [string, string, string][] = [
    ["text", "bg", "text/bg"],
    ["text", "panel", "text/panel"],
    ["text", "panel-head", "text/panel head"],
    ["text", "popover", "text/popover"],
    ["muted", "bg", "muted/bg"],
    ["muted", "panel", "muted/panel"],
    ["muted", "panel-head", "muted/panel head"],
    ["muted", "panel-2", "muted/raised"],
    ["muted", "popover", "muted/popover"],
    ["accent-ink", "accent", "accent-ink/accent"],
    ["accent-text", "panel", "accent-text/panel"],
    ["accent-text", "on-raised", "accent-text/on (raised)"],
    ["accent-text", "on-popover", "accent-text/on (popover)"],
    ["ok-ink", "meter-ok", "ok-ink/ok"],
    ["danger-ink", "danger", "danger-ink/danger"],
    ["danger-text", "popover", "danger-text/popover"],
  ];
  // A toggle that is on: the accent wash over a button or popover.
  const derived: Record<string, string> = {
    "on-raised": mix(t["panel-2"], t.accent, 0.16),
    "on-popover": mix(t.popover, t.accent, 0.16),
  };
  const get = (k: string) => derived[k] ?? t[k];
  return pairs.map(([fg, bg, pair]) => ({ pair, ratio: contrast(get(fg), get(bg)) }));
}
