// The song button's card: the project's songs as a list, with the one being
// edited ticked. A row switches song; its buttons hear another song without
// leaving this one and move it in the list. The actions below act on the song
// being edited. Each song keeps its own undo history; changes to the list
// aren't undo steps, so deleting asks first (state/songs.ts).

import { useEffect, useRef } from "react";
import { MAX_SONGS } from "../../model/songs";
import { songCommands } from "../../state/songCommands";
import { previewSong, stopSongPreview, useTransport } from "../../state/transport";
import { addSong, duplicateSong, moveSong, switchSong, useSongs } from "../../state/songs";
import { CaretIcon, PlayIcon, StopIcon } from "../Icons";
import { t } from "../../i18n";

export function SongsCard({ onClose }: { onClose: () => void }) {
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const previewId = useTransport((s) => s.previewSongId);
  const ready = useTransport((s) => s.status.state === "ready");
  const list = useRef<HTMLDivElement>(null);

  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  const full = entries.length >= MAX_SONGS;
  const only = entries.length < 2;

  // Show the song being edited when the card opens, however long the list is.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(".song-pick.on")?.scrollIntoView({ block: "nearest" });
  }, []);

  /** An action that leaves the card: the list or the song itself changes. */
  const run = (act: () => void) => {
    onClose();
    act();
  };

  return (
    <div className="roll-card songs-card" role="dialog" aria-label={t("Songs")}>
      <div className="roll-card-title">{t("Songs")}</div>
      <div className="songs-list" ref={list} role="radiogroup" aria-label={t("Songs")}>
        {entries.map((e, i) => {
          const current = e.id === activeId;
          const previewing = e.id === previewId;
          return (
            <div key={e.id} className={`song-row ${current ? "on" : ""}`}>
              <button
                role="radio"
                aria-checked={current}
                className={`song-pick ${current ? "on" : ""}`}
                onClick={() => current || run(() => void switchSong(e.id))}
              >
                <span className="song-tick" aria-hidden="true">
                  {current ? "✓" : ""}
                </span>
                <span className="song-row-name">{e.name}</span>
              </button>
              <button
                className={`small ghost ${previewing ? "on" : ""}`}
                aria-pressed={previewing}
                disabled={!ready || current}
                aria-label={previewing ? t("Stop “{name}”", { name: e.name }) : t("Preview “{name}”", { name: e.name })}
                title={previewing ? t("Stop “{name}”", { name: e.name }) : t("Preview “{name}”", { name: e.name })}
                onClick={() => (previewing ? void stopSongPreview() : void previewSong(e.id, e.project))}
              >
                {previewing ? <StopIcon size={11} /> : <PlayIcon size={12} />}
              </button>
              <button
                className="small ghost song-move"
                disabled={i === 0}
                aria-label={t("Move “{name}” up", { name: e.name })}
                title={t("Move “{name}” up", { name: e.name })}
                onClick={() => moveSong(e.id, -1)}
              >
                <span className="song-move-up">
                  <CaretIcon />
                </span>
              </button>
              <button
                className="small ghost song-move"
                disabled={i === entries.length - 1}
                aria-label={t("Move “{name}” down", { name: e.name })}
                title={t("Move “{name}” down", { name: e.name })}
                onClick={() => moveSong(e.id, 1)}
              >
                <CaretIcon />
              </button>
            </div>
          );
        })}
      </div>
      <div className="card-footer songs-actions">
        <button disabled={full} title={t("An empty song at this song's tempo and key")} onClick={() => run(() => void addSong())}>
          {t("New Song")}
        </button>
        <button disabled={full} title={t("A copy of this song to try changes on")} onClick={() => run(() => void duplicateSong(active.id))}>
          {t("Duplicate “{name}”", { name: active.name })}
        </button>
        <button onClick={() => run(() => void songCommands.rename())}>{t("Rename…")}</button>
        <button disabled={only} title={t("Copy tracks and loops from another song of this project")} onClick={() => run(() => void songCommands.importFromSong())}>
          {t("Import from Another Song…")}
        </button>
        <button className="danger-text" disabled={only} onClick={() => run(() => void songCommands.remove())}>
          {t("Delete “{name}”…", { name: active.name })}
        </button>
      </div>
      {full && <p className="roll-card-note">{t("{n} songs maximum.", { n: MAX_SONGS })}</p>}
    </div>
  );
}
