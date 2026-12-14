// Parameters: named 0–1 values a game sets (Intensity, Danger…), shared by
// every song, and per song what they move (a track's volume, the master
// volume) along a curve. The engine glides them and applies the curves;
// here are the song edits and what's sent to the engine.

import type { EngineMapping } from "../engine/types";
import { newId, type ParamMapping, type ParamTarget, type Parameter, type Project } from "./types";

export const MAX_PARAMETERS = 64;
export const MAX_MAPPINGS = 1024;
export const MAX_CURVE_POINTS = 32;

const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const sameTarget = (a: ParamTarget, b: ParamTarget) => a.kind === b.kind && (a.kind !== "trackVolume" || b.kind !== "trackVolume" || a.trackId === b.trackId);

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

/** Have `parameterId` move `target`, rising from silent to as mixed. One mapping per parameter and target. */
export function addMapping(p: Project, parameterId: string, target: ParamTarget, id = newId("map")): string | null {
  const all = (p.paramMappings ??= []);
  const existing = all.find((m) => m.parameterId === parameterId && sameTarget(m.target, target));
  if (existing) return existing.id;
  if (all.length >= MAX_MAPPINGS) return null;
  all.push({ id, parameterId, target, curve: lineCurve(0, 1) });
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
  return (p.paramMappings ?? []).filter((m) => params.has(m.parameterId) && (m.target.kind !== "trackVolume" || tracks.has(m.target.trackId)));
}

/** What the engine needs: each parameter's value now (by index), and the mappings by index. */
export function compileParameters(p: Project, parameters: Parameter[], values: Record<string, number>): { parameterValues: number[]; mappings: EngineMapping[] } {
  const index = new Map(parameters.slice(0, MAX_PARAMETERS).map((x, i) => [x.id, i]));
  const tracks = new Map(p.tracks.map((t, i) => [t.id, i]));
  const mappings: EngineMapping[] = [];
  for (const m of liveMappings(p, parameters)) {
    const parameter = index.get(m.parameterId);
    if (parameter === undefined) continue;
    if (m.target.kind === "masterVolume") mappings.push({ parameter, target: { kind: "masterVolume" }, curve: m.curve });
    else mappings.push({ parameter, target: { kind: "trackVolume", track: tracks.get(m.target.trackId)! }, curve: m.curve });
  }
  return { parameterValues: parameters.slice(0, MAX_PARAMETERS).map((x) => unit(values[x.id] ?? x.default)), mappings };
}

/** A parameter name not taken yet ("Intensity", then "Parameter 2"…). */
export function nextParameterName(parameters: Parameter[]): string {
  const names = new Set(parameters.map((x) => x.name));
  if (!names.has("Intensity")) return "Intensity";
  for (let i = parameters.length + 1; ; i++) if (!names.has(`Parameter ${i}`)) return `Parameter ${i}`;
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
    const name = (typeof x.name === "string" ? x.name : "").trim().slice(0, 40) || `Parameter ${out.length + 1}`;
    ids.add(x.id);
    out.push({ id: x.id, name, default: unit(typeof x.default === "number" ? x.default : 0) });
  }
  return out;
}

/** A song's mappings from a file: known targets, curves of 0–1 points sorted by x. Parameters are checked once all are read. */
export function readMappings(v: unknown, trackIds: Set<string>): ParamMapping[] | undefined {
  const out: ParamMapping[] = [];
  for (const x of (Array.isArray(v) ? v : []).filter(isObj)) {
    if (out.length >= MAX_MAPPINGS || !goodId(x.id) || !goodId(x.parameterId) || !isObj(x.target)) continue;
    const t = x.target;
    const target: ParamTarget | null = t.kind === "masterVolume" ? { kind: "masterVolume" } : t.kind === "trackVolume" && goodId(t.trackId) && trackIds.has(t.trackId) ? { kind: "trackVolume", trackId: t.trackId } : null;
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
