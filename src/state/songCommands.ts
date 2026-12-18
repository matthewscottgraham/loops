// Song commands shared by the Mac's Song menu, its shortcuts and the song
// button in the top bar (transport/SongSwitcher.tsx). Renaming asks for the
// name in the app; deleting asks first, as list changes aren't undo steps.

import { askName } from "../files/askName";
import { fileIO } from "../files/io";
import { beginSongImport } from "./projectImport";
import { addSong, deleteSong, duplicateSong, switchSong, useSongs, renameSong } from "./songs";
import { t } from "../i18n";

const active = () => {
  const { entries, activeId } = useSongs.getState();
  return entries.find((e) => e.id === activeId) ?? entries[0];
};

/** The song `delta` places along the list (wrapping round), shown next. */
function step(delta: number) {
  const { entries, activeId } = useSongs.getState();
  if (entries.length < 2) return;
  const i = entries.findIndex((e) => e.id === activeId);
  void switchSong(entries[(i + delta + entries.length) % entries.length].id);
}

export const songCommands = {
  add: () => void addSong(),
  duplicate: () => void duplicateSong(active().id),
  async rename() {
    const song = active();
    const name = await askName(t("Rename Song"), song.name, t("Rename"));
    if (name) renameSong(song.id, name);
  },
  async remove() {
    const song = active();
    if (useSongs.getState().entries.length < 2) {
      await fileIO.showMessage(t("Can't delete the only song"), t("A project always has at least one song."));
      return;
    }
    const ok = await fileIO.ask(
      t("Delete “{song}”?", { song: song.name }),
      t("The song and its undo history go. Loops copied from it into other songs keep their notes. This can't be undone."),
      t("Delete"),
      t("Cancel"),
      true,
    );
    if (ok) await deleteSong(song.id);
  },
  next: () => step(1),
  previous: () => step(-1),
  async importFromSong() {
    if (!beginSongImport()) await fileIO.showMessage(t("No other songs"), t("Add a song first (Song → New Song), then copy tracks and loops between them."));
  },
};
