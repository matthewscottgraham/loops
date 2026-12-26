// File dialogs and I/O: native (Rust) in the app, plain browser equivalents
// in the browser preview. Use `fileIO`; sharing and exports are built on it.

import { isTauri } from "@tauri-apps/api/core";
import { browserFileIO } from "./browser";
import { withInAppQuestions } from "./inAppQuestions";
import { tauriFileIO } from "./tauri";
import type { FileIO, FileKind } from "./types";
import { t } from "../../i18n";

export { ChangedOutsideError } from "./types";
export type { FileIO, FileKind, OpenedFile, Recovered, RecentProject, UnsavedChoice, UnsavedQuestion } from "./types";

/**
 * iPhone and iPad (in the app or Safari), plus phone/tablet browsers: there is
 * no Finder to save into, so exports go through the share sheet instead
 * (AirDrop to a Mac, Files, Mail…). iPadOS reports itself as a Mac, hence the
 * touch check; the Mac app has no touch points.
 */
export const shareInsteadOfSave =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ||
  (!isTauri() && window.matchMedia("(pointer: coarse)").matches);

/**
 * Files and dialogs for wherever the UI is running. On iPhone and iPad the
 * questions are asked in the page (inAppQuestions.ts).
 */
const native: FileIO = isTauri() ? tauriFileIO : browserFileIO;
export const fileIO: FileIO = shareInsteadOfSave ? withInAppQuestions(native) : native;

const MIME: Record<FileKind, string> = { project: "application/json", projectCopy: "application/json", midi: "audio/midi", audio: "audio/wav", bank: "application/octet-stream" };

/**
 * Hand a file to the system share sheet. Call it straight from a tap: iOS only
 * opens the sheet in response to one. Returns false if the sheet was closed
 * without sharing.
 */
export async function shareFile(kind: FileKind, fileName: string, bytes: Uint8Array): Promise<boolean> {
  const file = new File([bytes as BlobPart], fileName, { type: MIME[kind] });
  if (!navigator.canShare?.({ files: [file] })) {
    await fileIO.showMessage(t("Can't share"), t("This device can't share files from Crusty Loops."), true);
    return false;
  }
  try {
    await navigator.share({ files: [file] });
    return true;
  } catch (e) {
    // Closing the sheet rejects with AbortError: not a failure.
    if (e instanceof DOMException && e.name === "AbortError") return false;
    throw e;
  }
}

/** Write an export: the share sheet on iPhone/iPad, a save dialog elsewhere. */
export async function exportFile(kind: FileKind, fileName: string, bytes: Uint8Array): Promise<void> {
  if (shareInsteadOfSave) await shareFile(kind, fileName, bytes);
  else await fileIO.saveFile(kind, null, fileName, bytes);
}
