// The right-click (or long-press) menu for selected clips.

import type { Project } from "../../model/types";
import { engine } from "../../engine/api";
import { clipEdits, playheadTick } from "../../state/clipEdits";
import { fileCommands } from "../../state/document";
import { openRoll } from "../../state/roll";
import { useView } from "../../state/view";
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
  const items: (MenuItem | "separator")[] = [
    { label: "Edit notes", shortcut: "E", onSelect: () => openRoll(clipId), disabled: !clip },
    { label: "Rename loop", onSelect: onRename, disabled: !clip },
    { label: "Duplicate (linked)", shortcut: "⌘D", onSelect: clipEdits.duplicateSelected },
    { label: "Split at playhead", shortcut: "⌘T", onSelect: clipEdits.splitSelected, disabled: !canSplit, title: canSplit ? undefined : "Move the playhead inside the clip first" },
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
  return <Menu items={items} onClose={onClose} />;
}
