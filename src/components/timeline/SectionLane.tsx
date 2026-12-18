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
import { msg, t } from "../../i18n";

const SECTION_NAMES = [msg("Intro"), msg("Verse"), msg("Chorus|section"), msg("Bridge"), msg("Outro")];

/** A name for a new section: the next common one not used yet. */
export function suggestSectionName(p: Project): string {
  const used = new Set(p.sections.map((s) => s.name));
  return SECTION_NAMES.map((n) => t(n)).find((n) => !used.has(n)) ?? t("Section {n}", { n: p.sections.length + 1 });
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
      { label: t("Carry on at the end"), checked: !current, title: t("Play on into what follows"), onSelect: () => setEnd(t("“{name}” carries on", { name }), null) },
      { label: t("Loop at the end"), checked: current?.kind === "loop", title: t("Repeat until a jump or signal moves on"), onSelect: () => setEnd(t("Loop “{name}”", { name }), { kind: "loop" }) },
      ...sections
        .filter((s) => s.id !== id)
        .map((s): MenuItem => ({
          label: t("Then go to “{to}”", { to: s.name }),
          checked: current?.kind === "goTo" && current.sectionId === s.id,
          title: t("At the end of “{name}”, carry on from “{to}”", { name, to: s.name }),
          onSelect: () => setEnd(t("“{name}” goes to “{to}”", { name, to: s.name }), { kind: "goTo", sectionId: s.id }),
        })),
    ];
    const jump = (when: JumpWhen) => () => void jumpTo(start, when);
    const jumps: (MenuItem | "separator")[] = playing
      ? [
          "separator",
          { label: t("Jump here now"), onSelect: jump("now") },
          { label: t("Jump here at the next beat"), onSelect: jump("beat") },
          { label: t("Jump here at the next bar"), onSelect: jump("bar") },
          { label: t("Jump here when this part ends"), title: t("When the section playing now ends (or the song, outside sections)"), onSelect: jump("sectionEnd") },
        ]
      : [];
    return [
      ...ends,
      ...jumps,
      "separator",
      { label: t("Loop this section"), onSelect: () => edit(t("Loop section"), (d) => setLoopRegion(d, start, end)) },
      {
        label: t("Select its clips"),
        onSelect: () => selectClips(project.clips.filter((c) => c.startTick >= start && c.startTick < end).map((c) => c.id)),
      },
      { label: t("Rename"), onSelect: () => setRenaming(id) },
      "separator",
      { label: t("Duplicate section"), title: t("Insert a linked copy after it; the rest moves later"), onSelect: () => edit(t("Duplicate “{name}”", { name }), (d) => void duplicateSection(d, id)) },
      { label: t("Remove marker"), title: t("Keep the music, drop the name"), onSelect: () => edit(t("Remove section marker"), (d) => removeSection(d, id)) },
      { label: t("Delete section and its bars"), danger: true, title: t("Remove these bars and move the rest of the song up"), onSelect: () => edit(t("Delete “{name}”", { name }), (d) => deleteSection(d, id)) },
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
              if (name.trim()) edit(t("Rename section"), (d) => renameSection(d, s.id, name));
            }}
          />
        ) : (
          <div key={s.id} className="section-span" style={{ left, width }}>
          <button
            className="section"
            title={t("{section}: click for options, double-click to rename", { section: s.name })}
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
            if (name.trim()) edit(t("Add section"), (d) => addSection(d, tick, name));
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
      <span className="section-end" role="img" aria-label={t("{section} loops", { section: section.name })} title={t("“{section}” loops until told otherwise", { section: section.name })}>
        ↻
      </span>
    );
  }
  const target = sections.find((s) => s.id === end.sectionId);
  if (!target) return null;
  return (
    <span className="section-end" title={t("At its end, “{section}” goes to “{target}”", { section: section.name, target: target.name })}>
      → {target.name}
    </span>
  );
}

