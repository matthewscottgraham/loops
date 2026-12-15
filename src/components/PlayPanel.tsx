// Play mode, beside the timeline: try the music as a game would drive it.
// It shows the song and section playing and the next waiting jump, the
// project's signals as buttons (each editable in place), and its parameters
// as sliders. Signals and parameters belong to the project
// (state/signals.ts, state/parameters.ts).

import { useState } from "react";
import { JUMP_TIMINGS, MAX_ACTIONS, MAX_GLIDE_SECONDS, MAX_SIGNALS } from "../model/signals";
import { tickToBar } from "../model/time";
import type { JumpTiming, Project, Signal, SignalAction } from "../model/types";
import { setParameterValue, useParameterValues } from "../state/parameters";
import { useProject } from "../state/project";
import { actionProblem, addAction, addSignal, fireSignal, removeAction, removeSignal, renameSignal, setAction } from "../state/signals";
import { useSongs } from "../state/songs";
import { useTransport } from "../state/transport";
import { togglePlayPanel } from "../state/view";
import { CloseIcon } from "./Icons";
import { levelFill } from "./rangeFill";

const WHEN_LABEL: Record<JumpTiming, string> = { now: "Now", beat: "Next beat", bar: "Next bar", sectionEnd: "Section end" };
const percent = (v: number) => `${Math.round(v * 100)}%`;

/** The section at `tick`, if any. */
const sectionAt = (p: Project, tick: number) => [...p.sections].reverse().find((s) => s.tick <= tick);

export function PlayPanel() {
  const signals = useSongs((s) => s.signals);
  const parameters = useSongs((s) => s.parameters);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <aside className="loops-panel play-panel" aria-label="Play mode">
      <div className="loops-head">
        <span>Play mode</span>
        <button className="icon ghost" onClick={togglePlayPanel} aria-label="Hide Play mode">
          <CloseIcon />
        </button>
      </div>
      <div className="loops-list play-list">
        <NowPlaying />

        <h3 className="play-heading">Signals</h3>
        {signals.length === 0 && <p className="loops-empty">No signals yet.</p>}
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
          + New signal
        </button>

        <h3 className="play-heading">Parameters</h3>
        {parameters.length === 0 && <p className="loops-empty">None yet. Add them from Parameters in the top bar.</p>}
        {parameters.map((p) => (
          <ParameterSlider key={p.id} id={p.id} name={p.name} start={p.default} />
        ))}
      </div>
    </aside>
  );
}

function NowPlaying() {
  const project = useProject((s) => s.project);
  const song = useSongs((s) => s.entries.find((e) => e.id === s.activeId)?.name ?? "");
  const playing = useTransport((s) => s.playing);
  const tick = useTransport((s) => (s.playing ? s.displayTick : s.cursorTick));
  const pending = useTransport((s) => s.pendingJump);
  const section = sectionAt(project, tick);
  const bar = (t: number) => tickToBar(project.ppq, project.meterMap, t) + 1;
  const target = pending && sectionAt(project, pending[1]);
  const next = pending && (target?.tick === pending[1] ? target.name : `Bar ${bar(pending[1])}`);
  return (
    <dl className="now-playing" aria-live="polite">
      <dt>Song</dt>
      <dd>{song}</dd>
      <dt>Section</dt>
      <dd>{section?.name ?? "—"}</dd>
      {/* Always there, so the signals below don't move when a jump is waiting. */}
      <dt>Next</dt>
      <dd>{playing && pending ? `${next} at bar ${bar(pending[0])}` : "—"}</dd>
    </dl>
  );
}

function SignalRow({ signal, editing, onEdit }: { signal: Signal; editing: boolean; onEdit: () => void }) {
  return (
    <div className={`signal ${editing ? "editing" : ""}`}>
      <div className="signal-row">
        <button className="signal-fire" onClick={() => void fireSignal(signal.id)} disabled={!signal.actions.length} title={signal.actions.length ? undefined : "No actions yet"}>
          {signal.name}
        </button>
        <button className="ghost signal-edit" aria-expanded={editing} aria-label={`Edit ${signal.name}`} onClick={onEdit}>
          {editing ? "Done" : "Edit"}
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
  const project = useProject((s) => s.project);
  const firstSection = project.sections[0];
  return (
    <div className="signal-editor">
      <input
        className="parameter-name"
        aria-label="Signal name"
        value={name}
        maxLength={40}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => (name.trim() ? renameSignal(signal.id, name) : setName(signal.name))}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <ol className="signal-actions" aria-label={`What ${signal.name} does`}>
        {signal.actions.map((a, i) => (
          <ActionRow key={i} action={a} onChange={(next) => setAction(signal.id, i, next)} onRemove={() => removeAction(signal.id, i)} />
        ))}
      </ol>
      <select
        className="parameter-target"
        aria-label={`Add to ${signal.name}`}
        value=""
        disabled={signal.actions.length >= MAX_ACTIONS}
        onChange={(e) => {
          const kind = e.target.value;
          if (kind === "goToSection" && firstSection) addAction(signal.id, { kind, songId: activeId, sectionId: firstSection.id, when: "bar" });
          else if (kind === "setParameter" && parameters[0]) addAction(signal.id, { kind, parameterId: parameters[0].id, value: 1 });
          else if (kind === "stop") addAction(signal.id, { kind });
        }}
      >
        <option value="">+ Add…</option>
        <option value="goToSection" disabled={!firstSection}>
          Go to section
        </option>
        <option value="setParameter" disabled={!parameters.length}>
          Set parameter
        </option>
        <option value="stop">Stop</option>
      </select>
      <button className="ghost signal-remove" onClick={() => removeSignal(signal.id)}>
        Remove signal
      </button>
    </div>
  );
}

function ActionRow({ action, onChange, onRemove }: { action: SignalAction; onChange: (a: SignalAction) => void; onRemove: () => void }) {
  const problem = actionProblem(action);
  return (
    <li className="signal-action">
      <div className="mapping-head">
        <span className="mapping-target">{action.kind === "goToSection" ? "Go to" : action.kind === "setParameter" ? "Set" : "Stop"}</span>
        <button className="ghost" aria-label="Remove this action" onClick={onRemove}>
          ×
        </button>
      </div>
      {action.kind === "goToSection" && <GoToFields action={action} onChange={onChange} />}
      {action.kind === "setParameter" && <SetParameterFields action={action} onChange={onChange} />}
      {problem && <p className="signal-problem">{problem}</p>}
    </li>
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
        aria-label="Section"
        value={`${action.songId}|${action.sectionId}`}
        onChange={(e) => {
          const [songId, sectionId] = e.target.value.split("|");
          onChange({ ...action, songId, sectionId });
        }}
      >
        {!songs.some((s) => s.id === action.songId && s.sections.some((x) => x.id === action.sectionId)) && <option value={`${action.songId}|${action.sectionId}`}>Missing</option>}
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
      <select aria-label="When" value={action.when} onChange={(e) => onChange({ ...action, when: e.target.value as JumpTiming })}>
        {JUMP_TIMINGS.map((w) => (
          <option key={w} value={w}>
            {WHEN_LABEL[w]}
          </option>
        ))}
      </select>
    </>
  );
}

function SetParameterFields({ action, onChange }: { action: Extract<SignalAction, { kind: "setParameter" }>; onChange: (a: SignalAction) => void }) {
  const parameters = useSongs((s) => s.parameters);
  return (
    <>
      <select aria-label="Parameter" value={action.parameterId} onChange={(e) => onChange({ ...action, parameterId: e.target.value })}>
        {!parameters.some((p) => p.id === action.parameterId) && <option value={action.parameterId}>Missing</option>}
        {parameters.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <label className="mapping-end">
        <span>To</span>
        <input type="range" min={0} max={1} step={0.01} value={action.value} aria-label="Value" aria-valuetext={percent(action.value)} style={levelFill(action.value)} onChange={(e) => onChange({ ...action, value: Number(e.target.value) })} />
        <span className="parameter-value">{percent(action.value)}</span>
      </label>
      <label className="mapping-end">
        <span>Over</span>
        <input
          type="number"
          className="glide-seconds"
          min={0}
          max={MAX_GLIDE_SECONDS}
          step={0.5}
          value={action.seconds ?? 0}
          aria-label="Glide time in seconds"
          onChange={(e) => {
            const s = Math.min(MAX_GLIDE_SECONDS, Math.max(0, Number(e.target.value) || 0));
            const { seconds: _, ...rest } = action;
            onChange(s > 0 ? { ...rest, seconds: s } : rest);
          }}
        />
        <span>s</span>
      </label>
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
