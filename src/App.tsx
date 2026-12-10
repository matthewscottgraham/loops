import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { Mixer } from "./components/Mixer";
import { Timeline } from "./components/Timeline";
import { Transport } from "./components/Transport";
import { onMenu } from "./engine/api";
import { toggleLoop } from "./model/actions";
import { clipEdits } from "./state/clipEdits";
import { useProject } from "./state/project";
import { initTransport, seek, stop, togglePlay, useTransport } from "./state/transport";
import { selectClips, toggleMixer, useView } from "./state/view";
import "./styles.css";

initTransport();

// Sliders keep focus after a drag; only text entry should swallow shortcuts.
const isTyping = (t: EventTarget | null) =>
  (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox") ||
  t instanceof HTMLTextAreaElement ||
  t instanceof HTMLSelectElement ||
  (t instanceof HTMLElement && t.isContentEditable);

/** Commands that come from the native menu (or ⌘-keys in the browser preview). */
function runCommand(id: string) {
  switch (id) {
    case "undo":
      return useProject.getState().undo();
    case "redo":
      return useProject.getState().redo();
    case "duplicate":
      return clipEdits.duplicateSelected();
    case "split":
      return clipEdits.splitSelected();
    case "make-unique":
      return clipEdits.makeUniqueSelected();
    case "select-all": {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && isTyping(el)) el.select();
      else clipEdits.selectAll();
      return;
    }
  }
}

// Global listeners, registered once (hot reload re-runs this module in dev).
const w = window as unknown as { __looperGlobals?: boolean };
if (!w.__looperGlobals) {
  w.__looperGlobals = true;
  onMenu((id) => runCommand(id));

  // Cut/copy/paste arrive as DOM clipboard events (from the Edit menu or ⌘-keys).
  document.addEventListener("copy", (e) => {
    if (!isTyping(document.activeElement) && clipEdits.copy()) e.preventDefault();
  });
  document.addEventListener("cut", (e) => {
    if (!isTyping(document.activeElement) && clipEdits.cut()) e.preventDefault();
  });
  document.addEventListener("paste", (e) => {
    if (!isTyping(document.activeElement) && clipEdits.paste()) e.preventDefault();
  });
}

// ⌘-shortcuts match the typed letter (as macOS does), so they follow the keyboard layout.
const META_COMMANDS: Record<string, string> = { d: "duplicate", t: "split", u: "make-unique", a: "select-all", z: "undo" };

export default function App() {
  const mixerOpen = useView((s) => s.mixerOpen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey) {
        // Clip copy/paste. If the native Edit menu takes the key instead, the
        // DOM clipboard listeners above handle it; handling it here cancels
        // the clipboard event, so it never runs twice.
        const letter = e.key.length === 1 ? e.key.toLowerCase() : "";
        const clip = !e.shiftKey && { c: clipEdits.copy, x: clipEdits.cut, v: () => clipEdits.paste() }[letter];
        if (clip) {
          if (clip()) e.preventDefault();
          return;
        }
        // In the app the native menu handles these; the browser preview has no menu.
        if (isTauri()) return;
        const cmd = letter === "z" && e.shiftKey ? "redo" : META_COMMANDS[letter];
        if (cmd) {
          e.preventDefault();
          runCommand(cmd);
        }
        return;
      }
      if (e.altKey) return;
      switch (e.code) {
        case "Space":
          e.preventDefault();
          togglePlay();
          break;
        case "KeyX":
          toggleMixer();
          break;
        case "KeyL":
          useProject.getState().edit("Toggle loop", toggleLoop);
          break;
        case "Backspace":
        case "Delete":
          if (clipEdits.deleteSelected()) e.preventDefault();
          break;
        case "Escape":
          selectClips([]);
          break;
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
      {mixerOpen && <Mixer />}
    </div>
  );
}
