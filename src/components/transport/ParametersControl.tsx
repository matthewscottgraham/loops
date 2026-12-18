// Parameters in the transport: named 0–1 controls a game sets (Intensity,
// Danger…). The panel lists them as sliders to try them out, and under each
// what it moves in this song: a track's volume, reverb or chorus, or the
// master volume or filters, or the tempo, from one level at 0 to another at 1. The list belongs to the project
// (state/parameters.ts); what they move belongs to the song, with undo
// (model/parameters.ts).

import { useRef, useState } from "react";
import { BUS_KINDS, KIND_LABEL, MASTER_KINDS, TRACK_KINDS, addMapping, formatTargetLevel, isBusTarget, isTrackTarget, removeMapping, setMappingEnds } from "../../model/parameters";
import type { ParamMapping, ParamTarget, Parameter, Project } from "../../model/types";
import { addParameter, removeParameter, renameParameter, setParameterDefault, setParameterValue, useParameterValues } from "../../state/parameters";
import { useProject } from "../../state/project";
import { useSongs } from "../../state/songs";
import { Popover } from "../Popover";
import { levelFill } from "../rangeFill";
import { t } from "../../i18n";

const percent = (v: number) => `${Math.round(v * 100)}%`;

function targetName(p: Project, target: ParamTarget): string {
  if (target.kind === "tempo") return t(KIND_LABEL.tempo);
  const owner = isTrackTarget(target) ? (p.tracks.find((x) => x.id === target.trackId)?.name ?? t("Track")) : isBusTarget(target) ? (p.buses?.find((b) => b.id === target.busId)?.name ?? t("Bus")) : t("Master");
  return t("{owner} {param}", { owner, param: t(KIND_LABEL[target.kind]).toLowerCase() });
}

const targetKey = (t: ParamTarget) => (isTrackTarget(t) ? `${t.kind}:${t.trackId}` : isBusTarget(t) ? `${t.kind}:${t.busId}` : t.kind);

export function ParametersControl() {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const parameters = useSongs((s) => s.parameters);
  return (
    <>
      <button
        ref={button}
        className={`parameters-button ${at ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title={t("Parameters")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 6 });
        }}
      >
        {t("Parameters")}{parameters.length ? ` ${parameters.length}` : ""}
      </button>
      {at && (
        <Popover at={at} onClose={() => setAt(null)} anchor={button.current}>
          <ParametersPanel parameters={parameters} />
        </Popover>
      )}
    </>
  );
}

function ParametersPanel({ parameters }: { parameters: Parameter[] }) {
  return (
    <div className="parameters-panel" role="dialog" aria-label={t("Parameters")}>
      <p className="parameters-hint">{t("Values a game sets from 0 to 1.")}</p>
      {parameters.map((x) => (
        <ParameterRow key={x.id} parameter={x} />
      ))}
      <button className="parameters-add" onClick={() => addParameter()} disabled={parameters.length >= 64}>
        {t("+ New parameter")}
      </button>
    </div>
  );
}

function ParameterRow({ parameter }: { parameter: Parameter }) {
  const project = useProject((s) => s.project);
  const edit = useProject((s) => s.edit);
  const value = useParameterValues((s) => s[parameter.id] ?? parameter.default);
  const [name, setName] = useState(parameter.name);
  const mappings = (project.paramMappings ?? []).filter((m) => m.parameterId === parameter.id);
  const taken = new Set(mappings.map((m) => targetKey(m.target)));
  const groups: { label: string; choices: { key: string; label: string; target: ParamTarget }[] }[] = [
    ...project.tracks.map((t) => ({
      label: t.name,
      choices: TRACK_KINDS.map((kind) => ({ kind, trackId: t.id }) as ParamTarget),
    })),
    ...(project.buses ?? []).map((b) => ({ label: b.name, choices: BUS_KINDS.map((kind) => ({ kind, busId: b.id }) as ParamTarget) })),
    { label: t("Master"), choices: MASTER_KINDS.map((kind) => ({ kind }) as ParamTarget) },
  ]
    .map((g) => ({ label: g.label, choices: g.choices.filter((c) => !taken.has(targetKey(c))).map((target) => ({ key: targetKey(target), label: t(KIND_LABEL[target.kind]), target })) }))
    .filter((g) => g.choices.length);
  const choices = groups.flatMap((g) => g.choices);

  return (
    <section className="parameter" aria-label={parameter.name}>
      <div className="parameter-head">
        <input
          className="parameter-name"
          aria-label={t("Parameter name")}
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => (name.trim() ? renameParameter(parameter.id, name) : setName(parameter.name))}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <button className="ghost parameter-remove" aria-label={t("Remove {parameter}", { parameter: parameter.name })} onClick={() => removeParameter(parameter.id)}>
          {t("Remove")}
        </button>
      </div>
      <label className="parameter-slider">
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={value}
          aria-label={t("{parameter} value", { parameter: parameter.name })}
          aria-valuetext={percent(value)}
          style={levelFill(value)}
          onChange={(e) => setParameterValue(parameter.id, Number(e.target.value))}
        />
        <span className="parameter-value">{percent(value)}</span>
      </label>
      <button
        className="ghost parameter-default"
        disabled={value === parameter.default}
        onClick={() => setParameterDefault(parameter.id, value)}
      >
        {value === parameter.default ? t("Starts at {percent}", { percent: percent(parameter.default) }) : t("Start at {percent}", { percent: percent(value) })}
      </button>
      <ul className="parameter-mappings" aria-label={t("What {parameter} moves in this song", { parameter: parameter.name })}>
        {mappings.map((m) => (
          <MappingRow key={m.id} mapping={m} label={targetName(project, m.target)} parameterName={parameter.name} />
        ))}
      </ul>
      {choices.length > 0 && (
        <select
          className="parameter-target"
          aria-label={t("Have {parameter} move…", { parameter: parameter.name })}
          value=""
          onChange={(e) => {
            const c = choices.find((x) => x.key === e.target.value);
            if (c) edit(t("{parameter} moves {target}", { parameter: parameter.name, target: targetName(project, c.target).toLowerCase() }), (d) => void addMapping(d, parameter.id, c.target));
          }}
        >
          <option value="">{t("+ Move…")}</option>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.choices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
    </section>
  );
}

function MappingRow({ mapping, label, parameterName }: { mapping: ParamMapping; label: string; parameterName: string }) {
  const edit = useProject((s) => s.edit);
  const from = mapping.curve[0]?.y ?? 1;
  const to = mapping.curve[mapping.curve.length - 1]?.y ?? 1;
  const set = (lo: number, hi: number) => edit(t("{target} with {parameter}", { target: label, parameter: parameterName }), (d) => setMappingEnds(d, mapping.id, lo, hi), { coalesceKey: `map-${mapping.id}` });
  const end = (which: "0" | "1", v: number, onChange: (v: number) => void) => (
    <label className="mapping-end">
      <span>{t("At {end}", { end: which })}</span>
      <input type="range" min={0} max={1} step={0.01} value={v} aria-label={t("{target} when {parameter} is at {end}", { target: label, parameter: parameterName, end: which })} aria-valuetext={formatTargetLevel(mapping.target.kind, v)} style={levelFill(v)} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="parameter-value">{formatTargetLevel(mapping.target.kind, v)}</span>
    </label>
  );
  return (
    <li className="mapping">
      <div className="mapping-head">
        <span className="mapping-target">{label}</span>
        <button className="ghost" aria-label={t("Stop {parameter} moving {target}", { parameter: parameterName, target: label })} onClick={() => edit(t("{parameter} no longer moves {target}", { parameter: parameterName, target: label.toLowerCase() }), (d) => removeMapping(d, mapping.id))}>
          ×
        </button>
      </div>
      {end("0", from, (v) => set(v, to))}
      {end("1", to, (v) => set(from, v))}
    </li>
  );
}
