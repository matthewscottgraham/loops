import type { CSSProperties } from "react";

/** Style that fills a slider's track from its start to `value` (see `input[type=range]` in styles.css). */
export function levelFill(value: number, min = 0, max = 1): CSSProperties {
  const pct = ((value - min) / (max - min)) * 100;
  return { "--lo": "0%", "--hi": `${pct}%` } as CSSProperties;
}

/** Style that fills a pan slider (−1…1) from the centre to `value`. */
export function panFill(pan: number): CSSProperties {
  const pct = (pan + 1) * 50;
  return { "--lo": `${Math.min(50, pct)}%`, "--hi": `${Math.max(50, pct)}%` } as CSSProperties;
}
