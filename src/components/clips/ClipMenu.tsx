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
import { t } from "../../i18n";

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
    { label: t("Edit notes"), shortcut: "E", onSelect: () => openRoll(clipId), disabled: !clip },
    { label: t("Rename loop"), onSelect: onRename, disabled: !clip },
    { label: t("Duplicate (linked)"), shortcut: "⌘D", onSelect: clipEdits.duplicateSelected },
    { label: t("Split at playhead"), shortcut: "⌘T", onSelect: clipEdits.splitSelected, disabled: !canSplit, title: canSplit ? undefined : t("Move the playhead inside the clip first") },
    {
      label: allMuted ? (sel.length > 1 ? t("Unmute clips") : t("Unmute clip")) : sel.length > 1 ? t("Mute clips") : t("Mute clip"),
      shortcut: "M",
      onSelect: clipEdits.toggleMuteSelected,
      disabled: !sel.length,
      title: anyMuted && !allMuted ? t("Mutes them all") : t("A muted clip is left out of playback and export; other linked copies still play"),
    },
    { label: t("Make unique"), shortcut: "⌘U", onSelect: clipEdits.makeUniqueSelected, disabled: !anyLinked, title: anyLinked ? undefined : t("Only linked clips can be made unique") },
    {
      label: t("Extract loop from loop region"),
      shortcut: "⌘E",
      onSelect: fileCommands.extractLoop,
      disabled: !canExtract,
      title: canExtract ? t("Make the part inside the loop region a loop of its own") : t("Mark the bars first: drag in the loop strip above the bar numbers"),
    },
    { label: t("Export loop as MIDI…"), onSelect: () => fileCommands.exportLoop(clipId), disabled: !clip, title: t("One pass of this loop, to drop into another app") },
    ...(engine.canRenderAudio
      ? [{ label: t("Export loop as audio…"), onSelect: () => fileCommands.exportLoopAudio(clipId), disabled: !clip, title: t("One pass of this loop as a WAV file, ready to repeat") }]
      : []),
    "separator",
    { label: t("Copy"), shortcut: "⌘C", onSelect: clipEdits.copy },
    { label: t("Cut"), shortcut: "⌘X", onSelect: clipEdits.cut },
    "separator",
    { label: sel.length > 1 ? t("Delete {n} clips", { n: sel.length }) : t("Delete clip"), shortcut: "⌫", onSelect: clipEdits.deleteSelected, danger: true },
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
  const shown = none ? "—" : value === null ? t("Mixed") : formatTranspose(value);
  const hint = none ? t("Drum loops can't be transposed") : t("Plays this copy higher or lower; the loop's notes and its other copies stay as they are");
  const step = (by: number, label: string, key: string, disabled: boolean) => (
    <button aria-label={label} title={`${label} (${key})`} disabled={none || disabled} onClick={() => clipEdits.transposeSelected(by)}>
      {by > 0 ? `+${by}` : `−${-by}`}
    </button>
  );
  return (
    <div className="clip-transpose" role="group" aria-label={t("Transpose")} title={hint}>
      <span className="clip-transpose-label">{t("Transpose")}</span>
      {step(-12, t("Down an octave"), "⇧↓", lo <= -MAX_TRANSPOSE)}
      {step(-1, t("Down a semitone"), "↓", lo <= -MAX_TRANSPOSE)}
      <output className="clip-transpose-value" aria-live="polite" aria-label={none ? t("Transpose: not available") : value === null ? t("Transpose: mixed") : t("Transpose: {n} semitones", { n: value })}>
        {shown}
      </output>
      {step(1, t("Up a semitone"), "↑", hi >= MAX_TRANSPOSE)}
      {step(12, t("Up an octave"), "⇧↑", hi >= MAX_TRANSPOSE)}
      <button className="clip-transpose-reset" disabled={none || (lo === 0 && hi === 0)} onClick={() => clipEdits.transposeSelected(null)} title={t("Back to the loop's own pitch")}>
        {t("Reset")}
      </button>
    </div>
  );
}
