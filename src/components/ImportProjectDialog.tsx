// File → Import from Project…: pick tracks (with or without their clips) and
// loops from another .loops file. Loops on their own go on a chosen track, or
// new tracks like their own, from the playhead and after any clips already
// there, so nothing here is overwritten (model/importProject.ts).

import { useEffect, useMemo, useRef, useState } from "react";
import { fileIO } from "../files/io";
import { MAX_MELODIC_TRACKS, melodicCount } from "../model/actions";
import { GM_DRUM_KITS, GM_PROGRAMS } from "../model/gm";
import { fitsTrack, type SourceLoop } from "../model/importProject";
import { useProject } from "../state/project";
import { cancelProjectImport, chooseImportSong, finishProjectImport, useProjectImport } from "../state/projectImport";
import { useTransport } from "../state/transport";
import { lengthLabel } from "./LoopsPanel";
import { t, tn } from "../i18n";

const NEW_TRACKS = "";

const instrument = (isDrum: boolean, program: number) =>
  isDrum ? t("{kit} kit", { kit: GM_DRUM_KITS.find((k) => k.program === program)?.name ?? t("Standard") }) : (GM_PROGRAMS[program] ?? t("Instrument"));

export function ImportProjectDialog() {
  const state = useProjectImport();
  if (state.phase === "idle") return null;
  // Keyed so each import (and each song picked) starts with nothing ticked.
  return <Choices key={`${state.fileName}|${state.songId}`} />;
}

function Choices() {
  const state = useProjectImport();
  const project = useProject((s) => s.project);
  const [tracks, setTracks] = useState<Set<string>>(new Set());
  const [withClips, setWithClips] = useState(true);
  const [loops, setLoops] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(NEW_TRACKS);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  const sourceTracks = state.phase === "choosing" ? state.tracks : [];
  const source = state.phase === "choosing" ? state.source : null;
  const allLoops = useMemo(() => sourceTracks.flatMap((t) => t.loops.map((l) => ({ loop: l, from: t }))), [sourceTracks]);
  if (state.phase !== "choosing" || !source) return null;

  /** A loop already coming with its track's clips. */
  const comesWithTrack = (trackId: string) => withClips && tracks.has(trackId);
  const pickedLoops = allLoops.filter(({ loop, from }) => loops.has(loop.id) && !comesWithTrack(from.id));
  const targetTrack = project.tracks.find((t) => t.id === target);
  const misfits = targetTrack ? pickedLoops.filter(({ loop }) => !fitsTrack(loop, targetTrack)) : [];

  // Instrument tracks this would add, against the free channels.
  const newMelodic =
    sourceTracks.filter((t) => tracks.has(t.id) && !t.isDrum).length +
    (targetTrack ? 0 : new Set(pickedLoops.filter(({ from }) => !from.isDrum && !tracks.has(from.id)).map(({ from }) => from.id)).size);
  const free = MAX_MELODIC_TRACKS - melodicCount(project);
  const nothing = tracks.size === 0 && pickedLoops.length === 0;

  const toggle = (set: Set<string>, id: string, update: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    update(next);
  };

  const run = async () => {
    const outcome = finishProjectImport({
      tracks: [...tracks],
      withClips,
      loops: pickedLoops.map(({ loop }) => loop.id),
      target: target || null,
      at: useTransport.getState().cursorTick,
    });
    if (outcome?.skipped.length) await fileIO.showMessage(t("Some things weren't imported"), outcome.skipped.join("\n"));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // keep editor shortcuts out
    if (e.key === "Escape") cancelProjectImport();
  };

  const loopLabel = (loop: SourceLoop, fromName: string) =>
    loop.uses > 1
      ? t("{length} · from {song} · used {n} times", { length: lengthLabel(source, loop.lengthTicks), song: fromName, n: loop.uses })
      : t("{length} · from {song}", { length: lengthLabel(source, loop.lengthTicks), song: fromName });

  return (
    <div className="overlay" onKeyDown={onKeyDown} onPointerDown={(e) => e.target === e.currentTarget && cancelProjectImport()}>
      <div className="choice-dialog import-project" role="dialog" aria-modal="true" aria-labelledby="import-project-title" aria-describedby="import-project-about">
        <h2 id="import-project-title">{state.fileName === null ? t("Import from Another Song") : t("Import from “{fileName}”", { fileName: state.fileName })}</h2>
        <p id="import-project-about">
          {t("Everything comes in as a copy. Loops keep their scale degrees, so they follow this song's key.")}
          {state.fileName === null && <> {t("If a loop changes in the song it came from, its copy offers to update.")}</>}
        </p>
        {state.doc.songs.length > 1 && (
          <label className="import-target">
            <span>{t("Song")}</span>
            <select value={state.songId} onChange={(e) => chooseImportSong(e.target.value)}>
              {state.doc.songs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="import-scroll">
          <fieldset>
            <legend>{t("Tracks")}</legend>
            {sourceTracks.length === 0 && <p className="import-empty">{t("This project has no tracks.")}</p>}
            {sourceTracks.map((track, i) => (
              <label key={track.id} className="import-row">
                <input ref={i === 0 ? first : undefined} type="checkbox" checked={tracks.has(track.id)} onChange={() => toggle(tracks, track.id, setTracks)} />
                <span className="import-swatch" style={{ background: track.color }} aria-hidden="true" />
                <span className="import-name">{track.name}</span>
                <span className="import-detail">
                  {instrument(track.isDrum, track.program)} · {tn("{n} clip", "{n} clips", track.clips)}
                </span>
              </label>
            ))}
            {sourceTracks.length > 0 && (
              <label className="import-row import-option">
                <input type="checkbox" checked={withClips} onChange={(e) => setWithClips(e.target.checked)} />
                <span>{t("With their clips, loops and automation, at the same bars")}</span>
              </label>
            )}
          </fieldset>

          <fieldset>
            <legend>{t("Loops")}</legend>
            {allLoops.length === 0 && <p className="import-empty">{t("This project has no loops.")}</p>}
            {allLoops.map(({ loop, from }) => {
              const coming = comesWithTrack(from.id);
              return (
                <label key={loop.id} className={`import-row ${coming ? "disabled" : ""}`}>
                  <input type="checkbox" checked={coming || loops.has(loop.id)} disabled={coming} onChange={() => toggle(loops, loop.id, setLoops)} />
                  <span className="import-swatch" style={{ background: from.color }} aria-hidden="true" />
                  <span className="import-name">{loop.name}</span>
                  <span className="import-detail">{coming ? t("comes with {from}", { from: from.name }) : loopLabel(loop, from.name)}</span>
                </label>
              );
            })}
            {allLoops.length > 0 && (
              <label className="import-target">
                <span>{t("Put loops on")}</span>
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value={NEW_TRACKS}>{t("New tracks like their own")}</option>
                  {project.tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {allLoops.length > 0 && <p className="import-note">{t("They go one after another from the playhead, after any clips already on the track.")}</p>}
          </fieldset>
        </div>

        <div aria-live="polite">
          {misfits.length > 0 && targetTrack && (
            <p className="import-warning">
              {targetTrack.isDrum
                ? tn("{n} loop won't go on {track}: only drum loops go on a drum track.", "{n} loops won't go on {track}: only drum loops go on a drum track.", misfits.length, { track: targetTrack.name })
                : tn("{n} loop won't go on {track}: drum loops only go on drum tracks.", "{n} loops won't go on {track}: drum loops only go on drum tracks.", misfits.length, { track: targetTrack.name })}
            </p>
          )}
          {newMelodic > free && (
            <p className="import-warning">
              {tn("Room for {n} more instrument track (the limit is {max}); the rest will be left out.", "Room for {n} more instrument tracks (the limit is {max}); the rest will be left out.", Math.max(0, free), { max: MAX_MELODIC_TRACKS })}
            </p>
          )}
        </div>

        <div className="name-dialog-buttons">
          <button type="button" onClick={cancelProjectImport}>
            {t("Cancel")}
          </button>
          <button type="button" className="primary" disabled={nothing} onClick={() => void run()}>
            {t("Import")}
          </button>
        </div>
      </div>
    </div>
  );
}
