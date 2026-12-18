import { setMasterVolume, toggleLoop } from "../model/actions";
import { formatPosition, formatSeconds, tickToPosition, tickToSeconds } from "../model/time";
import { useProject } from "../state/project";
import { stop, useTransport } from "../state/transport";
import { toggleSong } from "../state/playback";
import { shareInsteadOfSave } from "../files/io";
import { LoopIcon, PlayIcon, RedoIcon, StopIcon, UndoIcon } from "./Icons";
import { FileMenuButton } from "./CommandBar";
import { levelFill } from "./rangeFill";
import { AudioStatus } from "./transport/AudioStatus";
import { ViewSwitch } from "./transport/ViewSwitch";
import { MetronomeControl } from "./transport/MetronomeControl";
import { ParametersControl } from "./transport/ParametersControl";
import { SongSwitcher } from "./transport/SongSwitcher";
import { AppButtons } from "./transport/AppButtons";
import { t } from "../i18n";

export function Transport() {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const past = useProject((s) => s.past);
  const future = useProject((s) => s.future);
  const undo = useProject((s) => s.undo);
  const redo = useProject((s) => s.redo);
  const status = useTransport((s) => s.status);
  const playing = useTransport((s) => s.playing);
  const ready = status.state === "ready";

  const looping = project.loopRegion?.enabled ?? false;

  return (
    <header className="transport">
      {shareInsteadOfSave && <FileMenuButton />}
      <SongSwitcher />
      <div className="group">
        <button className="icon stop" onClick={() => stop()} disabled={!ready} title={t("Stop (returns to cursor; again for start)")} aria-label={t("Stop")}>
          <StopIcon size={12} />
        </button>
        <button className={`icon play ${playing ? "on" : ""}`} onClick={() => void toggleSong()} disabled={!ready} title={t("Play the song (Space)")} aria-label={t("Play")} aria-pressed={playing}>
          <PlayIcon size={15} />
        </button>
        <button className={`loop-toggle ${looping ? "on" : ""}`} onClick={() => edit(t("Toggle loop"), toggleLoop)} title={t("Loop region (L)")} aria-label={t("Loop")} aria-pressed={looping}>
          <LoopIcon /> <span className="loop-label">{t("Loop")}</span>
        </button>
        <MetronomeControl />
        <ParametersControl />
      </div>

      <Position />

      <ViewSwitch />

      <div className="group">
        <button className="icon ghost" disabled={!past.length} onClick={undo} title={past.length ? t("Undo {label} (⌘Z)", { label: past[past.length - 1].label }) : t("Undo")} aria-label={t("Undo")}>
          <UndoIcon />
        </button>
        <button className="icon ghost" disabled={!future.length} onClick={redo} title={future.length ? t("Redo {label} (⇧⌘Z)", { label: future[0].label }) : t("Redo")} aria-label={t("Redo")}>
          <RedoIcon />
        </button>
      </div>

      <label className="field master">
        <span className="master-label">{t("Master")}</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={project.master.volume}
          aria-label={t("Master volume")}
          style={levelFill(project.master.volume)}
          onChange={(e) => edit(t("Master volume"), (d) => setMasterVolume(d, Number(e.target.value)), { coalesceKey: "master" })}
        />
        <LevelMeter />
      </label>

      <AudioStatus />
      <AppButtons />
    </header>
  );
}

function Position() {
  const project = useProject((s) => s.project);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const countIn = useTransport((s) => (s.playing ? s.countIn : 0));
  const pos = tickToPosition(project.ppq, project.meterMap, tick);
  return (
    <div className="position" aria-live={countIn > 0 ? "polite" : undefined}>
      {countIn > 0 ? (
        <span className="bars count-in" title={t("Counting in")}>
          {t("Count-in")} {countIn}
        </span>
      ) : (
        <span className="bars">{formatPosition(pos, project.ppq)}</span>
      )}
      <span className="secs">{formatSeconds(tickToSeconds(project.ppq, project.tempoMap, tick))}</span>
    </div>
  );
}

/** Output level after the master limiter, −60 dBFS to 0 dBFS. The limiter keeps it under −1 dBFS, so the red (clipping) should never show. */
function LevelMeter() {
  const level = useTransport((s) => s.level);
  const db = level > 0 ? 20 * Math.log10(level) : -Infinity;
  const fill = Math.max(0, Math.min(1, (db + 60) / 60));
  return (
    <div className="meter" title={Number.isFinite(db) ? t("{db} dBFS", { db: db.toFixed(1) }) : t("silent")}>
      <div className={`meter-fill ${level >= 1 ? "clip" : ""}`} style={{ width: `${fill * 100}%` }} />
    </div>
  );
}
