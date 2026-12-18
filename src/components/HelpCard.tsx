// Help → Getting Started (or the ? at the end of the top bar): the few steps
// from an empty song to music a game can play.

import { useEffect, useRef } from "react";
import { useView } from "../state/view";
import { openShortcuts } from "./Shortcuts";
import { useEscapeToClose } from "./useEscapeToClose";
import { t, msg } from "../i18n";

export const toggleHelp = () => useView.setState((s) => ({ helpOpen: !s.helpOpen, settingsOpen: false, shortcutsOpen: false }));
const close = () => useView.setState({ helpOpen: false });

const STEPS: { title: string; text: string }[] = [
  { title: msg("Make a loop"), text: msg("Double-click a track's lane. The loop opens in the editor: click to add notes, Space to play.") },
  { title: msg("Place it"), text: msg("Drag the clip's right edge to change the loop's length. ⌥-drag a clip, or drag from Loops, for a linked copy: edit one and every copy changes.") },
  { title: msg("Add sections"), text: msg("Double-click the Sections lane to mark Intro, Verse and so on. Click a section to make it loop or go to another.") },
  { title: msg("Make it follow the game"), text: msg("Parameters in the top bar move volumes, filters and tempo. Signals start songs and jump to sections. Try both in Play mode.") },
  { title: msg("Export"), text: msg("File → Export Bank for Games… for the Unity package. MIDI and WAV export are in the File menu too.") },
];

export function HelpCard() {
  const done = useRef<HTMLButtonElement>(null);
  useEscapeToClose(close);
  useEffect(() => done.current?.focus(), []);

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="card help-card" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <header>
          <h2 id="help-title">{t("Getting started")}</h2>
          <button ref={done} onClick={close} title={t("Close (Esc)")}>
            {t("Done")}
          </button>
        </header>
        <ol className="help-steps">
          {STEPS.map((s) => (
            <li key={s.title}>
              <h3>{t(s.title)}</h3>
              <p>{t(s.text)}</p>
            </li>
          ))}
        </ol>
        <footer>
          <button
            onClick={() => {
              close();
              openShortcuts();
            }}
          >
            {t("Keyboard shortcuts")}
          </button>
        </footer>
      </div>
    </div>
  );
}
