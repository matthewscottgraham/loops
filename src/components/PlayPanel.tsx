// Play mode, beside the timeline: try the music as a game would drive it.
// It shows the song and section playing and the next waiting jump, the
// project's signals as buttons (each editable in place), and its parameters
// as sliders. Signals and parameters belong to the project
// (state/signals.ts, state/parameters.ts).

import { useState } from "react";
import { setHitTick, setKeepsTempo } from "../model/arrange";
import { songEndTick } from "../model/compile";
import { DEFAULT_DUCK, JUMP_TIMINGS, MAX_ACTIONS, MAX_FADE_SECONDS, MAX_GLIDE_SECONDS, MAX_SIGNALS } from "../model/signals";
import { beatLines, tickToBar, tickToPosition } from "../model/time";
import type { JumpTiming, Project, Signal, SignalAction } from "../model/types";
import { setParameterValue, useParameterValues } from "../state/parameters";
import { useProject } from "../state/project";
import { actionProblem, addAction, addSignal, fireSignal, removeAction, removeSignal, renameSignal, setAction } from "../state/signals";
import { editSong, useSongs } from "../state/songs";
import { useTransport } from "../state/transport";
import { togglePlayPanel } from "../state/view";
import { CloseIcon } from "./Icons";
import { levelFill } from "./rangeFill";
import { msg, t } from "../i18n";

const WHEN_LABEL: Record<JumpTiming, string> = { now: msg("Now"), beat: msg("Next beat"), bar: msg("Next bar"), sectionEnd: msg("Section end") };
const ACTION_LABEL: Record<SignalAction["kind"], string> = { playSong: msg("Play song"), stinger: msg("Stinger"), goToSection: msg("Go to"), setParameter: msg("Set"), stop: msg("Stop") };
const percent = (v: number) => `${Math.round(v * 100)}%`;

/** The section at `tick`, if any. */
const sectionAt = (p: Project, tick: number) => [...p.sections].reverse().find((s) => s.tick <= tick);

export function PlayPanel() {
  const signals = useSongs((s) => s.signals);
  const parameters = useSongs((s) => s.parameters);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <aside className="loops-panel play-panel" aria-label={t("Play mode")}>
      <div className="loops-head">
        <span>{t("Play mode")}</span>
        <button className="icon ghost" onClick={togglePlayPanel} aria-label={t("Hide Play mode")}>
          <CloseIcon />
        </button>
      </div>
      <div className="loops-list play-list">
        <NowPlaying />

        <h3 className="play-heading">{t("Signals")}</h3>
        {signals.length === 0 && <p className="loops-empty">{t("No signals yet.")}</p>}
        {signals.map((s) => (
          <SignalRow key={s.id} signal={s} editing={editing === s.id} onEdit={() => setEditing(editing === s.id ? null : s.id)} />
        ))}
        <button
          className="play-add"
          disabled={signals.length >= MAX_SIGNALS}
          onClick={() => {
            const id = addSignal();
            if (id) setEditing(id);
          }}
        >
          {t("+ New signal")}
        </button>

        <h3 className="play-heading">{t("Parameters")}</h3>
        {parameters.length === 0 && <p className="loops-empty">{t("None yet. Add them from Parameters in the top bar.")}</p>}
        {parameters.map((p) => (
          <ParameterSlider key={p.id} id={p.id} name={p.name} start={p.default} />
        ))}
      </div>
    </aside>
  );
}

function NowPlaying() {
  const project = useProject((s) => s.project);
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const playing = useTransport((s) => s.playing);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const pending = useTransport((s) => s.pendingJump);
  const stinger = useTransport((s) => s.stinger);
  const hasStingers = useSongs((s) => s.signals.some((x) => x.actions.some((a) => a.kind === "stinger")));
  const driven = project.paramMappings?.some((m) => m.target.kind === "tempo");
  const bpm = useTransport((s) => (driven && s.bpm !== null ? Math.round(s.bpm) : null));
  const pendingSongId = useTransport((s) => s.pendingSongId);
  const song = entries.find((e) => e.id === activeId)?.name ?? "";
  // Another song waiting is named; the jump's target is a place in it.
  const other = pendingSongId !== activeId ? entries.find((e) => e.id === pendingSongId) : undefined;
  const section = sectionAt(project, tick);
  const bar = (t: number) => tickToBar(project.ppq, project.meterMap, t) + 1;
  const target = pending && sectionAt(other?.project ?? project, pending[1]);
  const next = pending && (other ? [other.name, target?.name].filter(Boolean).join(", ") : target?.tick === pending[1] ? target.name : t("Bar {bar}", { bar: bar(pending[1]) }));
  return (
    <dl className="now-playing" aria-live="polite">
      <dt>{t("Song")}</dt>
      <dd>{song}</dd>
      <dt>{t("Section")}</dt>
      <dd>{section?.name ?? "—"}</dd>
      {driven && (
        <>
          <dt>{t("Tempo")}</dt>
          <dd>{bpm === null ? "—" : t("{bpm} bpm", { bpm })}</dd>
        </>
      )}
      {/* Always there, so the signals below don't move when a jump is waiting. */}
      <dt>{t("Next")}</dt>
      <dd>{playing && pending ? t("{next} at bar {bar}", { next: next ?? "", bar: bar(pending[0]) }) : "—"}</dd>
      {hasStingers && (
        <>
          <dt>{t("Stinger")}</dt>
          <dd>{stinger ? (stinger.waiting ? t("{name}, waiting", { name: entries.find((e) => e.id === stinger.songId)?.name ?? "—" }) : (entries.find((e) => e.id === stinger.songId)?.name ?? "—")) : "—"}</dd>
        </>
      )}
    </dl>
  );
}

function SignalRow({ signal, editing, onEdit }: { signal: Signal; editing: boolean; onEdit: () => void }) {
  return (
    <div className={`signal ${editing ? "editing" : ""}`}>
      <div className="signal-row">
        <button className="signal-fire" onClick={() => void fireSignal(signal.id)} disabled={!signal.actions.length} title={signal.actions.length ? undefined : t("No actions yet")}>
          {signal.name}
        </button>
        <button className="ghost signal-edit" aria-expanded={editing} aria-label={t("Edit {signal}", { signal: signal.name })} onClick={onEdit}>
          {editing ? t("Done") : t("Edit")}
        </button>
      </div>
      {editing && <SignalEditor signal={signal} />}
    </div>
  );
}

function SignalEditor({ signal }: { signal: Signal }) {
  const [name, setName] = useState(signal.name);
  const parameters = useSongs((s) => s.parameters);
  const activeId = useSongs((s) => s.activeId);
  const otherId = useSongs((s) => s.entries.find((e) => e.id !== s.activeId)?.id ?? s.activeId);
  const project = useProject((s) => s.project);
  const firstSection = project.sections[0];
  return (
    <div className="signal-editor">
      <input
        className="parameter-name"
        aria-label={t("Signal name")}
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => (name.trim() ? renameSignal(signal.id, name) : setName(signal.name))}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <ol className="signal-actions" aria-label={t("What {signal} does", { signal: signal.name })}>
        {signal.actions.map((a, i) => (
          <ActionRow key={i} action={a} onChange={(next) => setAction(signal.id, i, next)} onRemove={() => removeAction(signal.id, i)} />
        ))}
      </ol>
      <select
        className="parameter-target"
        aria-label={t("Add to {signal}", { signal: signal.name })}
        value=""
        disabled={signal.actions.length >= MAX_ACTIONS}
        onChange={(e) => {
          const kind = e.target.value;
          if (kind === "playSong") addAction(signal.id, { kind, songId: activeId, when: "bar" });
          else if (kind === "stinger") addAction(signal.id, { kind, songId: otherId, when: "bar", duckTo: DEFAULT_DUCK });
          else if (kind === "goToSection" && firstSection) addAction(signal.id, { kind, songId: activeId, sectionId: firstSection.id, when: "bar" });
          else if (kind === "setParameter" && parameters[0]) addAction(signal.id, { kind, parameterId: parameters[0].id, value: 1 });
          else if (kind === "stop") addAction(signal.id, { kind });
        }}
      >
        <option value="">{t("+ Add…")}</option>
        <option value="playSong">{t("Play song")}</option>
        <option value="stinger">{t("Play stinger")}</option>
        <option value="goToSection" disabled={!firstSection}>
          {t("Go to section")}
        </option>
        <option value="setParameter" disabled={!parameters.length}>
          {t("Set parameter")}
        </option>
        <option value="stop">{t("Stop")}</option>
      </select>
      <button className="ghost signal-remove" onClick={() => removeSignal(signal.id)}>
        {t("Remove signal")}
      </button>
    </div>
  );
}

function ActionRow({ action, onChange, onRemove }: { action: SignalAction; onChange: (a: SignalAction) => void; onRemove: () => void }) {
  const problem = actionProblem(action);
  return (
    <li className="signal-action">
      <div className="mapping-head">
        <span className="mapping-target">{t(ACTION_LABEL[action.kind])}</span>
        <button className="ghost" aria-label={t("Remove this action")} onClick={onRemove}>
          ×
        </button>
      </div>
      {action.kind === "playSong" && <PlaySongFields action={action} onChange={onChange} />}
      {action.kind === "stinger" && <StingerFields action={action} onChange={onChange} />}
      {action.kind === "goToSection" && <GoToFields action={action} onChange={onChange} />}
      {action.kind === "setParameter" && <SetParameterFields action={action} onChange={onChange} />}
      {action.kind !== "setParameter" && action.kind !== "stinger" && <FadeField action={action} onChange={onChange} />}
      {problem && <p className="signal-problem">{problem}</p>}
    </li>
  );
}

function PlaySongFields({ action, onChange }: { action: Extract<SignalAction, { kind: "playSong" }>; onChange: (a: SignalAction) => void }) {
  return (
    <>
      <SongSelect value={action.songId} onChange={(songId) => onChange({ ...action, songId })} />
      <WhenSelect value={action.when} onChange={(when) => onChange({ ...action, when })} />
    </>
  );
}

function SongSelect({ value, onChange }: { value: string; onChange: (songId: string) => void }) {
  const songs = useSongs((s) => s.entries);
  return (
    <select aria-label={t("Song")} value={value} onChange={(e) => onChange(e.target.value)}>
      {!songs.some((s) => s.id === value) && <option value={value}>{t("Missing")}</option>}
      {songs.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}

/** Beats offered as a stinger's hit point: plenty for a pickup. */
const HIT_BEATS = 32;

/**
 * A stinger: which song, when its hit lands, and the music's level under it.
 * The hit point and tempo are the song's own, so they're the same wherever
 * it's played, and undone in that song.
 */
function StingerFields({ action, onChange }: { action: Extract<SignalAction, { kind: "stinger" }>; onChange: (a: SignalAction) => void }) {
  const live = useProject((s) => s.project);
  const song = useSongs((s) => (s.activeId === action.songId ? null : s.entries.find((e) => e.id === action.songId)?.project));
  const project = song === null ? live : song;
  return (
    <>
      <SongSelect value={action.songId} onChange={(songId) => onChange({ ...action, songId })} />
      <WhenSelect value={action.when} onChange={(when) => onChange({ ...action, when })} />
      {project && <HitPoint songId={action.songId} project={project} />}
      <label className="mapping-end">
        <span>{t("Music")}</span>
        <input type="range" min={0} max={1} step={0.01} value={action.duckTo} aria-label={t("Music level under it")} aria-valuetext={percent(action.duckTo)} style={levelFill(action.duckTo)} onChange={(e) => onChange({ ...action, duckTo: Number(e.target.value) })} />
        <span className="parameter-value">{percent(action.duckTo)}</span>
      </label>
    </>
  );
}

function HitPoint({ songId, project }: { songId: string; project: Project }) {
  const hit = project.hitTick ?? 0;
  const ticks = beatLines(project.ppq, project.meterMap, songEndTick(project), HIT_BEATS);
  const label = (tick: number) => {
    const at = tickToPosition(project.ppq, project.meterMap, tick);
    return tick === 0 ? t("Its start") : t("Bar {bar}, beat {beat}", { bar: at.bar + 1, beat: at.beat + 1 });
  };
  return (
    <>
      <label className="mapping-end">
        <span>{t("Hit")}</span>
        <select aria-label={t("Hit point")} title={t("The beat of the stinger that lands on time")} value={hit} onChange={(e) => editSong(songId, t("Set hit point"), (d) => setHitTick(d, Number(e.target.value)))}>
          {!ticks.includes(hit) && <option value={hit}>{label(hit)}</option>}
          {ticks.map((t) => (
            <option key={t} value={t}>
              {label(t)}
            </option>
          ))}
        </select>
      </label>
      <label className="signal-check">
        <input type="checkbox" checked={project.keepsTempo === true} onChange={(e) => editSong(songId, t("Stinger tempo"), (d) => setKeepsTempo(d, e.target.checked))} />
        {t("Keep its own tempo")}
      </label>
    </>
  );
}

function WhenSelect({ value, onChange }: { value: JumpTiming; onChange: (when: JumpTiming) => void }) {
  return (
    <select aria-label={t("When")} value={value} onChange={(e) => onChange(e.target.value as JumpTiming)}>
      {JUMP_TIMINGS.map((w) => (
        <option key={w} value={w}>
          {t(WHEN_LABEL[w])}
        </option>
      ))}
    </select>
  );
}

/** How long the music takes to cross over, or to fade out (0: a cut). */
function FadeField({ action, onChange }: { action: Exclude<SignalAction, { kind: "setParameter" | "stinger" }>; onChange: (a: SignalAction) => void }) {
  return (
    <SecondsField
      text={t("Fade")}
      label={t("Fade time in seconds")}
      max={MAX_FADE_SECONDS}
      value={action.fade}
      onChange={(s) => {
        const { fade: _, ...rest } = action;
        onChange(s ? { ...rest, fade: s } : rest);
      }}
    />
  );
}

function SecondsField({ text, label, max, value, onChange }: { text: string; label: string; max: number; value: number | undefined; onChange: (seconds: number) => void }) {
  return (
    <label className="mapping-end">
      <span>{text}</span>
      <input type="number" className="glide-seconds" min={0} max={max} step={0.5} value={value ?? 0} aria-label={label} onChange={(e) => onChange(Math.min(max, Math.max(0, Number(e.target.value) || 0)))} />
      <span>s</span>
    </label>
  );
}

function GoToFields({ action, onChange }: { action: Extract<SignalAction, { kind: "goToSection" }>; onChange: (a: SignalAction) => void }) {
  const entries = useSongs((s) => s.entries);
  const activeId = useSongs((s) => s.activeId);
  const live = useProject((s) => s.project);
  const songs = entries.map((e) => ({ id: e.id, name: e.name, sections: (e.id === activeId ? live : e.project).sections })).filter((s) => s.sections.length);
  return (
    <>
      <select
        aria-label={t("Section")}
        value={`${action.songId}|${action.sectionId}`}
        onChange={(e) => {
          const [songId, sectionId] = e.target.value.split("|");
          onChange({ ...action, songId, sectionId });
        }}
      >
        {!songs.some((s) => s.id === action.songId && s.sections.some((x) => x.id === action.sectionId)) && <option value={`${action.songId}|${action.sectionId}`}>{t("Missing")}</option>}
        {songs.map((s) => (
          <optgroup key={s.id} label={s.name}>
            {s.sections.map((x) => (
              <option key={x.id} value={`${s.id}|${x.id}`}>
                {x.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <WhenSelect value={action.when} onChange={(when) => onChange({ ...action, when })} />
    </>
  );
}

function SetParameterFields({ action, onChange }: { action: Extract<SignalAction, { kind: "setParameter" }>; onChange: (a: SignalAction) => void }) {
  const parameters = useSongs((s) => s.parameters);
  return (
    <>
      <select aria-label={t("Parameter")} value={action.parameterId} onChange={(e) => onChange({ ...action, parameterId: e.target.value })}>
        {!parameters.some((p) => p.id === action.parameterId) && <option value={action.parameterId}>{t("Missing")}</option>}
        {parameters.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <label className="mapping-end">
        <span>{t("To")}</span>
        <input type="range" min={0} max={1} step={0.01} value={action.value} aria-label={t("Value")} aria-valuetext={percent(action.value)} style={levelFill(action.value)} onChange={(e) => onChange({ ...action, value: Number(e.target.value) })} />
        <span className="parameter-value">{percent(action.value)}</span>
      </label>
      <SecondsField
        text={t("Over")}
        label={t("Glide time in seconds")}
        max={MAX_GLIDE_SECONDS}
        value={action.seconds}
        onChange={(s) => {
          const { seconds: _, ...rest } = action;
          onChange(s ? { ...rest, seconds: s } : rest);
        }}
      />
    </>
  );
}

function ParameterSlider({ id, name, start }: { id: string; name: string; start: number }) {
  const value = useParameterValues((s) => s[id] ?? start);
  return (
    <label className="play-parameter">
      <span className="play-parameter-name">{name}</span>
      <span className="parameter-slider">
        <input type="range" min={0} max={1} step={0.01} value={value} aria-label={name} aria-valuetext={percent(value)} style={levelFill(value)} onChange={(e) => setParameterValue(id, Number(e.target.value))} />
        <span className="parameter-value">{percent(value)}</span>
      </span>
    </label>
  );
}
