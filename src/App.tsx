import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { Shortcuts, toggleShortcuts } from "./components/Shortcuts";
import { SelectionBar } from "./components/CommandBar";
import { shareInsteadOfSave } from "./files/io";
import { PianoRoll } from "./components/PianoRoll";
import { Timeline } from "./components/Timeline";
import { Transport } from "./components/Transport";
import { onMenu } from "./engine/api";
import { toggleLoop } from "./model/actions";
import { clipEdits, selectedClips } from "./state/clipEdits";
import { fileCommands, initDocument } from "./state/document";
import { soundfontCommands } from "./state/soundfont";
import { useProject } from "./state/project";
import { initTransport, seek, stop, togglePlay, useTransport } from "./state/transport";
import { closeCard, closeRoll, gridTicksNow, noteEdits, openRoll, selectedNotes, selectNotes, toggleDrawMode, useRoll } from "./state/roll";
import { selectClips, useView } from "./state/view";
import "./styles.css";

initTransport();
initDocument();

// Sliders keep focus after a drag; only text entry should swallow shortcuts.
const isTyping = (t: EventTarget | null) =>
  (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox") ||
  t instanceof HTMLTextAreaElement ||
  t instanceof HTMLSelectElement ||
  (t instanceof HTMLElement && t.isContentEditable);

const rollFocused = () => useView.getState().focus === "roll" && useRoll.getState().clipId !== null;

/** Edit commands act on notes when the piano roll has focus, otherwise on clips. */
const editor = () =>
  rollFocused()
    ? { copy: noteEdits.copy, cut: noteEdits.cut, paste: noteEdits.paste, deleteSelected: noteEdits.deleteSelected, selectAll: noteEdits.selectAll, duplicate: noteEdits.duplicate, makeUnique: noteEdits.makeUnique }
    : { copy: clipEdits.copy, cut: clipEdits.cut, paste: () => clipEdits.paste(), deleteSelected: clipEdits.deleteSelected, selectAll: clipEdits.selectAll, duplicate: clipEdits.duplicateSelected, makeUnique: clipEdits.makeUniqueSelected };

/** Commands that come from the native menu (or ⌘-keys in the browser preview). */
function runCommand(id: string) {
  if (id.startsWith("recent:")) return fileCommands.openRecent(Number(id.slice(7)));
  switch (id) {
    case "undo":
      return useProject.getState().undo();
    case "redo":
      return useProject.getState().redo();
    case "duplicate":
      return editor().duplicate();
    case "split":
      return clipEdits.splitSelected();
    case "make-unique":
      return editor().makeUnique();
    case "extract-loop":
      return fileCommands.extractLoop();
    case "new":
      return fileCommands.newProject();
    case "open":
      return fileCommands.open();
    case "save":
      return fileCommands.save();
    case "save-as":
      return fileCommands.saveAs();
    case "import-midi":
      return fileCommands.importMidi();
    case "import-tuxguitar":
      return fileCommands.importTuxGuitar();
    case "export-midi":
      return fileCommands.exportMidi();
    case "export-loop":
      return fileCommands.exportLoop();
    case "export-region":
      return fileCommands.exportRegion();
    case "choose-soundfont":
      return soundfontCommands.choose();
    case "bundled-soundfont":
      return soundfontCommands.useBundled();
    case "shortcuts":
      return toggleShortcuts();
    case "clear-recent":
      return fileCommands.clearRecent();
    case "open-pending":
      return fileCommands.openPending();
    case "quit":
    case "close-requested":
      return fileCommands.quit();
    case "select-all": {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && isTyping(el)) el.select();
      else editor().selectAll();
      return;
    }
  }
}

/** Keys that only mean something in the piano roll. Returns true if handled. */
function rollKey(e: KeyboardEvent): boolean {
  const step = e.shiftKey ? 12 : 1;
  switch (e.code) {
    case "KeyQ":
      noteEdits.quantize(e.shiftKey);
      return true;
    case "KeyB":
      toggleDrawMode();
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
      else if (useRoll.getState().card) closeCard();
      else closeRoll();
      return true;
  }
  return false;
}

// Global listeners, registered once (hot reload re-runs this module in dev).
const w = window as unknown as { __looperGlobals?: boolean };
if (!w.__looperGlobals) {
  w.__looperGlobals = true;
  onMenu((id) => runCommand(id));

  // Cut/copy/paste arrive as DOM clipboard events (from the Edit menu or ⌘-keys).
  document.addEventListener("copy", (e) => {
    if (!isTyping(document.activeElement) && editor().copy()) e.preventDefault();
  });
  document.addEventListener("cut", (e) => {
    if (!isTyping(document.activeElement) && editor().cut()) e.preventDefault();
  });
  document.addEventListener("paste", (e) => {
    if (!isTyping(document.activeElement) && editor().paste()) e.preventDefault();
  });
}

// ⌘-shortcuts match the typed letter (as macOS does), so they follow the keyboard layout.
const META_COMMANDS: Record<string, string> = {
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
};
const SHIFT_META_COMMANDS: Record<string, string> = { z: "redo", s: "save-as", e: "export-midi", i: "import-tuxguitar" };

export default function App() {
  const shortcutsOpen = useView((s) => s.shortcutsOpen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey) {
        // Clip copy/paste. If the native Edit menu takes the key instead, the
        // DOM clipboard listeners above handle it; handling it here cancels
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
        const cmd = e.shiftKey ? SHIFT_META_COMMANDS[letter] : META_COMMANDS[letter];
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
      if (useView.getState().shortcutsOpen) return;
      if (rollFocused() && rollKey(e)) {
        e.preventDefault();
        return;
      }
      switch (e.code) {
        case "Space":
          e.preventDefault();
          togglePlay();
          break;
        case "KeyL":
          useProject.getState().edit("Toggle loop", toggleLoop);
          break;
        case "Backspace":
        case "Delete":
          if (editor().deleteSelected()) e.preventDefault();
          break;
        case "Escape":
          selectClips([]);
          break;
        case "KeyE": {
          // Open the selected clip in the piano roll (or close it).
          const [first] = selectedClips();
          if (useRoll.getState().clipId) closeRoll();
          else if (first) openRoll(first);
          break;
        }
        case "Home":
        case "Enter":
          e.preventDefault();
          if (useTransport.getState().playing) stop().then(() => seek(0));
          else seek(0);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="app">
      <Transport />
      <Timeline />
      <PianoRoll />
      {/* iPhone/iPad: no keyboard or right-click, so selections get an edit bar. */}
      {shareInsteadOfSave && <SelectionBar />}
      {shortcutsOpen && <Shortcuts />}
    </div>
  );
}
