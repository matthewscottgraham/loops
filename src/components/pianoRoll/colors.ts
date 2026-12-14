// The piano roll's canvas colours, read from the theme's CSS custom properties
// (canvas can't use var() or color-mix) and cached until the theme changes.

import { alpha } from "../../theme/color";
import { themeVersion } from "../../theme/applyTheme";

function read() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => {
    const value = css.getPropertyValue(`--${name}`).trim();
    return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  };
  const accent = v("accent", "#f0883e");
  const overlay = v("overlay", "#ffffff");
  const outsideAlpha = Number.parseFloat(css.getPropertyValue("--outside-alpha"));
  const panel = v("panel", "#202124");
  return {
    white: v("roll-row", "#222326"),
    black: v("roll-row-black", "#1c1d1f"),
    outOfScale: v("roll-row-out", "#18191b"),
    inScale: alpha(overlay, 0.035),
    root: alpha(accent, 0.09),
    rowLine: alpha(overlay, 0.03),
    octave: alpha(overlay, 0.11),
    gridLine: alpha(overlay, 0.04),
    beatLine: alpha(overlay, 0.08),
    barLine: alpha(overlay, 0.19),
    rulerTick: alpha(overlay, 0.15),
    rulerBar: alpha(overlay, 0.35),
    velGuide: alpha(overlay, 0.06),
    outside: alpha(v("outside", "#08080a"), Number.isFinite(outsideAlpha) ? outsideAlpha : 0.55),
    accent,
    accentSoft: alpha(accent, 0.1),
    insert: alpha(accent, 0.45),
    text: v("text", "#e6e6e8"),
    muted: v("muted", "#94959b"),
    playhead: v("strong", "#ffffff"),
    rulerBg: panel,
    velBg: v("vel-bg", "#1c1d1f"),
    keyWhite: v("key-white", "#d6d7db"),
    keyWhiteOut: v("key-white-out", "#9a9ba1"),
    keyBlack: v("key-black", "#17181a"),
    drumRow: v("drum-row", "#2a2b2f"),
    drumRowEmpty: panel,
  };
}

let cache: ReturnType<typeof read> | null = null;
let cachedVersion = -1;

export function rollColors() {
  if (!cache || cachedVersion !== themeVersion()) {
    cache = read();
    cachedVersion = themeVersion();
  }
  return cache;
}
