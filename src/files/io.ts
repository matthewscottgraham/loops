// File dialogs and I/O: native (Rust) in the app, plain browser equivalents
// in the browser preview.

import { invoke, isTauri } from "@tauri-apps/api/core";

export type FileKind = "project" | "midi" | "tuxguitar";

export interface OpenedFile {
  /** Null in the browser preview, which can't write back to a file. */
  path: string | null;
  /** File name without extension. */
  name: string;
  bytes: Uint8Array;
}

const ACCEPT: Record<FileKind, string> = { project: ".loops,.17t", midi: ".mid,.midi", tuxguitar: ".tg" };

export async function openFile(kind: FileKind): Promise<OpenedFile | null> {
  if (isTauri()) {
    const f = await invoke<{ path: string; name: string; bytes: number[] } | null>("open_file", { kind });
    return f && { path: f.path, name: f.name, bytes: Uint8Array.from(f.bytes) };
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ACCEPT[kind];
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      resolve({ path: null, name: file.name.replace(/\.[^.]+$/, ""), bytes: new Uint8Array(await file.arrayBuffer()) });
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** The next file opened from Finder (Tauri only). */
export async function takeOpenedFile(): Promise<OpenedFile | null> {
  if (!isTauri()) return null;
  const f = await invoke<{ path: string; name: string; bytes: number[] } | null>("take_opened_file");
  return f && { path: f.path, name: f.name, bytes: Uint8Array.from(f.bytes) };
}

/** Save to `path` if known, otherwise ask where. Returns the path, or null if cancelled. */
export async function saveFile(kind: FileKind, path: string | null, suggestedName: string, bytes: Uint8Array): Promise<string | null> {
  if (isTauri()) {
    return invoke<string | null>("save_file", { kind, path, suggestedName, bytes: Array.from(bytes) });
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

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

const MIME: Record<FileKind, string> = { project: "application/json", midi: "audio/midi", tuxguitar: "application/octet-stream" };

/**
 * Hand a file to the system share sheet. Call it straight from a tap: iOS only
 * opens the sheet in response to one. Returns false if the sheet was closed
 * without sharing.
 */
export async function shareFile(kind: FileKind, fileName: string, bytes: Uint8Array): Promise<boolean> {
  const file = new File([bytes as BlobPart], fileName, { type: MIME[kind] });
  if (!navigator.canShare?.({ files: [file] })) {
    await showMessage("Can't share", "This device can't share files from Loops.", true);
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
  else await saveFile(kind, null, fileName, bytes);
}

export type UnsavedChoice = "save" | "discard" | "cancel";

export async function askUnsaved(name: string, action: string): Promise<UnsavedChoice> {
  if (isTauri()) return invoke<UnsavedChoice>("ask_unsaved", { name, action });
  return window.confirm(`“${name}” has unsaved changes. Discard them and ${action}?`) ? "discard" : "cancel";
}

export async function showMessage(title: string, message: string, error = false) {
  if (isTauri()) return invoke<void>("show_message", { title, message, error });
  window.alert(`${title}\n\n${message}`);
}

export async function setDocument(title: string, dirty: boolean) {
  if (isTauri()) return invoke<void>("set_document", { title, dirty });
  document.title = title;
}

export async function exitApp() {
  if (isTauri()) return invoke<void>("exit_app");
}

/** Open the `index`th entry of File → Open Recent (Tauri only). */
export async function openRecent(index: number): Promise<OpenedFile | null> {
  if (!isTauri()) return null;
  const f = await invoke<{ path: string; name: string; bytes: number[] } | null>("open_recent", { index });
  return f && { path: f.path, name: f.name, bytes: Uint8Array.from(f.bytes) };
}

export async function clearRecent() {
  if (isTauri()) return invoke<void>("clear_recent");
}

/** A two-button question; true for `ok`. */
export async function ask(title: string, message: string, ok: string, cancel: string): Promise<boolean> {
  if (isTauri()) return invoke<boolean>("ask", { title, message, ok, cancel });
  return window.confirm(`${title}\n\n${message}`);
}

// ── Crash recovery: a copy of the unsaved project, kept until it's saved or discarded ──

export interface Recovered {
  name: string;
  /** The project's file, if it had one. */
  path: string | null;
  /** When the copy was made (ms since 1970). */
  savedAt: number;
  bytes: Uint8Array;
}

const RECOVERY_KEY = "loops-recovery";

export async function writeRecovery(name: string, path: string | null, bytes: Uint8Array) {
  if (isTauri()) return invoke<void>("write_recovery", { name, path, bytes: Array.from(bytes) });
  try {
    localStorage.setItem(RECOVERY_KEY, JSON.stringify({ name, path: null, savedAt: Date.now(), text: new TextDecoder().decode(bytes) }));
  } catch {
    // Storage full or unavailable: the preview just won't recover.
  }
}

export async function clearRecovery() {
  if (isTauri()) return invoke<void>("clear_recovery");
  localStorage.removeItem(RECOVERY_KEY);
}

export async function takeRecovery(): Promise<Recovered | null> {
  if (isTauri()) {
    const r = await invoke<{ name: string; path: string | null; savedAt: number; bytes: number[] } | null>("take_recovery");
    return r && { ...r, bytes: Uint8Array.from(r.bytes) };
  }
  try {
    const r = JSON.parse(localStorage.getItem(RECOVERY_KEY) ?? "null");
    return r && { name: r.name, path: null, savedAt: r.savedAt, bytes: new TextEncoder().encode(r.text) };
  } catch {
    return null;
  }
}
