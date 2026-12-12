// Everything the app sets up once, outside React: the engine and document
// links, menu commands, clipboard and keyboard handling, touch and safe area.
// Called from main.tsx, so it runs once per page load.

import { editor, isTyping, runCommand } from "./commands";
import { onMenu } from "./engine/api";
import { installKeyboard } from "./keyboard";
import { trackSafeArea } from "./safeArea";
import { initDocument } from "./state/document";
import { initEditorFollowsSelection } from "./state/roll";
import { initMetronome } from "./state/metronome";
import { initTransport } from "./state/transport";
import { initTheme } from "./theme/applyTheme";
import { initUpdates } from "./state/updates";
import { initTouch } from "./touch";

/** Start the app's global wiring; returns a function that removes its listeners. */
export function startApp(): () => void {
  const stopTheme = initTheme();
  trackSafeArea();
  initTouch();
  initTransport();
  initDocument();
  void initMetronome();
  const stopUpdates = initUpdates();
  const stopFollowing = initEditorFollowsSelection();

  // Cut/copy/paste arrive as DOM clipboard events (from the Edit menu or ⌘-keys).
  const clipboard = (action: "copy" | "cut" | "paste") => (e: ClipboardEvent) => {
    if (!isTyping(document.activeElement) && editor()[action]()) e.preventDefault();
  };
  const handlers = { copy: clipboard("copy"), cut: clipboard("cut"), paste: clipboard("paste") };
  for (const [type, handler] of Object.entries(handlers)) document.addEventListener(type as "copy", handler);

  const stopMenu = onMenu(runCommand);
  const stopKeyboard = installKeyboard();

  return () => {
    for (const [type, handler] of Object.entries(handlers)) document.removeEventListener(type as "copy", handler);
    stopTheme();
    stopUpdates();
    stopFollowing();
    stopMenu();
    stopKeyboard();
  };
}
