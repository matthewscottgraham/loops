import { setMasterVolume } from "../model/actions";
import { formatDb, formatPan } from "../model/gm";
import type { Track } from "../model/types";
import { useProject } from "../state/project";
import { DEFAULT_VOLUME, trackEdits } from "../state/trackEdits";
import { useTransport } from "../state/transport";
import { selectTrack, useView } from "../state/view";
import { instrumentName, useInstrumentLists } from "./InstrumentPicker";
import { levelFill, panFill } from "./rangeFill";

/** Bottom mixer panel: one strip per track plus the master. */
export function Mixer() {
  const tracks = useProject((s) => s.project.tracks);
  return (
    <section className="mixer">
      <div className="strips">
        {tracks.map((t) => (
          <Strip key={t.id} track={t} />
        ))}
      </div>
      <MasterStrip />
    </section>
  );
}

function Strip({ track }: { track: Track }) {
  const selected = useView((s) => s.selectedTrackId === track.id);
  const lists = useInstrumentLists();
  return (
    <div className={`strip ${selected ? "selected" : ""}`} onPointerDown={() => selectTrack(track.id)}>
      <div className="strip-color" style={{ background: track.color }} />
      <div className="strip-name" title={track.name}>{track.name}</div>
      <div className="strip-inst" title={instrumentName(track, lists)}>{instrumentName(track, lists)}</div>
      <input
        type="range" min={-1} max={1} step={0.02} value={track.pan} className="strip-pan"
        style={panFill(track.pan)}
        aria-label="Pan"
        title="Pan (double-click to centre)"
        onChange={(e) => trackEdits.pan(track, Number(e.target.value))}
        onDoubleClick={() => trackEdits.pan(track, 0)}
      />
      <div className="strip-value">{formatPan(track.pan)}</div>
      <div className="fader-wrap">
        <input
          type="range" min={0} max={1} step={0.005} value={track.volume}
          style={levelFill(track.volume)}
          aria-label="Volume"
          title="Volume (double-click to reset)"
          onChange={(e) => trackEdits.volume(track, Number(e.target.value))}
          onDoubleClick={() => trackEdits.volume(track, DEFAULT_VOLUME)}
        />
      </div>
      <div className="strip-value">{formatDb(track.volume)}</div>
      <div className="strip-buttons">
        <button className={`ms mute ${track.mute ? "on" : ""}`} onClick={() => trackEdits.toggleMute(track)} title="Mute">M</button>
        <button className={`ms solo ${track.solo ? "on" : ""}`} onClick={() => trackEdits.toggleSolo(track)} title="Solo">S</button>
      </div>
    </div>
  );
}

function MasterStrip() {
  const volume = useProject((s) => s.project.master.volume);
  const edit = useProject((s) => s.edit);
  const setVol = (v: number) => edit("Master volume", (d) => setMasterVolume(d, v), { coalesceKey: "master" });
  return (
    <div className="strip master-strip">
      <div className="strip-color" style={{ background: "var(--muted)" }} />
      <div className="strip-name">Master</div>
      <div className="master-body">
        <div className="fader-wrap">
          <input
            type="range" min={0} max={1} step={0.005} value={volume}
            style={levelFill(volume)}
            aria-label="Master volume"
            title="Master volume (double-click to reset)"
            onChange={(e) => setVol(Number(e.target.value))}
            onDoubleClick={() => setVol(0.8)}
          />
        </div>
        <LevelMeter vertical />
      </div>
      <div className="strip-value">{formatDb(volume)}</div>
    </div>
  );
}

/** Output level, −60 dBFS to 0 dBFS; turns red when clipping. */
export function LevelMeter({ vertical = false }: { vertical?: boolean }) {
  const level = useTransport((s) => s.level);
  const db = level > 0 ? 20 * Math.log10(level) : -Infinity;
  const fill = Math.max(0, Math.min(1, (db + 60) / 60));
  const clip = level >= 1;
  return (
    <div className={`meter ${vertical ? "vertical" : ""}`} title={Number.isFinite(db) ? `${db.toFixed(1)} dBFS` : "silent"}>
      <div className={`meter-fill ${clip ? "clip" : ""}`} style={vertical ? { height: `${fill * 100}%` } : { width: `${fill * 100}%` }} />
    </div>
  );
}
