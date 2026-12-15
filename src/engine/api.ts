import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mockEngine } from "./mock";
import type { EngineStatus, JumpWhen, MetronomeSettings, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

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
  jump: (tick: number, when: JumpWhen) => invoke<void>("jump", { tick, when }),
  setParameter: (index: number, value: number, seconds?: number) => invoke<void>("set_parameter", { index, value, seconds: seconds ?? null }),
  auditionStart: (model: PlaybackModel) => invoke<void>("audition_start", { model }),
  auditionUpdate: (model: PlaybackModel) => invoke<void>("audition_update", { model }),
  auditionStop: () => invoke<void>("audition_stop"),
  previewNote: (channel: number, key: number, velocity: number, on: boolean) =>
    invoke<void>("preview_note", { channel, key, velocity, on }),
  /** Whether renderAudio works here (the browser preview has no synth). */
  canRenderAudio: true as boolean,
  /**
   * Render to a WAV file with the loaded SoundFont: `loopPass` for one pass of
   * a loop that joins up when repeated, otherwise once through with the
   * reverb tail. Null if cancelled; rejects with a message if it can't.
   */
  renderAudio: async (model: PlaybackModel, loopPass: boolean, onProgress: (done: number) => void): Promise<Uint8Array | null> => {
    const progress = new Channel<number>();
    progress.onmessage = onProgress;
    const bytes = new Uint8Array(await invoke<ArrayBuffer>("render_audio", { model, loopPass, progress }));
    return bytes.length ? bytes : null;
  },
  cancelRender: () => invoke<void>("cancel_render"),
  /** The metronome as it was left. */
  metronome: () => invoke<MetronomeSettings>("metronome"),
  /** Change the metronome now and remember it; resolves to the settings as applied. */
  setMetronome: (settings: MetronomeSettings) => invoke<MetronomeSettings>("set_metronome", { settings }),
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

/** Tick the chosen appearance in the native Crusty Loops → Appearance menu. No-op outside Tauri. */
export async function syncAppearanceMenu(appearance: "system" | "light" | "dark"): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("set_appearance_menu", { appearance }).catch(() => {});
}
