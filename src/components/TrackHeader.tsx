import { useState } from "react";
import { canAddMelodic, TRACK_COLORS } from "../model/actions";
import { formatDb, formatPan } from "../model/gm";
import { DEFAULT_REVERB, type Track } from "../model/types";
import { useProject } from "../state/project";
import { DEFAULT_VOLUME, INSTRUMENT_LIMIT_HINT, trackEdits } from "../state/trackEdits";
import { selectTrack, useView } from "../state/view";
import { InlineEdit } from "./InlineEdit";
import { InstrumentPicker, instrumentName, useInstrumentLists } from "./InstrumentPicker";
import { CaretIcon, MoreIcon } from "./Icons";
import { Menu, Popover, type MenuItem } from "./Popover";
import { levelFill, panFill } from "./rangeFill";
import { useCompact } from "../compact";
import { isAutomated } from "../model/automation";
import { toggleAutomation, useAutomation } from "../state/automation";

type Open = { kind: "menu" | "instrument" | "fx"; at: { x: number; y: number } } | null;

export function TrackHeader({ track, index, count }: { track: Track; index: number; count: number }) {
  const selected = useView((s) => s.selectedTrackId === track.id);
  const compact = useCompact();
  const lists = useInstrumentLists();
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const lanesOpen = useAutomation((s) => !!s.open[track.id]);
  const anyAutomation = !!track.automation && Object.keys(track.automation).length > 0;
  const panAuto = isAutomated(track, "pan");

  const openAt = (kind: "menu" | "instrument" | "fx", e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setOpen({ kind, at: kind === "menu" && e.type === "contextmenu" ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom + 4 } });
  };

  return (
    <div
      className={`row-header track-header ${selected ? "selected" : ""}`}
      style={{ borderLeftColor: track.color }}
      onPointerDown={() => selectTrack(track.id)}
      onContextMenu={(e) => openAt("menu", e)}
    >
      <div className="title-line">
        {renaming ? (
          <InlineEdit
            value={track.name}
            width={150}
            style={{ position: "static" }}
            onCancel={() => setRenaming(false)}
            onCommit={(name) => {
              setRenaming(false);
              trackEdits.rename(track, name);
            }}
          />
        ) : (
          <div className="name" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
            {track.name}
          </div>
        )}
        <button className="more ghost" onClick={(e) => openAt("menu", e)} title="Track options" aria-label={`Options for ${track.name}`} aria-haspopup="menu" aria-expanded={open?.kind === "menu"}>
          <MoreIcon />
        </button>
      </div>
      <button className="instrument" onClick={(e) => openAt("instrument", e)} title="Choose instrument">
        {track.isDrum && <span className="kind-tag" title="Drum track (MIDI channel 10)">DRUMS</span>}
        <span className="label">{instrumentName(track, lists)}</span>
        <CaretIcon />
      </button>
      <div className="controls">
        <button className={`ms mute ${track.mute ? "on" : ""}`} onClick={() => trackEdits.toggleMute(track)} title="Mute" aria-label={`Mute ${track.name}`} aria-pressed={track.mute}>
          M
        </button>
        <button className={`ms solo ${track.solo ? "on" : ""}`} onClick={() => trackEdits.toggleSolo(track)} title="Solo" aria-label={`Solo ${track.name}`} aria-pressed={track.solo}>
          S
        </button>
        <button
          className={`ms fx ${fxChanged(track) ? "on" : ""}`}
          aria-label={`Effects for ${track.name}`}
          aria-haspopup="dialog"
          aria-expanded={open?.kind === "fx"}
          onClick={(e) => openAt("fx", e)}
          title={`Effects: reverb ${pct(track.reverb)}, chorus ${pct(track.chorus)}${compact ? `, pan ${formatPan(track.pan)}` : ""}`}
        >
          FX
        </button>
        <button
          className={`ms auto ${anyAutomation ? "on" : ""} ${lanesOpen ? "open" : ""}`}
          onClick={() => toggleAutomation(track.id)}
          aria-label={`Automation for ${track.name}`}
          aria-expanded={lanesOpen}
          title={`${lanesOpen ? "Hide" : "Show"} automation lanes (A)${anyAutomation ? ": this track has automation" : ""}`}
        >
          A
        </button>
        <input
          type="range" min={0} max={1} step={0.005} value={track.volume} className="vol"
          style={levelFill(track.volume)}
          aria-label={`${track.name} volume`}
          aria-valuetext={formatDb(track.volume)}
          title={`Volume ${formatDb(track.volume)} (double-click to reset)`}
          onChange={(e) => trackEdits.volume(track, Number(e.target.value))}
          onDoubleClick={() => trackEdits.volume(track, DEFAULT_VOLUME)}
        />
        {!compact && <input
          type="range" min={-1} max={1} step={0.02} value={track.pan} className="pan"
          style={panFill(track.pan)}
          aria-label={`${track.name} pan`}
          aria-valuetext={panAuto ? "Automated" : formatPan(track.pan)}
          disabled={panAuto}
          title={panAuto ? "Pan is automated: change it on its lane" : `Pan ${formatPan(track.pan)} (double-click to centre)`}
          onChange={(e) => trackEdits.pan(track, Number(e.target.value))}
          onDoubleClick={() => trackEdits.pan(track, 0)}
        />}
      </div>

      {open?.kind === "instrument" && (
        <Popover at={open.at} onClose={close}>
          <InstrumentPicker track={track} onPick={(p) => trackEdits.setProgram(track, p)} onClose={close} />
        </Popover>
      )}
      {open?.kind === "fx" && (
        <Popover at={open.at} onClose={close}>
          <FxPanel track={track} />
        </Popover>
      )}
      {open?.kind === "menu" && (
        <Popover at={open.at} onClose={close}>
          <TrackMenu track={track} index={index} count={count} onClose={close} onRename={() => setRenaming(true)} />
        </Popover>
      )}
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const fxChanged = (t: Track) => t.chorus > 0.005 || Math.abs(t.reverb - DEFAULT_REVERB) > 0.02;

/** Reverb and chorus sends for a track (shared by all drum tracks: the largest wins). */
function FxPanel({ track: initial }: { track: Track }) {
  // Follow the live track so the sliders update as they're dragged.
  const track = useProject((s) => s.project.tracks.find((t) => t.id === initial.id)) ?? initial;
  // The compact header has no room for the pan slider, so it lives here.
  const compact = useCompact();
  const row = (label: string, value: number, set: (v: number) => void, reset: number, automated: boolean) => (
    <label className="fx-row">
      <span className="fx-label">{label}</span>
      <input
        type="range" min={0} max={1} step={0.01} value={value}
        style={levelFill(value)}
        disabled={automated}
        title={automated ? `${label} is automated: change it on its lane` : "Double-click to reset"}
        onChange={(e) => set(Number(e.target.value))}
        onDoubleClick={() => set(reset)}
      />
      <span className="fx-value">{automated ? "Auto" : pct(value)}</span>
    </label>
  );
  return (
    <div className="fx-panel">
      {row("Reverb", track.reverb, (v) => trackEdits.reverb(track, v), DEFAULT_REVERB, isAutomated(track, "reverb"))}
      {row("Chorus", track.chorus, (v) => trackEdits.chorus(track, v), 0, isAutomated(track, "chorus"))}
      {compact && (
        <label className="fx-row">
          <span className="fx-label">Pan</span>
          <input
            type="range" min={-1} max={1} step={0.02} value={track.pan} className="pan"
            style={panFill(track.pan)}
            disabled={isAutomated(track, "pan")}
            title={isAutomated(track, "pan") ? "Pan is automated: change it on its lane" : "Double-click to centre"}
            onChange={(e) => trackEdits.pan(track, Number(e.target.value))}
            onDoubleClick={() => trackEdits.pan(track, 0)}
          />
          <span className="fx-value">{formatPan(track.pan)}</span>
        </label>
      )}
      {track.isDrum && <p className="fx-note">Drum tracks share one channel, so they share these: the highest setting wins.</p>}
    </div>
  );
}

function TrackMenu({ track, index, count, onClose, onRename }: { track: Track; index: number; count: number; onClose: () => void; onRename: () => void }) {
  const project = useProject((s) => s.project);
  const canMelodic = canAddMelodic(project);
  const items: (MenuItem | "separator")[] = [
    { label: "Rename", onSelect: onRename },
    {
      label: "Duplicate",
      onSelect: () => trackEdits.duplicate(track),
      disabled: !track.isDrum && !canMelodic,
      title: !track.isDrum && !canMelodic ? INSTRUMENT_LIMIT_HINT : undefined,
    },
    track.isDrum
      ? { label: "Make instrument track", onSelect: () => trackEdits.setDrum(track, false), disabled: !canMelodic, title: canMelodic ? undefined : INSTRUMENT_LIMIT_HINT }
      : { label: "Make drum track", onSelect: () => trackEdits.setDrum(track, true) },
    "separator",
    { label: "Move up", onSelect: () => trackEdits.move(track, -1), disabled: index === 0 },
    { label: "Move down", onSelect: () => trackEdits.move(track, 1), disabled: index === count - 1 },
    "separator",
    { label: "Delete track", onSelect: () => trackEdits.remove(track), danger: true },
  ];
  return (
    <>
      <Menu items={items} onClose={onClose} />
      <div className="swatches">
        {TRACK_COLORS.map((c) => (
          <button
            key={c}
            className={`swatch ${c === track.color ? "current" : ""}`}
            style={{ background: c }}
            title="Track colour"
            onClick={() => {
              trackEdits.setColor(track, c);
              onClose();
            }}
          />
        ))}
      </div>
    </>
  );
}
