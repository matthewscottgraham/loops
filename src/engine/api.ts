import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mockEngine } from "./mock";
import type { BankContent, EngineStatus, JumpWhen, MetronomeSettings, MixerModel, PlaybackModel, PresetInfo, TransportEvent } from "./types";

const tauriEngine = {
  status: () => invoke<EngineStatus>("engine_status"),
  /**
   * Load a song, or update it. `song` numbers this load of it: the same
   * number updates it, a higher one replaces what's loaded, and updates to a
   * song that has made way for another are ignored.
   */
  setPlaybackModel: (model: PlaybackModel, song: number) => invoke<void>("set_playback_model", { model, song }),
  setMixer: (mixer: MixerModel, song: number) => invoke<void>("set_mixer", { mixer, song }),
  /** Start a song (under a new number) from `tick` when asked, crossing over from the one playing in `fade` seconds (0: a cut). */
  playSong: (model: PlaybackModel, song: number, tick: number, when: JumpWhen, fade: number) => invoke<void>("play_song", { model, song, tick, when, fade }),
  presets: () => invoke<PresetInfo[]>("soundfont_presets"),
  /** Pick and load a .sf2; false if cancelled. Rejects with a message if it can't be used. */
  chooseSoundfont: () => invoke<boolean>("choose_soundfont"),
  useBundledSoundfont: () => invoke<void>("use_bundled_soundfont"),
  play: () => invoke<void>("play"),
  /**
   * Play a song once over the music, its tick `hit` landing on the next `when`
   * point it can reach. The music goes to `duckTo` (0–1) of its level
   * meanwhile. It follows the music's tempo unless `ownTempo`.
   */
  playStinger: (model: PlaybackModel, hit: number, when: JumpWhen, duckTo: number, ownTempo: boolean) => invoke<void>("play_stinger", { model, hit, when, duckTo, ownTempo }),
  /** Stop, after fading out over `fade` seconds if given. */
  stop: (fade?: number) => invoke<void>("stop", { fade: fade ?? null }),
  seek: (tick: number) => invoke<void>("seek", { tick }),
  jump: (tick: number, when: JumpWhen) => invoke<void>("jump", { tick, when }),
  setParameter: (index: number, value: number, seconds?: number) => invoke<void>("set_parameter", { index, value, seconds: seconds ?? null }),
  auditionStart: (model: PlaybackModel) => invoke<void>("audition_start", { model }),
  auditionUpdate: (model: PlaybackModel) => invoke<void>("audition_update", { model }),
  auditionStop: () => invoke<void>("audition_stop"),
  previewNote: (channel: number, key: number, velocity: number, on: boolean) =>
    invoke<void>("preview_note", { channel, key, velocity, on }),
  /** Whether renderAudio and exportBank work here (the browser preview has no synth). */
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
  /** Make a bank for games, with the sounds its songs use. Rejects with a message if it can't. */
  exportBank: async (content: BankContent): Promise<Uint8Array> => new Uint8Array(await invoke<ArrayBuffer>("export_bank", { content })),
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

/** Rebuild the native menus in `language` ("en" or "es"), then tick the appearance again. No-op outside Tauri. */
export async function syncLanguageMenu(language: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("set_language", { language }).catch(() => {});
}

/** Tick the chosen appearance in the native Crusty Loops → Appearance menu. No-op outside Tauri. */
export async function syncAppearanceMenu(appearance: "system" | "light" | "dark"): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("set_appearance_menu", { appearance }).catch(() => {});
}
