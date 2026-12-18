import { useState } from "react";
import { canAddMelodic, TRACK_COLORS } from "../model/actions";
import { formatDb, formatPan } from "../model/gm";
import { addBus, setTrackBus } from "../model/buses";
import { DEFAULT_REVERB, MAX_BUSES, type Track } from "../model/types";
import { useProject } from "../state/project";
import { DEFAULT_VOLUME, instrumentLimitHint, trackEdits } from "../state/trackEdits";
import { selectTrack, useView } from "../state/view";
import { useHeadersCollapsed } from "../state/trackHeaders";
import { InlineEdit } from "./InlineEdit";
import { InstrumentCard } from "./InstrumentCard";
import { instrumentName, useInstrumentLists } from "./instrumentLists";
import { CaretIcon, MoreIcon } from "./Icons";
import { Menu, Popover, type MenuItem } from "./Popover";
import { levelFill, panFill } from "./rangeFill";
import { isAutomated } from "../model/automation";
import { toggleAutomation } from "../state/automation";
import { switchSong, useSongs } from "../state/songs";
import { askChoice } from "../files/askChoice";
import { fileIO } from "../files/io";
import { t } from "../i18n";

/** What's open, where, and the button that opened it (a second press on it closes; none for a right-click). */
type Open = { kind: "menu" | "instrument" | "fx"; at: { x: number; y: number }; anchor: HTMLElement | null } | null;

export function TrackHeader({ track, index, count }: { track: Track; index: number; count: number }) {
  const selected = useView((s) => s.selectedTrackId === track.id);
  const lists = useInstrumentLists();
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const lanesOpen = useProject((s) => !!s.project.view?.lanes?.[track.id]);
  const anyAutomation = !!track.automation && Object.keys(track.automation).length > 0;
  const panAuto = isAutomated(track, "pan");
  // Collapsed: the name (it opens the track's menu), then M S and FX A.
  const collapsed = useHeadersCollapsed();

  const openAt = (kind: "menu" | "instrument" | "fx", e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const fromButton = e.type !== "contextmenu";
    // Its button toggles it, as menus do everywhere else.
    if (fromButton && open?.kind === kind) return close();
    const button = e.currentTarget as HTMLElement;
    const r = button.getBoundingClientRect();
    setOpen({ kind, at: fromButton ? { x: r.left, y: r.bottom + 4 } : { x: e.clientX, y: e.clientY }, anchor: fromButton ? button : null });
  };

  return (
    <div
      className={`row-header track-header ${selected ? "selected" : ""} ${collapsed ? "collapsed" : ""}`}
      style={{ borderLeftColor: track.color }}
      onPointerDown={() => selectTrack(track.id)}
      onContextMenu={(e) => openAt("menu", e)}
    >
      <div className="title-line">
        {renaming ? (
          <InlineEdit
            value={track.name}
            width={collapsed ? 52 : 150}
            style={{ position: "static" }}
            onCancel={() => setRenaming(false)}
            onCommit={(name) => {
              setRenaming(false);
              trackEdits.rename(track, name);
            }}
          />
        ) : collapsed ? (
          <button
            className="name ghost"
            onClick={(e) => openAt("menu", e)}
            onDoubleClick={() => setRenaming(true)}
            title={track.name}
            aria-label={t("Options for {track}", { track: track.name })}
            aria-haspopup="menu"
            aria-expanded={open?.kind === "menu"}
          >
            {track.name}
          </button>
        ) : (
          <div className="name" onDoubleClick={() => setRenaming(true)} title={t("Double-click to rename")}>
            {track.name}
          </div>
        )}
        {!collapsed && (
        <button
          className="instrument"
          onClick={(e) => openAt("instrument", e)}
          title={t("Choose instrument")}
          aria-label={t("Instrument for {track}: {instrument}", { track: track.name, instrument: instrumentName(track, lists) })}
          aria-haspopup="dialog"
          aria-expanded={open?.kind === "instrument"}
        >
          {track.isDrum && <span className="kind-tag" title={t("Drum track (MIDI channel 10)")}>{t("DRUMS")}</span>}
          <span className="label">{instrumentName(track, lists)}</span>
          <CaretIcon />
        </button>
        )}
        {!collapsed && (
        <button className="more ghost" onClick={(e) => openAt("menu", e)} title={t("Track options")} aria-label={t("Options for {track}", { track: track.name })} aria-haspopup="menu" aria-expanded={open?.kind === "menu"}>
          <MoreIcon />
        </button>
        )}
      </div>
      <div className="controls">
        <button className={`ms mute ${track.mute ? "on" : ""}`} onClick={() => trackEdits.toggleMute(track)} title={t("Mute")} aria-label={t("Mute {track}", { track: track.name })} aria-pressed={track.mute}>
          M
        </button>
        <button className={`ms solo ${track.solo ? "on" : ""}`} onClick={() => trackEdits.toggleSolo(track)} title={t("Solo")} aria-label={t("Solo {track}", { track: track.name })} aria-pressed={track.solo}>
          S
        </button>
        <button
          className={`ms fx ${fxChanged(track) ? "flagged" : ""} ${open?.kind === "fx" ? "open" : ""}`}
          aria-label={t("Effects for {track}", { track: track.name })}
          aria-haspopup="dialog"
          aria-expanded={open?.kind === "fx"}
          onClick={(e) => openAt("fx", e)}
          title={t("Effects: reverb {reverb}, chorus {chorus}", { reverb: pct(track.reverb), chorus: pct(track.chorus) })}
        >
          FX
        </button>
        <button
          className={`ms auto ${anyAutomation ? "flagged" : ""} ${lanesOpen ? "on" : ""}`}
          onClick={() => toggleAutomation(track.id)}
          aria-label={t("Automation for {track}", { track: track.name })}
          aria-expanded={lanesOpen}
          title={lanesOpen ? (anyAutomation ? t("Hide automation lanes (A): this track has automation") : t("Hide automation lanes (A)")) : anyAutomation ? t("Show automation lanes (A): this track has automation") : t("Show automation lanes (A)")}
        >
          A
        </button>
      </div>
      {!collapsed && (
      <div className="mix">
        {/* Visible names for the sliders; aria-label still gives the track. */}
        <div className="mix-field vol-field">
          <span className="mix-label" aria-hidden="true">{t("Volume")}</span>
          <input
            type="range" min={0} max={1} step={0.005} value={track.volume} className="vol"
            style={levelFill(track.volume)}
            aria-label={t("{track} volume", { track: track.name })}
            aria-valuetext={formatDb(track.volume)}
            title={t("Volume {db} (double-click to reset)", { db: formatDb(track.volume) })}
            onChange={(e) => trackEdits.volume(track, Number(e.target.value))}
            onDoubleClick={() => trackEdits.volume(track, DEFAULT_VOLUME)}
          />
        </div>
        <div className="mix-field pan-field">
          <span className="mix-label" aria-hidden="true">{t("Pan")}</span>
          <input
            type="range" min={-1} max={1} step={0.02} value={track.pan} className="pan"
            style={panFill(track.pan)}
            aria-label={t("{track} pan", { track: track.name })}
            aria-valuetext={panAuto ? t("Automated") : formatPan(track.pan)}
            disabled={panAuto}
            title={panAuto ? t("Pan is automated: change it on its lane") : t("Pan {pan} (double-click to centre)", { pan: formatPan(track.pan) })}
            onChange={(e) => trackEdits.pan(track, Number(e.target.value))}
            onDoubleClick={() => trackEdits.pan(track, 0)}
          />
        </div>
      </div>
      )}

      {open?.kind === "instrument" && <InstrumentCard track={track} onClose={close} />}
      {open?.kind === "fx" && (
        <Popover at={open.at} onClose={close} anchor={open.anchor}>
          <FxPanel track={track} />
        </Popover>
      )}
      {open?.kind === "menu" && (
        <Popover at={open.at} onClose={close} anchor={open.anchor}>
          <TrackMenu track={track} index={index} count={count} onClose={close} onRename={() => setRenaming(true)} onInstrument={collapsed ? () => setOpen({ kind: "instrument", at: open.at, anchor: null }) : undefined} />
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
  const row = (label: string, value: number, set: (v: number) => void, reset: number, automated: boolean) => (
    <label className="fx-row">
      <span className="fx-label">{label}</span>
      <input
        type="range" min={0} max={1} step={0.01} value={value}
        style={levelFill(value)}
        disabled={automated}
        title={automated ? t("{label} is automated: change it on its lane", { label }) : t("Double-click to reset")}
        onChange={(e) => set(Number(e.target.value))}
        onDoubleClick={() => set(reset)}
      />
      <span className="fx-value">{automated ? t("Auto") : pct(value)}</span>
    </label>
  );
  return (
    <div className="fx-panel">
      {row(t("Reverb"), track.reverb, (v) => trackEdits.reverb(track, v), DEFAULT_REVERB, isAutomated(track, "reverb"))}
      {row(t("Chorus"), track.chorus, (v) => trackEdits.chorus(track, v), 0, isAutomated(track, "chorus"))}
      {track.isDrum && <p className="fx-note">{t("Drum tracks share one channel, so they share these: the highest setting wins.")}</p>}
    </div>
  );
}

/** Ask whether to bring the clips, copy, then offer to go and see it. */
async function copyToSong(track: Track, songId: string, songName: string) {
  const how = await askChoice<"clips" | "track" | null>(
    t("Copy “{track}” to “{songName}”", { track: track.name, songName }),
    t("Bring its clips too? They go at the same bars, with the loops they play (linked back to this song, so they can update) and its automation."),
    [
      { label: t("Cancel"), value: null },
      { label: t("Track Only"), value: "track" },
      { label: t("With Clips"), value: "clips", primary: true },
    ],
    null,
  );
  if (!how) return;
  const outcome = trackEdits.copyToSong(track, songId, how === "clips");
  if (!outcome.tracks) return void (await fileIO.showMessage(t("Couldn't copy the track"), outcome.skipped.join("\n") || t("Nothing was copied.")));
  const go = await askChoice(t("Copied to “{songName}”", { songName }), t("Undo there takes it back."), [{ label: t("Stay Here"), value: false }, { label: t("Go to “{songName}”", { songName }), value: true, primary: true }], false);
  if (go) await switchSong(songId);
}

/** Where the track plays: on no bus, on one of the song's, or on a new one. Drum tracks move together. */
function busItems(track: Track, buses: { id: string; name: string }[], edit: ReturnType<typeof useProject.getState>["edit"]): MenuItem[] {
  const title = track.isDrum ? t("Drum tracks share a channel, so they share a bus") : undefined;
  const toMaster = track.isDrum ? t("Drums to master") : t("Track to master");
  const toBus = (bus: string) => (track.isDrum ? t("Drums to {bus}", { bus }) : t("Track to {bus}", { bus }));
  return [
    { label: t("No bus"), checked: !track.busId, title, onSelect: () => edit(toMaster, (d) => setTrackBus(d, track.id, null)) },
    ...buses.map((b) => ({ label: b.name, checked: track.busId === b.id, title, onSelect: () => edit(toBus(b.name), (d) => setTrackBus(d, track.id, b.id)) })),
    {
      label: t("New bus"),
      disabled: buses.length >= MAX_BUSES,
      title: buses.length >= MAX_BUSES ? t("A song can have {n} buses", { n: MAX_BUSES }) : title,
      onSelect: () =>
        edit(t("New bus"), (d) => {
          const id = addBus(d);
          if (id) setTrackBus(d, track.id, id);
        }),
    },
  ];
}

/** onInstrument: the collapsed header has no instrument button, so the menu offers it. */
function TrackMenu({ track, index, count, onClose, onRename, onInstrument }: { track: Track; index: number; count: number; onClose: () => void; onRename: () => void; onInstrument?: () => void }) {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const canMelodic = canAddMelodic(project);
  const songs = useSongs((s) => s.entries);
  const activeSong = useSongs((s) => s.activeId);
  const others = songs.filter((s) => s.id !== activeSong);
  const lists = useInstrumentLists();
  const items: (MenuItem | "separator")[] = [
    ...(onInstrument ? [{ label: t("Instrument: {instrument}…", { instrument: instrumentName(track, lists) }), onSelect: onInstrument }] : []),
    { label: t("Rename"), onSelect: onRename },
    {
      label: t("Duplicate"),
      onSelect: () => trackEdits.duplicate(track),
      disabled: !track.isDrum && !canMelodic,
      title: !track.isDrum && !canMelodic ? instrumentLimitHint() : undefined,
    },
    ...(others.length ? (["separator", ...others.map((song) => ({ label: t("Copy to “{song}”…", { song: song.name }), onSelect: () => void copyToSong(track, song.id, song.name), title: t("Copy this track to another song of the project") }))] as (MenuItem | "separator")[]) : []),
    "separator",
    ...busItems(track, project.buses ?? [], edit),
    "separator",
    { label: t("Move up"), onSelect: () => trackEdits.move(track, -1), disabled: index === 0 },
    { label: t("Move down"), onSelect: () => trackEdits.move(track, 1), disabled: index === count - 1 },
    "separator",
    { label: t("Delete track"), onSelect: () => trackEdits.remove(track), danger: true },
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
            title={t("Track colour")}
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
