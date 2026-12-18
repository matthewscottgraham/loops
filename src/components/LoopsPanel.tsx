// Every loop in the song, beside the timeline: click to select its clips,
// double-click to edit it, drag one onto a track to place a linked copy
// (with a finger too: dragOut.ts).

import { useMemo, useState } from "react";
import { deletePattern } from "../model/arrange";
import { makeUnique } from "../model/clips";
import { tickToBar } from "../model/time";
import type { Pattern, Project, Track } from "../model/types";
import { clipEdits } from "../state/clipEdits";
import { useProject } from "../state/project";
import { openRoll, useRoll } from "../state/roll";
import { selectClips, toggleLoopsPanel, useView } from "../state/view";
import { CloseIcon, LinkIcon } from "./Icons";
import { coarsePointer } from "../compact";
import { dropTargets, startDragOut } from "../dragOut";
import { InlineEdit } from "./InlineEdit";
import { Menu, Popover, type MenuItem } from "./Popover";
import { SourceBadge } from "./SourceBadge";
import { loopSourceInfo, unlinkLoop, updateLoopFromSource, useSongs } from "../state/songs";
import { t, tn } from "../i18n";

interface LoopInfo {
  pattern: Pattern;
  uses: number;
  /** Tracks it's on, in track order. */
  tracks: Track[];
  firstClipId: string;
  clipIds: string[];
}

function loopInfos(p: Project): LoopInfo[] {
  const byPattern = new Map<string, LoopInfo>();
  const sorted = [...p.clips].sort((a, b) => a.startTick - b.startTick);
  for (const c of sorted) {
    const pattern = p.patterns[c.patternId];
    if (!pattern) continue;
    let info = byPattern.get(c.patternId);
    if (!info) byPattern.set(c.patternId, (info = { pattern, uses: 0, tracks: [], firstClipId: c.id, clipIds: [] }));
    info.uses++;
    info.clipIds.push(c.id);
    const t = p.tracks.find((t) => t.id === c.trackId);
    if (t && !info.tracks.includes(t)) info.tracks.push(t);
  }
  const order = (i: LoopInfo) => p.tracks.indexOf(i.tracks[0]);
  return [...byPattern.values()].sort((a, b) => order(a) - order(b) || a.pattern.name.localeCompare(b.pattern.name));
}

/** "2 bars", "1 bar 2 beats" (in 4/4 from the song's start, which is what a loop's length is set in). */
export function lengthLabel(p: Project, ticks: number): string {
  const bars = tickToBar(p.ppq, p.meterMap, ticks);
  const rest = ticks - bars * ((p.ppq * 4 * p.meterMap[0].num) / p.meterMap[0].den);
  const beats = Math.round(rest / ((p.ppq * 4) / p.meterMap[0].den));
  const b = bars ? `${bars} bar${bars === 1 ? "" : "s"}` : "";
  const bt = beats > 0 ? `${beats} beat${beats === 1 ? "" : "s"}` : "";
  return [b, bt].filter(Boolean).join(" ") || "under a beat";
}

export function LoopsPanel() {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const selected = useView((s) => s.selectedClipIds);
  const editing = useRoll((s) => s.clipId);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ info: LoopInfo; at: { x: number; y: number } } | null>(null);
  const loops = useMemo(() => loopInfos(project), [project]);
  const editingPattern = project.clips.find((c) => c.id === editing)?.patternId;
  const songs = useSongs((s) => s.entries);
  /** Each linked loop's source song name. */
  const sources = useMemo(() => {
    const out = new Map<string, string>();
    for (const { pattern } of loops) {
      const info = pattern.source && loopSourceInfo(pattern);
      if (info) out.set(pattern.id, `“${info.songName}”`);
    }
    return out;
  }, [loops, songs]);

  return (
    <aside className="loops-panel">
      <div className="loops-head">
        <span>{t("Loops")}</span>
        <span className="count">{loops.length}</span>
        <button className="icon ghost" onClick={toggleLoopsPanel} title={t("Hide the loops panel")} aria-label={t("Hide the loops panel")}>
          <CloseIcon />
        </button>
      </div>
      <div className="loops-list">
        {loops.length === 0 && <p className="loops-empty">{coarsePointer ? t("No loops yet. Double-tap a track's lane to make one.") : t("No loops yet. Double-click a track's lane to make one.")}</p>}
        {loops.map((info) => {
          const { pattern } = info;
          const isSelected = info.clipIds.length > 0 && info.clipIds.every((id) => selected.includes(id));
          const color = info.tracks[0]?.color ?? "var(--muted)";
          return (
            <div
              key={pattern.id}
              className={`loop-item ${isSelected ? "selected" : ""} ${editingPattern === pattern.id ? "editing" : ""}`}
              style={{ borderLeftColor: color }}
              onPointerDown={(e) => {
                if (renaming === pattern.id) return;
                startDragOut(e, {
                  label: pattern.name,
                  color,
                  onMove: (x, y) => dropTargets.loop?.hover(x, y, pattern.id),
                  onDrop: (x, y) => {
                    dropTargets.loop?.drop(x, y, pattern.id);
                    dropTargets.loop?.hover(x, y, null);
                  },
                  onCancel: () => dropTargets.loop?.hover(0, 0, null),
                });
              }}
              onClick={() => selectClips(info.clipIds)}
              onDoubleClick={() => openRoll(info.firstClipId)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ info, at: { x: e.clientX, y: e.clientY } });
              }}
              title={coarsePointer ? t("Drag sideways onto a track to place it (linked). Tap to select its clips; double-tap to edit, or its name to rename.") : t("Drag onto a track to place it (linked). Click to select its clips; double-click to edit, or its name to rename.")}
            >
              {renaming === pattern.id ? (
                <InlineEdit
                  value={pattern.name}
                  width={150}
                  style={{ position: "static" }}
                  onCancel={() => setRenaming(null)}
                  onCommit={(name) => {
                    setRenaming(null);
                    clipEdits.rename(pattern.id, name);
                  }}
                />
              ) : (
                <div
                  className="loop-name"
                  onDoubleClick={(e) => {
                    e.stopPropagation(); // the rest of the item opens the editor
                    setRenaming(pattern.id);
                  }}
                >
                  {pattern.name}
                  {info.uses > 1 && (
                    <span className="uses" title={t("Played by {n} linked clips", { n: info.uses })}>
                      <LinkIcon /> {info.uses}
                    </span>
                  )}
                </div>
              )}
              <div className="loop-meta">
                {lengthLabel(project, pattern.lengthTicks)} · {tn("{n} note", "{n} notes", pattern.notes.length)}
                {info.tracks.length > 0 && <> · {info.tracks.map((t) => t.name).join(", ")}</>}
                {sources.get(pattern.id) && <> · {t("from {song}", { song: sources.get(pattern.id) ?? "" })}</>}
              </div>
              <SourceBadge pattern={pattern} />
            </div>
          );
        })}
      </div>
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <Menu
            onClose={() => setMenu(null)}
            items={[
              { label: t("Edit notes"), onSelect: () => openRoll(menu.info.firstClipId) },
              { label: t("Rename"), onSelect: () => setRenaming(menu.info.pattern.id) },
              { label: t("Select its clips"), onSelect: () => selectClips(menu.info.clipIds) },
              {
                label: t("Make each clip unique"),
                disabled: menu.info.uses < 2,
                title: t("Give every clip its own copy of the loop"),
                onSelect: () => edit(t("Make unique"), (d) => makeUnique(d, menu.info.clipIds.slice(1))),
              },
              ...(sources.get(menu.info.pattern.id)
                ? ([
                    "separator",
                    {
                      label: t("Update from {song}", { song: sources.get(menu.info.pattern.id) ?? "" }),
                      disabled: !loopSourceInfo(menu.info.pattern)?.changed,
                      title: t("Take the source loop's notes again, replacing edits made here"),
                      onSelect: () => updateLoopFromSource(menu.info.pattern.id),
                    },
                    { label: t("Unlink from source"), title: t("Keep this loop as it is and stop offering updates"), onSelect: () => unlinkLoop(menu.info.pattern.id) },
                  ] as (MenuItem | "separator")[])
                : []),
              "separator",
              {
                label: menu.info.uses > 1 ? t("Delete loop ({n} clips)", { n: menu.info.uses }) : t("Delete loop"),
                danger: true,
                onSelect: () => edit(t("Delete loop"), (d) => deletePattern(d, menu.info.pattern.id)),
              },
            ]}
          />
        </Popover>
      )}
    </aside>
  );
}
