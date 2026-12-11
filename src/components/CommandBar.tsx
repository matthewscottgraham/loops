// Stand-ins for the Mac's menu bar and keyboard on iPhone/iPad: a File menu in
// the transport, and an edit bar that floats up while clips or notes are
// selected (there's no ⌘C, ⌫ or right-click to reach those otherwise).
import { useState } from "react";
import { clipEdits } from "../state/clipEdits";
import { fileCommands } from "../state/document";
import { chordEdits, noteEdits, useRoll } from "../state/roll";
import { soundfontCommands } from "../state/soundfont";
import { useView } from "../state/view";
import { useProject } from "../state/project";
import { Menu, Popover } from "./Popover";

/** File menu: what the Mac app's File menu (and SoundFont items) do. */
export function FileMenuButton() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const close = () => setAt(null);
  return (
    <>
      <button
        className={`file-menu-button ${at ? "on" : ""}`}
        title="New, open, save and import"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        File
      </button>
      {at && (
        <Popover at={at} onClose={close}>
          <Menu
            onClose={close}
            items={[
              { label: "New", onSelect: fileCommands.newProject },
              { label: "Open…", onSelect: fileCommands.open },
              { label: "Save", onSelect: fileCommands.save },
              { label: "Save As…", onSelect: fileCommands.saveAs },
              "separator",
              { label: "Import MIDI…", onSelect: fileCommands.importMidi },
              { label: "Import TuxGuitar…", onSelect: fileCommands.importTuxGuitar },
              "separator",
              { label: "Choose SoundFont…", onSelect: soundfontCommands.choose },
              { label: "Use Built-in SoundFont", onSelect: soundfontCommands.useBundled },
            ]}
          />
        </Popover>
      )}
    </>
  );
}

interface Action {
  label: string;
  run: () => unknown;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
}

/** Edit actions for the current selection: notes when the piano roll has focus, otherwise clips. */
export function SelectionBar() {
  const focus = useView((s) => s.focus);
  const clipIds = useView((s) => s.selectedClipIds);
  const rollClip = useRoll((s) => s.clipId);
  const noteIds = useRoll((s) => s.selectedNoteIds);
  const chordIds = useRoll((s) => s.selectedChordIds);
  const chordView = useRoll((s) => s.chordView);
  const clips = useProject((s) => s.project.clips);
  // Copying changes no selection, but Paste should appear straight after it.
  const [, bump] = useState(0);
  const after = (f: () => unknown) => () => {
    f();
    bump((n) => n + 1);
  };

  const inRoll = focus === "roll" && rollClip !== null;
  let actions: Action[] = [];
  let what = "";
  if (inRoll && chordView === "chords" && chordIds.length) {
    what = chordIds.length === 1 ? "1 chord" : `${chordIds.length} chords`;
    actions = [
      { label: "Duplicate", run: chordEdits.duplicateSelected },
      { label: "Delete", run: chordEdits.deleteSelected, danger: true },
    ];
  } else if (inRoll && noteIds.length) {
    what = noteIds.length === 1 ? "1 note" : `${noteIds.length} notes`;
    actions = [
      { label: "Copy", run: noteEdits.copy },
      { label: "Cut", run: noteEdits.cut },
      { label: "Paste", run: noteEdits.paste, disabled: !noteEdits.hasClipboard(), title: "At the insert point" },
      { label: "Duplicate", run: noteEdits.duplicate },
      { label: "Delete", run: noteEdits.deleteSelected, danger: true },
    ];
  } else if (!inRoll && clipIds.length) {
    const linked = clips.some((c) => clipIds.includes(c.id) && clips.some((o) => o.id !== c.id && o.patternId === c.patternId));
    what = clipIds.length === 1 ? "1 clip" : `${clipIds.length} clips`;
    actions = [
      { label: "Copy", run: clipEdits.copy },
      { label: "Cut", run: clipEdits.cut },
      { label: "Duplicate", run: clipEdits.duplicateSelected },
      { label: "Split", run: clipEdits.splitSelected, title: "Split at the playhead" },
      ...(linked ? [{ label: "Make unique", run: clipEdits.makeUniqueSelected }] : []),
      { label: "Delete", run: clipEdits.deleteSelected, danger: true },
    ];
  }
  if (!actions.length) return null;

  return (
    <div className={`selection-bar ${inRoll ? "over-roll" : ""}`} role="toolbar" aria-label={`Edit ${what}`}>
      <span className="selection-count">{what}</span>
      {actions.map((a) => (
        <button key={a.label} className={a.danger ? "danger" : ""} disabled={a.disabled} title={a.title} onClick={after(a.run)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}
