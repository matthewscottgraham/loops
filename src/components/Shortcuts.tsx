import { useEffect } from "react";
import { useView } from "../state/view";

type Row = [keys: string, action: string];

const SECTIONS: { title: string; rows: Row[] }[] = [
  {
    title: "Playback",
    rows: [
      ["Space", "Play / stop (in the Loop view, just the loop)"],
      ["↩ or Home", "Back to the start"],
      ["L", "Loop region on / off"],
      ["K", "Metronome on / off (count-in: the menu beside it)"],
    ],
  },
  {
    title: "Timeline",
    rows: [
      ["Drag in bar numbers", "Move the playhead"],
      ["Double-click lane", "New loop (opens it in the editor)"],
      ["Drag · ⌥ drag", "Move clips · linked copy"],
      ["Drag right edge", "Repeat the loop"],
      ["⌘T", "Split at the playhead"],
      ["⌘D", "Duplicate (linked)"],
      ["⌘U", "Make unique"],
      ["↑ ↓ · ⇧↑ ⇧↓", "Transpose clips a semitone · an octave"],
      ["M", "Mute / unmute clips"],
      ["A", "Show / hide the selected track's automation lanes"],
      ["Click · drag · double-click", "Automation: add a point · box-select (⇧ adds) · delete a point"],
      ["Drag points · ⇧-click", "Automation: move the selection (⇧ fine, ⌘ no snap) · add or remove a point"],
      ["Drag a segment's middle", "Automation: bend it into a curve (or ⌥-drag the segment); double-click to straighten"],
      ["Follow button (beside Snap)", "Automation moves, copies and pastes with clips · or stays put"],
      ["⌘E", "Extract loop from the loop region"],
      ["E or double-click", "Open the clip in the Loop view (E again: back to the sequence)"],
      ["⌘C ⌘X ⌘V", "Copy, cut, paste at the playhead"],
      ["⌫", "Delete"],
      ["⌘A · Esc", "Select all · clear selection"],
      ["Double-click Sections lane", "Mark a section (click it for loop, duplicate, delete)"],
      ["Drag from the Loops panel", "Place a linked copy of a loop"],
    ],
  },
  {
    title: "Piano roll",
    rows: [
      ["Double-click", "Add a note · delete a note"],
      ["Right-click / drag", "Erase notes"],
      ["↑ ↓ · ⇧↑ ⇧↓", "Transpose by a semitone · an octave"],
      ["⌥↑ ⌥↓", "Move by a step of the key's scale"],
      ["← →  · ⇧← ⇧→", "Nudge by a grid step · four"],
      ["⌘ while dragging", "Ignore the grid"],
      ["Q · ⇧Q", "Snap starts · starts and lengths to the grid"],
      ["⌘-scroll · ⌥-scroll", "Zoom time · row height"],
      ["Esc", "Clear selection, close the Chord tool, then back to the sequence"],
    ],
  },
  {
    title: "Files and editing",
    rows: [
      ["⌘N ⌘O", "New · open project"],
      ["⌘S ⇧⌘S", "Save · save as"],
      ["⌘I · ⇧⌘I", "Import MIDI · TuxGuitar"],
      ["⇧⌘E · ⌥⌘E", "Export MIDI · audio"],
      ["⌘Z ⇧⌘Z", "Undo · redo"],
      ["⌘/ or ?", "This list"],
    ],
  },
];

export const toggleShortcuts = () => useView.setState((s) => ({ shortcutsOpen: !s.shortcutsOpen }));
const close = () => useView.setState({ shortcutsOpen: false });

export function Shortcuts() {
  useEffect(() => {
    // Capture phase, so Esc closes this before the editors see it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="shortcuts" role="dialog" aria-label="Keyboard shortcuts">
        <header>
          <h2>Keyboard shortcuts</h2>
          <button onClick={close} title="Close (Esc)">Done</button>
        </header>
        <div className="shortcut-sections">
          {SECTIONS.map((s) => (
            <section key={s.title}>
              <h3>{s.title}</h3>
              <dl>
                {s.rows.map(([keys, action]) => (
                  <div key={keys + action}>
                    <dt>{keys}</dt>
                    <dd>{action}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
