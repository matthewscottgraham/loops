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
