// Section markers (Intro, Verse…): add, rename, and a menu to loop,
// select, duplicate or delete a section.

import { useState } from "react";
import { setLoopRegion } from "../../model/actions";
import { addSection, deleteSection, duplicateSection, removeSection, renameSection, sectionEnd } from "../../model/arrange";
import { snapToBar } from "../../model/time";
import type { Project } from "../../model/types";
import { useProject } from "../../state/project";
import { selectClips } from "../../state/view";
import { InlineEdit } from "../InlineEdit";
import { Menu, Popover, type MenuItem } from "../Popover";
import { laneX } from "./laneX";

const SECTION_NAMES = ["Intro", "Verse", "Chorus", "Bridge", "Outro"];

/** A name for a new section: the next common one not used yet. */
export function suggestSectionName(p: Project): string {
  const used = new Set(p.sections.map((s) => s.name));
  return SECTION_NAMES.find((n) => !used.has(n)) ?? `Section ${p.sections.length + 1}`;
}

export function SectionLane({ project, k }: { project: Project; k: number }) {
  const edit = useProject((s) => s.edit);
  const [draft, setDraft] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; at: { x: number; y: number } } | null>(null);
  const { ppq, meterMap, sections } = project;

  const menuItems = (id: string): (MenuItem | "separator")[] => {
    const i = sections.findIndex((s) => s.id === id);
    if (i < 0) return [];
    const start = sections[i].tick;
    const end = sectionEnd(project, i);
    const name = sections[i].name;
    return [
      { label: "Loop this section", onSelect: () => edit("Loop section", (d) => setLoopRegion(d, start, end)) },
      {
        label: "Select its clips",
        onSelect: () => selectClips(project.clips.filter((c) => c.startTick >= start && c.startTick < end).map((c) => c.id)),
      },
      { label: "Rename", onSelect: () => setRenaming(id) },
      "separator",
      { label: "Duplicate section", title: "Insert a linked copy of these bars after it, moving the rest of the song later", onSelect: () => edit(`Duplicate “${name}”`, (d) => void duplicateSection(d, id)) },
      { label: "Remove marker", title: "Keep the music, drop the name", onSelect: () => edit("Remove section marker", (d) => removeSection(d, id)) },
      { label: "Delete section and its bars", danger: true, title: "Remove these bars and move the rest of the song up", onSelect: () => edit(`Delete “${name}”`, (d) => deleteSection(d, id)) },
    ];
  };

  return (
    <div
      className="lane marker-lane section-lane"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest(".section")) return;
        const tick = snapToBar(ppq, meterMap, laneX(e, e.currentTarget) / k);
        const existing = sections.find((s) => s.tick === tick);
        if (existing) setRenaming(existing.id);
        else setDraft(tick);
      }}
    >
      {sections.map((s, i) => {
        const left = s.tick * k;
        const width = Math.max(24, (sectionEnd(project, i) - s.tick) * k);
        return renaming === s.id ? (
          <InlineEdit
            key={s.id}
            value={s.name}
            width={Math.min(width, 180)}
            style={{ left }}
            onCancel={() => setRenaming(null)}
            onCommit={(name) => {
              setRenaming(null);
              if (name.trim()) edit("Rename section", (d) => renameSection(d, s.id, name));
            }}
          />
        ) : (
          <div key={s.id} className="section-span" style={{ left, width }}>
          <button
            className="section"
            title={`${s.name}: click for options, double-click to rename`}
            onClick={(e) => setMenu({ id: s.id, at: { x: e.clientX, y: e.clientY + 8 } })}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setMenu(null);
              setRenaming(s.id);
            }}
          >
            {s.name}
          </button>
          </div>
        );
      })}
      {draft !== null && (
        <InlineEdit
          value={suggestSectionName(project)}
          style={{ left: draft * k }}
          onCancel={() => setDraft(null)}
          onCommit={(name) => {
            const tick = draft;
            setDraft(null);
            if (name.trim()) edit("Add section", (d) => addSection(d, tick, name));
          }}
        />
      )}
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)}>
          <Menu items={menuItems(menu.id)} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}
