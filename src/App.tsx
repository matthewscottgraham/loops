import { useEffect } from "react";
import { Mixer } from "./components/Mixer";
import { Timeline } from "./components/Timeline";
import { Transport } from "./components/Transport";
import { toggleLoop } from "./model/actions";
import { useProject } from "./state/project";
import { initTransport, seek, stop, togglePlay, useTransport } from "./state/transport";
import { toggleMixer, useView } from "./state/view";
import "./styles.css";

initTransport();

// Sliders keep focus after a drag; only text entry should swallow shortcuts.
const isTyping = (t: EventTarget | null) =>
  (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox") ||
  t instanceof HTMLTextAreaElement ||
  (t instanceof HTMLElement && t.isContentEditable);

export default function App() {
  const mixerOpen = useView((s) => s.mixerOpen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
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
