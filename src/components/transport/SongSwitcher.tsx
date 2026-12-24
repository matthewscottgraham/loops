// The song button in the top bar: shows the song being edited and opens the
// project's songs as a card (SongsCard.tsx), to switch between them and add,
// duplicate, rename, move, import from or delete them.

import { useRef, useState } from "react";
import { useCompact } from "../../compact";
import { useView } from "../../state/view";
import { useSongs } from "../../state/songs";
import { Popover } from "../Popover";
import { SongsCard } from "./SongsCard";
import { t, tn } from "../../i18n";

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

  // The phone's loop page has no room for it, and a switch would close the loop anyway.
  const loopPage = useView((s) => s.page) === "loop";
  const phone = useCompact();
  if (phone && loopPage) return null;

  return (
    <>
      <button
        ref={button}
        className={`song-switcher ${at ? "open" : ""}`}
        aria-haspopup="dialog"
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
          <SongsCard onClose={close} />
        </Popover>
      )}
    </>
  );
}
