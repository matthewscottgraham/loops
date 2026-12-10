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
    let insets = await invoke<number[]>("safe_area_insets");
    // The app corrects portrait insets left over in landscape, but only when
    // UIKit admits to being in landscape, and on a real iPhone it may not.
    // The viewport's shape settles it: wider than tall with insets only on
    // top and bottom means they're the portrait ones. Pad both sides (the
    // Dynamic Island is on one, and the phone may turn over) and keep a
    // home-bar margin at the bottom, as iOS does in landscape.
    const [top, right, bottom, left] = insets;
    if (window.innerWidth > window.innerHeight && !left && !right && top > 0) {
      insets = [0, top, Math.min(bottom, 21), top];
    }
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
