import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mockEngine } from "./mock";
import type { EngineStatus, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

const tauriEngine = {
  status: () => invoke<EngineStatus>("engine_status"),
  setPlaybackModel: (model: PlaybackModel) => invoke<void>("set_playback_model", { model }),
  setMixer: (mixer: MixerModel) => invoke<void>("set_mixer", { mixer }),
  presets: () => invoke<PresetInfo[]>("soundfont_presets"),
  play: () => invoke<void>("play"),
  stop: () => invoke<void>("stop"),
  seek: (tick: number) => invoke<void>("seek", { tick }),
  onTransport: (cb: (e: TransportEvent) => void): Promise<() => void> =>
    listen<TransportEvent>("transport", (e) => cb(e.payload)),
};

/** The audio engine; a silent mock when running outside Tauri (browser preview). */
export const engine: typeof tauriEngine = isTauri() ? tauriEngine : mockEngine;

/** Native menu commands (Undo/Redo). No-op outside Tauri. */
export function onMenu(cb: (id: string) => void) {
  if (isTauri()) listen<string>("menu", (e) => cb(e.payload));
}
