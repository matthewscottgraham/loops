// Buses: up to MAX_BUSES per song. The tracks on one play through its own
// volume, filters and echo (a synth of its own in the engine), then the
// master's. Drum tracks share a channel, so they share a bus. Edits here run
// on an Immer draft.

import { MAX_BUSES, newId, type Bus, type Project } from "./types";
import { t } from "../i18n";

/** A bus name not taken yet: "Bus 1", "Bus 2"… */
export function nextBusName(p: Project): string {
  const names = new Set((p.buses ?? []).map((b) => b.name));
  for (let i = 1; ; i++) if (!names.has(t("Bus {n}", { n: i }))) return t("Bus {n}", { n: i });
}

/** Add a bus at full volume, effects at rest. Returns its id, or null when the song has MAX_BUSES. */
export function addBus(p: Project): string | null {
  const buses = (p.buses ??= []);
  if (buses.length >= MAX_BUSES) return null;
  const bus: Bus = { id: newId(), name: nextBusName(p), volume: 1 };
  buses.push(bus);
  return bus.id;
}

/** Remove a bus: its tracks go straight to the master, and what pointed at it goes. */
export function removeBus(p: Project, id: string) {
  p.buses = (p.buses ?? []).filter((b) => b.id !== id);
  if (!p.buses.length) delete p.buses;
  for (const t of p.tracks) if (t.busId === id) delete t.busId;
  if (p.paramMappings) p.paramMappings = p.paramMappings.filter((m) => !("busId" in m.target) || m.target.busId !== id);
  if (p.view?.lanes?.[id]) delete p.view.lanes[id];
}

export function renameBus(p: Project, id: string, name: string) {
  const bus = p.buses?.find((b) => b.id === id);
  const clean = name.trim().slice(0, 40);
  if (bus && clean) bus.name = clean;
}

export function setBusVolume(p: Project, id: string, volume: number) {
  const bus = p.buses?.find((b) => b.id === id);
  if (bus && Number.isFinite(volume)) bus.volume = Math.min(1, Math.max(0, volume));
}

/** Put a track on a bus (null: none). Drum tracks share a channel, so all of them move together. */
export function setTrackBus(p: Project, trackId: string, busId: string | null) {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track) return;
  const known = busId !== null && !!p.buses?.some((b) => b.id === busId);
  for (const t of track.isDrum ? p.tracks.filter((x) => x.isDrum) : [track]) {
    if (known) t.busId = busId!;
    else delete t.busId;
  }
}
