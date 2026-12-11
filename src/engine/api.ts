import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mockEngine } from "./mock";
import type { EngineStatus, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

const tauriEngine = {
  status: () => invoke<EngineStatus>("engine_status"),
  setPlaybackModel: (model: PlaybackModel) => invoke<void>("set_playback_model", { model }),
  setMixer: (mixer: MixerModel) => invoke<void>("set_mixer", { mixer }),
  presets: () => invoke<PresetInfo[]>("soundfont_presets"),
  /** Pick and load a .sf2; false if cancelled. Rejects with a message if it can't be used. */
  chooseSoundfont: () => invoke<boolean>("choose_soundfont"),
  useBundledSoundfont: () => invoke<void>("use_bundled_soundfont"),
  play: () => invoke<void>("play"),
  stop: () => invoke<void>("stop"),
  seek: (tick: number) => invoke<void>("seek", { tick }),
  auditionStart: (model: PlaybackModel) => invoke<void>("audition_start", { model }),
  auditionUpdate: (model: PlaybackModel) => invoke<void>("audition_update", { model }),
  auditionStop: () => invoke<void>("audition_stop"),
  previewNote: (channel: number, key: number, velocity: number, on: boolean) =>
    invoke<void>("preview_note", { channel, key, velocity, on }),
  onTransport: (cb: (e: TransportEvent) => void): Promise<() => void> =>
    listen<TransportEvent>("transport", (e) => cb(e.payload)),
};

/** The audio engine; a silent mock when running outside Tauri (browser preview). */
export const engine: typeof tauriEngine = isTauri() ? tauriEngine : mockEngine;

/** Native menu commands. Returns a function that stops listening. No-op outside Tauri. */
export function onMenu(cb: (id: string) => void): () => void {
  if (!isTauri()) return () => {};
  const unlisten = listen<string>("menu", (e) => cb(e.payload));
  return () => void unlisten.then((stop) => stop());
}
