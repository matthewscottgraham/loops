// Stand-ins for the Mac's menu bar and keyboard on iPhone/iPad: a File menu in
// the transport, and an edit bar that floats up while clips or notes are
// selected (there's no ⌘C, ⌫ or right-click to reach those otherwise).
import { useLayoutEffect, useRef, useState } from "react";
import { headerWidth, isCompact, useCompact } from "../compact";
import { MenuIcon } from "./Icons";
import { clipEdits, selectedClips } from "../state/clipEdits";
import { fileCommands } from "../state/document";
import { chordEdits, noteEdits, openRoll, rollTarget, useRoll } from "../state/roll";
import { useView } from "../state/view";
import { useProject } from "../state/project";
import { Menu, Popover } from "./Popover";
import { engine } from "../engine/api";
import { currentAppearance, setAppearance, type Appearance } from "../theme/applyTheme";
import { openAcknowledgements } from "./Acknowledgements";

/**
 * The File menu, top left on iPhone/iPad (the Mac has its menu bar). Saving
 * is automatic (document.ts), so it has New, Open, Save As, Import from
 * Project and Share; Share
 * opens its own list (the project, or the song or a loop as MIDI or audio), and
 * Appearance picks light, dark or follow the system; Acknowledgements shows
 * the licences of what the app is built with.
 */
type Page = "file" | "share" | "appearance";

const APPEARANCE_ITEMS: { value: Appearance; label: string }[] = [
  { value: "system", label: "Match System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function FileMenuButton() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [page, setPage] = useState<Page>("file");
  // Phones: a menu icon, as there's little room in the transport.
  const phone = useCompact();
  const close = () => setAt(null);
  const button = useRef<HTMLButtonElement>(null);
  const hasClips = useProject((s) => s.project.clips.length > 0);
  const hasRegion = useProject((s) => !!s.project.loopRegion && s.project.loopRegion.endTick > s.project.loopRegion.startTick);
  // Read when the menu opens (that re-renders): the clip open in the piano roll, else the selection.
  const hasLoop = !!useRoll.getState().clipId || selectedClips().length > 0;
  const open = (which: Page) => {
    const r = button.current!.getBoundingClientRect();
    setPage(which);
    setAt({ x: r.left, y: r.bottom + 4 });
  };
  return (
    <>
      <button
        ref={button}
        className={`file-menu-button ${phone ? "icon" : ""} ${at ? "open" : ""}`}
        aria-label="File"
        aria-haspopup="menu"
        aria-expanded={!!at}
        title="New, open, save as, share and appearance"
        onClick={() => (at ? close() : open("file"))}
      >
        {phone ? <MenuIcon size={18} /> : "File"}
      </button>
      {at && (
        <Popover at={at} onClose={close} anchor={button.current}>
          <Menu
            onClose={close}
            items={
              page === "file"
                ? [
                    { label: "New…", onSelect: fileCommands.newProject },
                    { label: "Open…", onSelect: fileCommands.open },
                    { label: "Save As…", onSelect: fileCommands.saveAs, title: "Save a copy under another name; changes save automatically" },
                    { label: "Import from Project…", onSelect: fileCommands.importFromProject, title: "Bring tracks and loops over from another Crusty Loops project" },
                    "separator",
                    { label: "Share…", onSelect: () => open("share"), title: "Send the project, a MIDI file or audio to another device" },
                    "separator",
                    { label: "Appearance…", onSelect: () => open("appearance"), title: "Light, dark or follow the system" },
                    { label: "Acknowledgements", onSelect: openAcknowledgements, title: "Licences of the sounds and libraries in Crusty Loops" },
                  ]
                : page === "appearance"
                  ? APPEARANCE_ITEMS.map(({ value, label }) => ({ label, checked: currentAppearance() === value, onSelect: () => setAppearance(value) }))
                  : [
                    { label: "Project (.loops)", onSelect: fileCommands.exportProject, title: "Opens in Crusty Loops on the Mac" },
                    "separator",
                    { label: "Song as MIDI", onSelect: fileCommands.exportMidi, disabled: !hasClips },
                    { label: "Selected loop as MIDI", onSelect: () => fileCommands.exportLoop(), disabled: !hasLoop },
                    { label: "Loop region as MIDI", onSelect: fileCommands.exportRegion, disabled: !hasRegion || !hasClips },
                    ...(engine.canRenderAudio
                      ? [
                          "separator" as const,
                          { label: "Song as audio", onSelect: fileCommands.exportAudio, disabled: !hasClips, title: "A WAV file of what you hear" },
                          { label: "Selected loop as audio", onSelect: () => fileCommands.exportLoopAudio(), disabled: !hasLoop, title: "One pass, ready to repeat" },
                          { label: "Loop region as audio", onSelect: fileCommands.exportRegionAudio, disabled: !hasRegion || !hasClips },
                          "separator" as const,
                          { label: "Bank for games (.loopsbank)", onSelect: fileCommands.exportBank, title: "Every song, with its signals and sounds" },
                        ]
                      : []),
                  ]
            }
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
  const rollClip = useRoll((s) => s.clipId);
  const chordView = useRoll((s) => s.chordView);
  const project = useProject((s) => s.project);
  const clips = project.clips;
  // Only what still exists: an undo can take selected things away.
  const pattern = rollTarget(project, rollClip)?.pattern;
  const clipIds = useView((s) => s.selectedClipIds).filter((id) => clips.some((c) => c.id === id));
  const noteIds = useRoll((s) => s.selectedNoteIds).filter((id) => pattern?.notes.some((n) => n.id === id));
  const chordIds = useRoll((s) => s.selectedChordIds).filter((id) => pattern?.chords?.some((c) => c.id === id));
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
      { label: "Copy", run: chordEdits.copy },
      { label: "Cut", run: chordEdits.cut },
      { label: "Paste", run: chordEdits.paste, disabled: !chordEdits.hasClipboard(), title: "At the insert marker" },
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
      ...(clipIds.length === 1 ? [{ label: "Edit", run: () => openRoll(clipIds[0]), title: "Open the clip in the piano roll" }] : []),
      { label: "Copy", run: clipEdits.copy },
      { label: "Cut", run: clipEdits.cut },
      { label: "Duplicate", run: clipEdits.duplicateSelected },
      { label: "Split", run: clipEdits.splitSelected, title: "Split at the playhead" },
      ...(linked ? [{ label: "Make unique", run: clipEdits.makeUniqueSelected }] : []),
      { label: "Delete", run: clipEdits.deleteSelected, danger: true },
    ];
  }
  const lanes = useLanesBox(!inRoll && actions.length > 0);
  if (!actions.length) return null;

  return (
    <div
      className={`selection-bar ${inRoll ? "over-roll" : ""}`}
      role="toolbar"
      aria-label={`Edit ${what}`}
      style={lanes ? { left: lanes.left + lanes.width / 2, maxWidth: lanes.width - 16 } : undefined}
    >
      <span className="selection-count">{what}</span>
      {actions.map((a) => (
        <button key={a.label} className={a.danger ? "danger" : ""} disabled={a.disabled} title={a.title} onClick={after(a.run)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

/** Where the arrangement's clip lanes are on screen (right of the track headers), so the clip bar sits over them. */
function useLanesBox(on: boolean) {
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!on) return;
    const el = document.querySelector<HTMLElement>(".timeline");
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const left = r.left + headerWidth(isCompact());
      setBox({ left, width: Math.max(0, r.right - left) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [on]);
  return on ? box : null;
}
