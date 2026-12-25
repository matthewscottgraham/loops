// The song button in the top bar: shows the song being edited and opens the
// project's songs as a card in the middle of the screen (SongsCard.tsx), to
// switch between them and add, duplicate, rename, move, import from or delete
// them.

import { useState } from "react";
import { useCompact } from "../../compact";
import { useView } from "../../state/view";
import { useSongs } from "../../state/songs";
import { SongsCard } from "./SongsCard";
import { t, tn } from "../../i18n";

export function SongSwitcher() {
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const [open, setOpen] = useState(false);
  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  const index = entries.indexOf(active);

  // The phone's loop page has no room for it, and a switch would close the loop anyway.
  const loopPage = useView((s) => s.page) === "loop";
  const phone = useCompact();
  if (phone && loopPage) return null;

  return (
    <>
      <button
        className={`song-switcher ${open ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tn("Song: {name}. {n} song in the project", "Song: {name}. {n} songs in the project", entries.length, { name: active.name })}
        title={t("Switch songs, or add, rename or delete one")}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="song-name">{active.name}</span>
        {entries.length > 1 && <span className="song-count">{`${index + 1}/${entries.length}`}</span>}
        <span className="song-chevron" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && <SongsCard onClose={() => setOpen(false)} />}
    </>
  );
}
