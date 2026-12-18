// Keyboard shortcuts. In the app, ⌘-keys with a menu item are handled by the
// native menu; the browser preview has no menu, so they're mapped here.

import { isTauri } from "@tauri-apps/api/core";
import { toggleMetronome } from "./state/metronome";
import { editor, isTyping, rollFocused, runCommand, type CommandId } from "./commands";
import { toggleShortcuts } from "./components/Shortcuts";
import { toggleLoop } from "./model/actions";
import { clipEdits, selectedClips } from "./state/clipEdits";
import { selectPoints, toggleAutomation } from "./state/automation";
import { useProject } from "./state/project";
import { chordViewActive, closeCard, gridTicksNow, loopShown, showLoop, showSequence, noteEdits, openRoll, selectedNotes, selectNotes, useRoll } from "./state/roll";
import { seek, stop, useTransport } from "./state/transport";
import { toggleLoopPlayback, togglePlayback } from "./state/playback";
import { selectClips, useView } from "./state/view";
import { t } from "./i18n";

// ⌘-shortcuts match the typed letter (as macOS does), so they follow the keyboard layout.
const META_COMMANDS: Record<string, CommandId> = {
  d: "duplicate",
  t: "split",
  u: "make-unique",
  a: "select-all",
  z: "undo",
  e: "extract-loop",
  o: "open",
  s: "save",
  i: "import-midi",
  "/": "shortcuts",
  ",": "settings",
  "\\": "toggle-track-headers",
};
const SHIFT_META_COMMANDS: Record<string, CommandId> = {
  z: "redo",
  s: "save-as",
  e: "export-midi",
  // ⇧⌘] and ⇧⌘[: the shifted keys read as braces on most layouts.
  "]": "song-next",
  "}": "song-next",
  "[": "song-previous",
  "{": "song-previous",
};
/** ⌥⌘ shortcuts, matched by key code: ⌥ changes the typed letter. */
const ALT_META_CODES: Record<string, CommandId> = { KeyN: "song-new" };

/** Keys that only mean something in the piano roll. Returns true if handled. */
function rollKey(e: KeyboardEvent): boolean {
  const step = e.shiftKey ? 12 : 1;
  switch (e.code) {
    case "KeyQ":
      noteEdits.quantize(e.shiftKey);
      return true;
    case "ArrowUp":
      noteEdits.nudge(0, step);
      return selectedNotes().length > 0;
    case "ArrowDown":
      noteEdits.nudge(0, -step);
      return selectedNotes().length > 0;
    case "ArrowLeft":
    case "ArrowRight": {
      const g = Math.max(gridTicksNow(), 1) * (e.shiftKey ? 4 : 1);
      noteEdits.nudge(e.code === "ArrowLeft" ? -g : g, 0);
      return selectedNotes().length > 0;
    }
    case "Escape":
      if (selectedNotes().length) selectNotes([]);
      else if (useRoll.getState().card && !chordViewActive()) closeCard();
      else showSequence();
      return true;
  }
  return false;
}

function onKey(e: KeyboardEvent) {
  if (isTyping(e.target)) return;
  if (e.metaKey || e.ctrlKey) {
    // Clip copy/paste. If the native Edit menu takes the key instead, the
    // DOM clipboard listeners (startup.ts) handle it; handling it here cancels
    // the clipboard event, so it never runs twice.
    const letter = e.key.length === 1 ? e.key.toLowerCase() : "";
    const ed = editor();
    const clip = !e.shiftKey && { c: ed.copy, x: ed.cut, v: ed.paste }[letter];
    if (clip) {
      if (clip()) e.preventDefault();
      return;
    }
    // In the app the native menu handles these; the browser preview has no menu.
    if (isTauri()) return;
    const cmd = e.altKey ? ALT_META_CODES[e.code] : e.shiftKey ? SHIFT_META_COMMANDS[e.key] ?? SHIFT_META_COMMANDS[letter] : META_COMMANDS[letter];
    if (cmd) {
      e.preventDefault();
      runCommand(cmd);
    }
    return;
  }
  if (e.altKey) {
    // ⌥↑ / ⌥↓ in the piano roll: move by steps of the key's scale.
    if (rollFocused() && (e.code === "ArrowUp" || e.code === "ArrowDown") && noteEdits.scaleStep(e.code === "ArrowUp" ? 1 : -1)) e.preventDefault();
    return;
  }
  if (e.key === "?") {
    toggleShortcuts();
    return;
  }
  const { shortcutsOpen, acknowledgementsOpen } = useView.getState();
  if (shortcutsOpen || acknowledgementsOpen) return;
  if (rollFocused() && rollKey(e)) {
    e.preventDefault();
    return;
  }
  switch (e.code) {
    case "Space":
      e.preventDefault();
      if (e.shiftKey) void toggleLoopPlayback();
      else void togglePlayback();
      break;
    case "KeyL":
      useProject.getState().edit(t("Toggle loop"), toggleLoop);
      break;
    case "KeyK":
      toggleMetronome();
      break;
    case "KeyA": {
      // Show or hide the selected track's automation lanes.
      const track = useView.getState().selectedTrackId;
      if (!loopShown() && track) toggleAutomation(track);
      break;
    }
    case "KeyM":
      if (!loopShown()) clipEdits.toggleMuteSelected();
      break;
    case "ArrowUp":
    case "ArrowDown": {
      // Transpose the selected clips: a semitone, or an octave with ⇧ (as notes move in the piano roll).
      const by = (e.code === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1);
      if (!loopShown() && clipEdits.transposeSelected(by)) e.preventDefault();
      break;
    }
    case "Backspace":
    case "Delete":
      if (editor().deleteSelected()) e.preventDefault();
      break;
    case "Escape":
      selectClips([]);
      selectPoints(null);
      break;
    case "KeyE": {
      // Switch between the sequence and the loop editor (opening the selected clip).
      const [first] = selectedClips();
      if (loopShown()) showSequence();
      else if (first) openRoll(first);
      else showLoop();
      break;
    }
    case "Home":
    case "Enter":
      e.preventDefault();
      if (useTransport.getState().playing) stop().then(() => seek(0));
      else seek(0);
      break;
  }
}

/** Start handling shortcuts; returns a function that stops. */
export function installKeyboard(): () => void {
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
