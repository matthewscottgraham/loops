// Parameters: named 0–1 values a game sets (Intensity, Danger…), shared by
// every song, and per song what they move (a track's volume, the
// master's filters, the tempo) along a curve. The engine glides them and applies the curves;
// here are the song edits and what's sent to the engine.

import type { EngineMapping } from "../engine/types";
import { formatCutoff } from "./automation";
import { MAX_BUSES, newId, type BusParamKind, type MasterParamKind, type ParamMapping, type ParamTarget, type Parameter, type Project, type TrackParamKind } from "./types";
import { msg, t } from "../i18n";

export const MAX_PARAMETERS = 64;
export const MAX_MAPPINGS = 1024;
export const MAX_CURVE_POINTS = 32;

const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
export const TRACK_KINDS: TrackParamKind[] = ["trackVolume", "trackReverb", "trackChorus"];
export const MASTER_KINDS: MasterParamKind[] = ["masterVolume", "masterLowpass", "masterHighpass", "masterEcho", "tempo"];
export const BUS_KINDS: BusParamKind[] = ["busVolume", "busLowpass", "busHighpass", "busEcho"];
export const isTrackTarget = (t: ParamTarget): t is Extract<ParamTarget, { trackId: string }> => "trackId" in t;
export const isBusTarget = (t: ParamTarget): t is Extract<ParamTarget, { busId: string }> => "busId" in t;
/** Whose target it is: a track's or a bus's id, or "" for the master's. */
const ownerOf = (t: ParamTarget) => (isTrackTarget(t) ? t.trackId : isBusTarget(t) ? t.busId : "");
const sameTarget = (a: ParamTarget, b: ParamTarget) => a.kind === b.kind && ownerOf(a) === ownerOf(b);
/** A bus target's master equivalent, for how its levels read and start. */
const masterKind = (kind: ParamTarget["kind"]): ParamTarget["kind"] =>
  kind === "busVolume" ? "masterVolume" : kind === "busLowpass" ? "masterLowpass" : kind === "busHighpass" ? "masterHighpass" : kind === "busEcho" ? "masterEcho" : kind;

/** What a target is called, without its track ("Volume", "Low-pass"). */
export const KIND_LABEL: Record<ParamTarget["kind"], string> = {
  trackVolume: msg("Volume"),
  trackReverb: msg("Reverb"),
  trackChorus: msg("Chorus"),
  masterVolume: msg("Volume"),
  masterLowpass: msg("Low-pass"),
  masterHighpass: msg("High-pass"),
  masterEcho: msg("Echo"),
  busVolume: msg("Volume"),
  busLowpass: msg("Low-pass"),
  busHighpass: msg("High-pass"),
  busEcho: msg("Echo"),
  tempo: msg("Tempo"),
};

/** A tempo level (0–1) as a multiple of the song's tempo: half, through as set at 0.5, to double (as the engine does). */
export const tempoScale = (v: number) => 2 ** (2 * v - 1);

/** The tempo levels' multiples of all of a song's curves, at the parameters' values: never past half or double. */
export function drivenTempo(m: Pick<EngineMapping, "parameter" | "target" | "curve">[], values: number[]): number {
  const scale = m.filter((x) => x.target.kind === "tempo").reduce((s, x) => s * tempoScale(curveAt(x.curve, values[x.parameter] ?? 0)), 1);
  return Math.min(2, Math.max(0.5, scale));
}

/** A level on a target's curve as shown: a share for volume and sends, a cutoff for filters, a multiple for tempo. */
export function formatTargetLevel(target: ParamTarget["kind"], v: number): string {
  const kind = masterKind(target);
  if (kind === "masterLowpass") return formatCutoff(v, 1);
  if (kind === "masterHighpass") return formatCutoff(v, 0);
  if (kind === "tempo") return `${tempoScale(v).toFixed(2)}×`;
  return `${Math.round(v * 100)}%`;
}

/** A new mapping's levels at 0 and 1: volume and sends rise from none to as set; filters close from off; the echo rises to half; tempo rises from as set to about 1.3×. */
function startCurve(target: ParamTarget["kind"]) {
  const kind = masterKind(target);
  if (kind === "masterLowpass") return lineCurve(1, 0.4);
  if (kind === "masterHighpass") return lineCurve(0, 0.5);
  if (kind === "masterEcho") return lineCurve(0, 0.5);
  if (kind === "tempo") return lineCurve(0.5, 0.69);
  return lineCurve(0, 1);
}

/** A curve from `from` at 0 to `to` at 1. */
export const lineCurve = (from: number, to: number) => [
  { x: 0, y: unit(from) },
  { x: 1, y: unit(to) },
];

/** The curve at `x`: straight lines between points, flat beyond the ends (as the engine does). */
export function curveAt(curve: { x: number; y: number }[], x: number): number {
  if (!curve.length) return 1;
  const i = curve.findIndex((p) => p.x > x);
  if (i === 0) return curve[0].y;
  if (i < 0) return curve[curve.length - 1].y;
  const a = curve[i - 1];
  const b = curve[i];
  return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
}

/** Have `parameterId` move `target`. One mapping per parameter and target. */
export function addMapping(p: Project, parameterId: string, target: ParamTarget, id = newId("map")): string | null {
  const all = (p.paramMappings ??= []);
  const existing = all.find((m) => m.parameterId === parameterId && sameTarget(m.target, target));
  if (existing) return existing.id;
  if (all.length >= MAX_MAPPINGS) return null;
  all.push({ id, parameterId, target, curve: startCurve(target.kind) });
  return id;
}

/** Set a mapping's level at the parameter's 0 and 1 ends. */
export function setMappingEnds(p: Project, id: string, from: number, to: number) {
  const m = p.paramMappings?.find((x) => x.id === id);
  if (m) m.curve = lineCurve(from, to);
}

export function removeMapping(p: Project, id: string) {
  if (!p.paramMappings) return;
  p.paramMappings = p.paramMappings.filter((m) => m.id !== id);
  if (!p.paramMappings.length) delete p.paramMappings;
}

/** Mappings to a track that's gone, or of a parameter that's gone, do nothing: drop them. */
export function liveMappings(p: Project, parameters: Parameter[]): ParamMapping[] {
  const params = new Set(parameters.map((x) => x.id));
  const tracks = new Set(p.tracks.map((t) => t.id));
  const buses = new Set((p.buses ?? []).map((b) => b.id));
  return (p.paramMappings ?? []).filter((m) => params.has(m.parameterId) && (!isTrackTarget(m.target) || tracks.has(m.target.trackId)) && (!isBusTarget(m.target) || buses.has(m.target.busId)));
}

/** What the engine needs: each parameter's value now (by index), and the mappings by index. */
export function compileParameters(p: Project, parameters: Parameter[], values: Record<string, number>): { parameterValues: number[]; mappings: EngineMapping[] } {
  const index = new Map(parameters.slice(0, MAX_PARAMETERS).map((x, i) => [x.id, i]));
  const tracks = new Map(p.tracks.map((t, i) => [t.id, i]));
  const buses = new Map((p.buses ?? []).slice(0, MAX_BUSES).map((b, i) => [b.id, i + 1]));
  const mappings: EngineMapping[] = [];
  for (const m of liveMappings(p, parameters)) {
    const parameter = index.get(m.parameterId);
    if (parameter === undefined) continue;
    const t = m.target;
    if (isBusTarget(t)) {
      const bus = buses.get(t.busId);
      if (bus !== undefined) mappings.push({ parameter, target: { kind: t.kind, bus }, curve: m.curve });
      continue;
    }
    mappings.push({ parameter, target: isTrackTarget(t) ? { kind: t.kind, track: tracks.get(t.trackId)! } : { kind: t.kind }, curve: m.curve });
  }
  return { parameterValues: parameters.slice(0, MAX_PARAMETERS).map((x) => unit(values[x.id] ?? x.default)), mappings };
}

/** A parameter name not taken yet ("Intensity", then "Parameter 2"…). */
export function nextParameterName(parameters: Parameter[]): string {
  const names = new Set(parameters.map((x) => x.name));
  if (!names.has(t("Intensity"))) return t("Intensity");
  for (let i = parameters.length + 1; ; i++) if (!names.has(t("Parameter {n}", { n: i }))) return t("Parameter {n}", { n: i });
}

// ── Reading files ────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const goodId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 100;

/** The project's parameters from a file: unique ids, names, defaults in 0–1. */
export function readParameters(v: unknown): Parameter[] {
  const out: Parameter[] = [];
  const ids = new Set<string>();
  for (const x of (Array.isArray(v) ? v : []).filter(isObj)) {
    if (out.length >= MAX_PARAMETERS || !goodId(x.id) || ids.has(x.id)) continue;
    const name = (typeof x.name === "string" ? x.name : "").trim().slice(0, 40) || t("Parameter {n}", { n: out.length + 1 });
    ids.add(x.id);
    out.push({ id: x.id, name, default: unit(typeof x.default === "number" ? x.default : 0) });
  }
  return out;
}

/** A song's mappings from a file: known targets, curves of 0–1 points sorted by x. Parameters are checked once all are read. */
export function readMappings(v: unknown, trackIds: Set<string>, busIds: Set<string> = new Set()): ParamMapping[] | undefined {
  const out: ParamMapping[] = [];
  for (const x of (Array.isArray(v) ? v : []).filter(isObj)) {
    if (out.length >= MAX_MAPPINGS || !goodId(x.id) || !goodId(x.parameterId) || !isObj(x.target)) continue;
    const t = x.target;
    const kind = t.kind as ParamTarget["kind"];
    const target: ParamTarget | null = (MASTER_KINDS as string[]).includes(kind)
      ? { kind: kind as MasterParamKind }
      : (TRACK_KINDS as string[]).includes(kind) && goodId(t.trackId) && trackIds.has(t.trackId)
        ? { kind: kind as TrackParamKind, trackId: t.trackId }
        : (BUS_KINDS as string[]).includes(kind) && goodId(t.busId) && busIds.has(t.busId)
          ? { kind: kind as BusParamKind, busId: t.busId }
          : null;
    if (!target) continue;
    const curve = (Array.isArray(x.curve) ? x.curve : [])
      .filter(isObj)
      .slice(0, MAX_CURVE_POINTS)
      .map((c) => ({ x: unit(Number(c.x)), y: unit(Number(c.y)) }))
      .sort((a, b) => a.x - b.x)
      .filter((c, i, all) => i === all.length - 1 || c.x !== all[i + 1].x);
    if (curve.length) out.push({ id: x.id, parameterId: x.parameterId, target, curve });
  }
  return out.length ? out : undefined;
}
