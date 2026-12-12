// The right-click (or long-press) menu for selected clips.

import type { Project } from "../../model/types";
import { engine } from "../../engine/api";
import { clipEdits, playheadTick } from "../../state/clipEdits";
import { fileCommands } from "../../state/document";
import { openRoll } from "../../state/roll";
import { useView } from "../../state/view";
import { formatTranspose } from "../../model/clips";
import { MAX_TRANSPOSE } from "../../model/types";
import { Menu, type MenuItem } from "../Popover";

export function ClipMenu({ project, clipId, onClose, onRename }: { project: Project; clipId: string; onClose: () => void; onRename: () => void }) {
  const ids = useView((s) => s.selectedClipIds);
  const tick = playheadTick();
  const sel = project.clips.filter((c) => ids.includes(c.id));
  const canSplit = sel.some((c) => tick > c.startTick && tick < c.startTick + c.lengthTicks);
  const anyLinked = sel.some((c) => project.clips.filter((o) => o.patternId === c.patternId).length > 1);
  const clip = project.clips.find((c) => c.id === clipId);
  const lr = project.loopRegion;
  const canExtract = !!lr && lr.endTick > lr.startTick && sel.some((c) => c.startTick < lr.endTick && c.startTick + c.lengthTicks > lr.startTick);
  const anyMuted = sel.some((c) => c.muted);
  const allMuted = sel.length > 0 && sel.every((c) => c.muted);
  const items: (MenuItem | "separator")[] = [
    { label: "Edit notes", shortcut: "E", onSelect: () => openRoll(clipId), disabled: !clip },
    { label: "Rename loop", onSelect: onRename, disabled: !clip },
    { label: "Duplicate (linked)", shortcut: "⌘D", onSelect: clipEdits.duplicateSelected },
    { label: "Split at playhead", shortcut: "⌘T", onSelect: clipEdits.splitSelected, disabled: !canSplit, title: canSplit ? undefined : "Move the playhead inside the clip first" },
    {
      label: allMuted ? (sel.length > 1 ? "Unmute clips" : "Unmute clip") : sel.length > 1 ? "Mute clips" : "Mute clip",
      shortcut: "M",
      onSelect: clipEdits.toggleMuteSelected,
      disabled: !sel.length,
      title: anyMuted && !allMuted ? "Mutes them all" : "A muted clip is left out of playback and export; other linked copies still play",
    },
    { label: "Make unique", shortcut: "⌘U", onSelect: clipEdits.makeUniqueSelected, disabled: !anyLinked, title: anyLinked ? undefined : "Only linked clips can be made unique" },
    {
      label: "Extract loop from loop region",
      shortcut: "⌘E",
      onSelect: fileCommands.extractLoop,
      disabled: !canExtract,
      title: canExtract ? "Make the part inside the loop region a loop of its own" : "Mark the bars first: drag in the loop strip above the bar numbers",
    },
    { label: "Export loop as MIDI…", onSelect: () => fileCommands.exportLoop(clipId), disabled: !clip, title: "One pass of this loop, to drop into another app" },
    ...(engine.canRenderAudio
      ? [{ label: "Export loop as audio…", onSelect: () => fileCommands.exportLoopAudio(clipId), disabled: !clip, title: "One pass of this loop as a WAV file, ready to repeat" }]
      : []),
    "separator",
    { label: "Copy", shortcut: "⌘C", onSelect: clipEdits.copy },
    { label: "Cut", shortcut: "⌘X", onSelect: clipEdits.cut },
    "separator",
    { label: sel.length > 1 ? `Delete ${sel.length} clips` : "Delete clip", shortcut: "⌫", onSelect: clipEdits.deleteSelected, danger: true },
  ];
  return (
    <>
      <TransposeRow project={project} ids={sel.map((c) => c.id)} />
      <div className="menu-separator" />
      <Menu items={items} onClose={onClose} />
    </>
  );
}

/** Transpose the selected clips: a semitone or an octave at a time. Stays open while you step. */
function TransposeRow({ project, ids }: { project: Project; ids: string[] }) {
  const sel = project.clips.filter((c) => ids.includes(c.id) && !project.tracks.find((t) => t.id === c.trackId)?.isDrum);
  const values = [...new Set(sel.map((c) => c.transpose ?? 0))];
  const value = values.length === 1 ? values[0] : null;
  const none = sel.length === 0;
  const lo = Math.min(...sel.map((c) => c.transpose ?? 0));
  const hi = Math.max(...sel.map((c) => c.transpose ?? 0));
  const shown = none ? "—" : value === null ? "Mixed" : formatTranspose(value);
  const hint = none ? "Drum loops can't be transposed" : "Plays this copy higher or lower; the loop's notes and its other copies stay as they are";
  const step = (by: number, label: string, key: string, disabled: boolean) => (
    <button aria-label={label} title={`${label} (${key})`} disabled={none || disabled} onClick={() => clipEdits.transposeSelected(by)}>
      {by > 0 ? `+${by}` : `−${-by}`}
    </button>
  );
  return (
    <div className="clip-transpose" role="group" aria-label="Transpose" title={hint}>
      <span className="clip-transpose-label">Transpose</span>
      {step(-12, "Down an octave", "⇧↓", lo <= -MAX_TRANSPOSE)}
      {step(-1, "Down a semitone", "↓", lo <= -MAX_TRANSPOSE)}
      <output className="clip-transpose-value" aria-live="polite" aria-label={`Transpose: ${none ? "not available" : value === null ? "mixed" : `${value} semitones`}`}>
        {shown}
      </output>
      {step(1, "Up a semitone", "↑", hi >= MAX_TRANSPOSE)}
      {step(12, "Up an octave", "⇧↑", hi >= MAX_TRANSPOSE)}
      <button className="clip-transpose-reset" disabled={none || (lo === 0 && hi === 0)} onClick={() => clipEdits.transposeSelected(null)} title="Back to the loop's own pitch">
        Reset
      </button>
    </div>
  );
}
