// Files and dialogs in the app: native dialogs and file access in Rust
// (src-tauri/src/files.rs). The UI never names a path the user didn't pick.

import { invoke } from "@tauri-apps/api/core";
import type { FileIO, OpenedFile, Recovered, UnsavedChoice } from "./types";

/** Bytes cross the bridge as JSON number arrays. */
type Wire<T> = Omit<T, "bytes"> & { bytes: number[] };
const fromWire = <T extends { bytes: Uint8Array }>(w: Wire<T> | null): T | null => w && ({ ...w, bytes: Uint8Array.from(w.bytes) } as T);
const opened = async (cmd: string, args?: Record<string, unknown>) => fromWire<OpenedFile>(await invoke<Wire<OpenedFile> | null>(cmd, args));

export const tauriFileIO: FileIO = {
  canSaveInPlace: true,
  openFile: (kind) => opened("open_file", { kind }),
  takeOpenedFile: () => opened("take_opened_file"),
  saveFile: (kind, path, suggestedName, bytes) => invoke<string | null>("save_file", { kind, path, suggestedName, bytes: Array.from(bytes) }),
  openRecent: (index) => opened("open_recent", { index }),
  clearRecent: () => invoke<void>("clear_recent"),

  askUnsaved: (name, action) => invoke<UnsavedChoice>("ask_unsaved", { name, action }),
  showMessage: (title, message, error = false) => invoke<void>("show_message", { title, message, error }),
  ask: (title, message, ok, cancel) => invoke<boolean>("ask", { title, message, ok, cancel }),

  setDocument: (title, dirty) => invoke<void>("set_document", { title, dirty }),
  exitApp: () => invoke<void>("exit_app"),

  writeRecovery: (name, path, bytes) => invoke<void>("write_recovery", { name, path, bytes: Array.from(bytes) }),
  clearRecovery: () => invoke<void>("clear_recovery"),
  takeRecovery: async () => fromWire<Recovered>(await invoke<Wire<Recovered> | null>("take_recovery")),
};
