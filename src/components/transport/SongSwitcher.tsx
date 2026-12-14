// The song button in the top bar: shows the song being edited and opens the
// project's songs, to switch between them and add, duplicate, rename, move,
// import from or delete them (state/songs.ts). Each song keeps its own undo
// history; changes to the list aren't undo steps, so deleting asks first.

import { useRef, useState } from "react";
import { askName } from "../../files/askName";
import { fileIO } from "../../files/io";
import { MAX_SONGS } from "../../model/songs";
import { beginSongImport } from "../../state/projectImport";
import { addSong, deleteSong, duplicateSong, moveSong, renameSong, switchSong, useSongs } from "../../state/songs";
import { Menu, Popover, type MenuItem } from "../Popover";

export function SongSwitcher() {
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  const index = entries.indexOf(active);
  const close = () => setAt(null);
  const open = () => {
    const r = button.current!.getBoundingClientRect();
    setAt({ x: r.left, y: r.bottom + 4 });
  };

  const rename = async () => {
    const name = await askName("Rename Song", active.name, "Rename");
    if (name) renameSong(active.id, name);
  };
  const remove = async () => {
    const ok = await fileIO.ask(
      `Delete “${active.name}”?`,
      "The song and its undo history go. Loops copied from it into other songs keep their notes. This can't be undone.",
      "Delete",
      "Cancel",
    );
    if (ok) await deleteSong(active.id);
  };
  const full = entries.length >= MAX_SONGS;

  const items: (MenuItem | "separator")[] = [
    ...entries.map((e) => ({ label: e.name, checked: e.id === activeId, onSelect: () => void switchSong(e.id) })),
    "separator",
    { label: "New Song", onSelect: () => void addSong(), disabled: full, title: "An empty song at this song's tempo and key" },
    { label: `Duplicate “${active.name}”`, onSelect: () => void duplicateSong(active.id), disabled: full, title: "A copy of this song to try changes on" },
    { label: "Rename…", onSelect: () => void rename() },
    { label: "Move Up", onSelect: () => moveSong(active.id, -1), disabled: index <= 0 },
    { label: "Move Down", onSelect: () => moveSong(active.id, 1), disabled: index >= entries.length - 1 },
    "separator",
    { label: "Import from Another Song…", onSelect: () => void beginSongImport(), disabled: entries.length < 2, title: "Copy tracks and loops from another song of this project" },
    "separator",
    { label: `Delete “${active.name}”…`, onSelect: () => void remove(), disabled: entries.length < 2, danger: true },
  ];

  return (
    <>
      <button
        ref={button}
        className={`song-switcher ${at ? "open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={`Song: ${active.name}. ${entries.length} song${entries.length === 1 ? "" : "s"} in the project`}
        title="Switch songs, or add, rename or delete one"
        onClick={() => (at ? close() : open())}
      >
        <span className="song-name">{active.name}</span>
        {entries.length > 1 && <span className="song-count">{`${index + 1}/${entries.length}`}</span>}
        <span className="song-chevron" aria-hidden="true">
          ▾
        </span>
      </button>
      {at && (
        <Popover at={at} onClose={close} anchor={button.current}>
          <Menu onClose={close} items={items} />
        </Popover>
      )}
    </>
  );
}
