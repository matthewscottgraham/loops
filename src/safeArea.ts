// Safe-area insets from the app (iOS), as --safe-top/right/bottom/left.
//
// In the iOS app, env(safe-area-inset-*) keeps the portrait values after the
// window turns to landscape (a Tauri window bug), so the Dynamic Island would
// cover the track names. The app works out the right ones and the CSS uses
// them in place of env(). Elsewhere they're never set, and env() applies.

import { invoke, isTauri } from "@tauri-apps/api/core";

const SIDES = ["top", "right", "bottom", "left"] as const;

async function update() {
  try {
    const insets = await invoke<number[]>("safe_area_insets");
    SIDES.forEach((side, i) => document.documentElement.style.setProperty(`--safe-${side}`, `${insets[i] ?? 0}px`));
  } catch {
    // Older app build without the command: env() alone.
  }
}

export function trackSafeArea() {
  if (!isTauri() || !/iPhone|iPad|iPod/.test(navigator.userAgent)) return;
  void update();
  // After a rotation the window's insets settle a moment after the resize.
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("resize", () => {
    void update();
    clearTimeout(timer);
    timer = setTimeout(update, 300);
  });
}
