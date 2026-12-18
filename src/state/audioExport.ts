// Exporting audio and banks: render with the engine (which takes a few seconds, so its
// progress is shown), then save the file, or on iPhone/iPad offer it to the
// share sheet, which only opens from a fresh tap.

import { create } from "zustand";
import { engine } from "../engine/api";
import type { BankContent, PlaybackModel } from "../engine/types";
import { exportFile, fileIO, shareFile, shareInsteadOfSave } from "../files/io";
import { t } from "../i18n";

export type AudioExportState =
  | { phase: "idle" }
  | { phase: "rendering"; title: string; progress: number; cancelling: boolean }
  /** Made, waiting for a tap on Share (iPhone/iPad). */
  | { phase: "ready"; kind: "audio" | "bank"; fileName: string; bytes: Uint8Array };

export const useAudioExport = create<AudioExportState>()(() => ({ phase: "idle" }));

const idle = () => useAudioExport.setState({ phase: "idle" }, true);

export interface AudioJob {
  model: PlaybackModel;
  /** One pass of a loop that joins up when repeated, rather than once through with the reverb tail. */
  loopPass: boolean;
  /** Shown while rendering, e.g. "Exporting the song". */
  title: string;
  fileName: string;
}

/** Render `job` and save it (or, on iPhone/iPad, wait for a tap to share it). */
export async function renderAndExport(job: AudioJob): Promise<void> {
  useAudioExport.setState({ phase: "rendering", title: job.title, progress: 0, cancelling: false }, true);
  let bytes: Uint8Array | null;
  try {
    bytes = await engine.renderAudio(job.model, job.loopPass, (progress) => {
      const s = useAudioExport.getState();
      if (s.phase === "rendering") useAudioExport.setState({ ...s, progress }, true);
    });
  } catch (e) {
    idle();
    await fileIO.showMessage(t("Can't export audio"), e instanceof Error ? e.message : String(e), true);
    return;
  }
  if (!bytes) return idle(); // cancelled
  idle();
  await saveOrShare("audio", job.fileName, bytes);
}

/** Save it, or on iPhone/iPad wait for a tap to share it. */
async function saveOrShare(kind: "audio" | "bank", fileName: string, bytes: Uint8Array) {
  if (shareInsteadOfSave) useAudioExport.setState({ phase: "ready", kind, fileName, bytes }, true);
  else await exportFile(kind, fileName, bytes);
}

/** Make a bank for games and save or share it. */
export async function makeAndExportBank(content: BankContent, fileName: string): Promise<void> {
  let bytes: Uint8Array;
  try {
    bytes = await engine.exportBank(content);
  } catch (e) {
    await fileIO.showMessage(t("Can't export the bank"), e instanceof Error ? e.message : String(e), true);
    return;
  }
  await saveOrShare("bank", fileName, bytes);
}

/** Stop the render under way; renderAndExport then returns without saving. */
export function cancelAudioExport() {
  const s = useAudioExport.getState();
  if (s.phase === "rendering" && !s.cancelling) {
    useAudioExport.setState({ ...s, cancelling: true }, true);
    void engine.cancelRender();
  }
}

/** Open the share sheet with the rendered file (call from a tap). Closes once it's shared. */
export async function shareRenderedAudio() {
  const s = useAudioExport.getState();
  if (s.phase !== "ready") return;
  try {
    if (await shareFile(s.kind, s.fileName, s.bytes)) idle();
  } catch (e) {
    await fileIO.showMessage(t("Can't share"), e instanceof Error ? e.message : String(e), true);
  }
}

/** Drop the rendered file without sharing it. */
export const discardRenderedAudio = idle;
