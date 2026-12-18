import { useView } from "../state/view";
import { useEscapeToClose } from "./useEscapeToClose";
import { t, msg } from "../i18n";

type Row = [keys: string, action: string];

const SECTIONS: { title: string; rows: Row[] }[] = [
  {
    title: msg("Playback"),
    rows: [
      [msg("Space · ⇧Space"), msg("Play / stop the song · the loop in the editor")],
      [msg("↩ or Home"), msg("Back to the start")],
      ["L", msg("Loop region on / off")],
      ["K", msg("Metronome on / off (count-in: the menu beside it)")],
    ],
  },
  {
    title: msg("Timeline"),
    rows: [
      [msg("Drag in bar numbers"), msg("Move the playhead")],
      [msg("Double-click lane"), msg("New loop (opens it in the editor)")],
      [msg("Drag · ⌥ drag"), msg("Move clips · linked copy")],
      [msg("Drag right edge"), msg("Change the loop's length")],
      ["⌘T", msg("Split at the playhead")],
      ["⌘D", msg("Duplicate (linked)")],
      ["⌘U", msg("Make unique")],
      ["↑ ↓ · ⇧↑ ⇧↓", msg("Transpose clips a semitone · an octave")],
      ["M", msg("Mute / unmute clips")],
      ["A", msg("Show / hide the selected track's automation lanes")],
      [msg("Click · drag · double-click"), msg("Automation: add a point · box-select (⇧ adds) · delete a point")],
      [msg("Drag points · ⇧-click"), msg("Automation: move the selection (⇧ fine, ⌘ no snap) · add or remove a point")],
      [msg("Drag a segment's middle"), msg("Automation: bend into a curve; double-click to straighten")],
      [msg("Follow button (beside Snap)"), msg("Automation moves, copies and pastes with clips · or stays put")],
      ["⌘E", msg("Extract loop from the loop region")],
      [msg("E or double-click"), msg("Open the clip in the loop editor (E again closes it)")],
      ["⌘C ⌘X ⌘V", msg("Copy, cut, paste at the playhead")],
      ["⌫", msg("Delete")],
      [msg("⌘A · Esc"), msg("Select all · clear selection")],
      [msg("Double-click Sections lane"), msg("Mark a section (click it for loop, duplicate, delete)")],
      [msg("Drag from the Loops panel"), msg("Place a linked copy of a loop")],
      ["⌘\\", msg("Collapse or expand the track headers (drag their edge to resize)")],
    ],
  },
  {
    title: msg("Piano roll"),
    rows: [
      [msg("Double-click"), msg("Add a note · delete a note")],
      [msg("Right-click / drag"), msg("Erase notes")],
      ["↑ ↓ · ⇧↑ ⇧↓", msg("Transpose by a semitone · an octave")],
      ["⌥↑ ⌥↓", msg("Move by a step of the key's scale")],
      ["← →  · ⇧← ⇧→", msg("Nudge by a grid step · four")],
      [msg("⇧ while dragging"), msg("Move notes in time only")],
      [msg("⌘ while dragging"), msg("Ignore the grid")],
      ["Q · ⇧Q", msg("Snap starts · starts and lengths to the grid")],
      [msg("⌘-scroll · ⌥-scroll"), msg("Zoom time · row height")],
      [msg("Esc"), msg("Clear selection, close the Chord tool, then back to the sequence")],
    ],
  },
  {
    title: msg("Files and editing"),
    rows: [
      ["⌘N ⌘O", msg("New · open project")],
      ["⌘S ⇧⌘S", msg("Save · save as")],
      ["⌘I", msg("Import MIDI")],
      ["⇧⌘E · ⌥⌘E", msg("Export MIDI · audio")],
      ["⌥⌘N", msg("New song")],
      ["⇧⌘] · ⇧⌘[", msg("Next · previous song")],
      ["⌘Z ⇧⌘Z", msg("Undo · redo")],
      [msg("⌘/ or ?"), msg("This list")],
    ],
  },
];

export const toggleShortcuts = () => useView.setState((s) => ({ shortcutsOpen: !s.shortcutsOpen, settingsOpen: false, helpOpen: false }));
export const openShortcuts = () => useView.setState({ shortcutsOpen: true });
const close = () => useView.setState({ shortcutsOpen: false });

export function Shortcuts() {
  useEscapeToClose(close);
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="shortcuts" role="dialog" aria-label={t("Keyboard shortcuts")}>
        <header>
          <h2>{t("Keyboard shortcuts")}</h2>
          <button onClick={close} title={t("Close (Esc)")}>{t("Done")}</button>
        </header>
        <div className="shortcut-sections">
          {SECTIONS.map((s) => (
            <section key={s.title}>
              <h3>{t(s.title)}</h3>
              <dl>
                {s.rows.map(([keys, action]) => (
                  <div key={keys + action}>
                    <dt>{t(keys)}</dt>
                    <dd>{t(action)}</dd>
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
