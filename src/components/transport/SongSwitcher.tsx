// The song button in the top bar: shows the song being edited and opens the
// project's songs, to switch between them and add, duplicate, rename, move,
// import from or delete them (state/songs.ts). Each song keeps its own undo
// history; changes to the list aren't undo steps, so deleting asks first.

import { useRef, useState } from "react";
import { useCompact } from "../../compact";
import { MAX_SONGS } from "../../model/songs";
import { songCommands } from "../../state/songCommands";
import { previewSong, stopSongPreview, useTransport } from "../../state/transport";
import { useView } from "../../state/view";
import { addSong, duplicateSong, moveSong, switchSong, useSongs } from "../../state/songs";
import { PlayIcon, StopIcon } from "../Icons";
import { Menu, Popover, type MenuItem } from "../Popover";
import { t, tn } from "../../i18n";

export function SongSwitcher() {
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const previewId = useTransport((s) => s.previewSongId);
  const ready = useTransport((s) => s.status.state === "ready");
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  const index = entries.indexOf(active);
  const close = () => setAt(null);
  const open = () => {
    const r = button.current!.getBoundingClientRect();
    setAt({ x: r.left, y: r.bottom + 4 });
  };

  const full = entries.length >= MAX_SONGS;
  // The phone's loop page has no room for it, and a switch would close the loop anyway.
  const loopPage = useView((s) => s.page) === "loop";
  const phone = useCompact();
  if (phone && loopPage) return null;

  const items: (MenuItem | "separator")[] = [
    ...entries.map((e) => ({
      label: e.name,
      checked: e.id === activeId,
      onSelect: () => void switchSong(e.id),
      // Hear another song without leaving this one.
      aside:
        e.id === activeId || !ready
          ? undefined
          : e.id === previewId
            ? { label: t("Stop “{name}”", { name: e.name }), icon: <StopIcon size={11} />, pressed: true, onSelect: () => void stopSongPreview() }
            : { label: t("Preview “{name}”", { name: e.name }), icon: <PlayIcon size={12} />, pressed: false, onSelect: () => void previewSong(e.id, e.project) },
    })),
    "separator",
    { label: t("New Song"), onSelect: () => void addSong(), disabled: full, title: t("An empty song at this song's tempo and key") },
    { label: t("Duplicate “{name}”", { name: active.name }), onSelect: () => void duplicateSong(active.id), disabled: full, title: t("A copy of this song to try changes on") },
    { label: t("Rename…"), onSelect: () => void songCommands.rename() },
    { label: t("Move Up"), onSelect: () => moveSong(active.id, -1), disabled: index <= 0 },
    { label: t("Move Down"), onSelect: () => moveSong(active.id, 1), disabled: index >= entries.length - 1 },
    "separator",
    { label: t("Import from Another Song…"), onSelect: () => void songCommands.importFromSong(), disabled: entries.length < 2, title: t("Copy tracks and loops from another song of this project") },
    "separator",
    { label: t("Delete “{name}”…", { name: active.name }), onSelect: () => void songCommands.remove(), disabled: entries.length < 2, danger: true },
  ];

  return (
    <>
      <button
        ref={button}
        className={`song-switcher ${at ? "open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={tn("Song: {name}. {n} song in the project", "Song: {name}. {n} songs in the project", entries.length, { name: active.name })}
        title={t("Switch songs, or add, rename or delete one")}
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
