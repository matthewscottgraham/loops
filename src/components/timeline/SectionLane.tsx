// Section markers (Intro, Verse…): add, rename, and a menu to loop,
// select, duplicate or delete a section, and to say what happens at its end:
// carry on, loop until told otherwise, or go to another section. While
// playing, the menu also jumps there now, at the next beat or bar, or when
// the section playing ends (state/transport.ts jumpTo).

import { useState } from "react";
import { setLoopRegion } from "../../model/actions";
import { addSection, deleteSection, duplicateSection, removeSection, renameSection, sectionEnd, setSectionEnd } from "../../model/arrange";
import { snapToBar } from "../../model/time";
import type { Project, Section, SectionEnd } from "../../model/types";
import type { JumpWhen } from "../../engine/types";
import { jumpTo, useTransport } from "../../state/transport";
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
  // Jumps are for the song playing (not a loop being auditioned).
  const playing = useTransport((s) => s.playing);

  const menuItems = (id: string): (MenuItem | "separator")[] => {
    const i = sections.findIndex((s) => s.id === id);
    if (i < 0) return [];
    const start = sections[i].tick;
    const end = sectionEnd(project, i);
    const name = sections[i].name;
    const current = sections[i].end;
    const setEnd = (label: string, end: SectionEnd | null) => edit(label, (d) => setSectionEnd(d, id, end));
    const ends: MenuItem[] = [
      { label: "Carry on at the end", checked: !current, title: "Play on into what follows", onSelect: () => setEnd(`“${name}” carries on`, null) },
      { label: "Loop at the end", checked: current?.kind === "loop", title: "Play it again and again, until told to go elsewhere (the loop region, when on, wins)", onSelect: () => setEnd(`Loop “${name}”`, { kind: "loop" }) },
      ...sections
        .filter((s) => s.id !== id)
        .map((s): MenuItem => ({
          label: `Then go to “${s.name}”`,
          checked: current?.kind === "goTo" && current.sectionId === s.id,
          title: `At the end of “${name}”, carry on from “${s.name}”`,
          onSelect: () => setEnd(`“${name}” goes to “${s.name}”`, { kind: "goTo", sectionId: s.id }),
        })),
    ];
    const jump = (when: JumpWhen) => () => void jumpTo(start, when);
    const jumps: (MenuItem | "separator")[] = playing
      ? [
          "separator",
          { label: "Jump here now", onSelect: jump("now") },
          { label: "Jump here at the next beat", onSelect: jump("beat") },
          { label: "Jump here at the next bar", onSelect: jump("bar") },
          { label: "Jump here when this part ends", title: "When the section playing now ends (or the song, outside sections)", onSelect: jump("sectionEnd") },
        ]
      : [];
    return [
      ...ends,
      ...jumps,
      "separator",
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
          <EndMark section={s} sections={sections} />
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

/** At a section's end: ↻ when it loops, → and the name when it goes elsewhere. */
function EndMark({ section, sections }: { section: Section; sections: Section[] }) {
  const end = section.end;
  if (!end) return null;
  if (end.kind === "loop") {
    return (
      <span className="section-end" role="img" aria-label={`${section.name} loops`} title={`“${section.name}” loops until told otherwise`}>
        ↻
      </span>
    );
  }
  const target = sections.find((s) => s.id === end.sectionId);
  if (!target) return null;
  return (
    <span className="section-end" title={`At its end, “${section.name}” goes to “${target.name}”`}>
      → {target.name}
    </span>
  );
}

