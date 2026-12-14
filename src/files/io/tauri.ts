// Files and dialogs in the app: native dialogs and file access in Rust
// (src-tauri/src/files.rs). The UI never names a path the user didn't pick.
// File contents travel as binary frames (./frame.ts), not JSON.

import { invoke } from "@tauri-apps/api/core";
import { pack, unpack } from "./frame";
import type { FileIO, OpenedFile, Recovered, UnsavedChoice } from "./types";

const opened = async (cmd: string, args?: Record<string, unknown>) =>
  unpack<Omit<OpenedFile, "bytes">>(await invoke<ArrayBuffer>(cmd, args));

export const tauriFileIO: FileIO = {
  canSaveInPlace: true,
  openFile: (kind) => opened("open_file", { kind }),
  takeOpenedFile: () => opened("take_opened_file"),
  saveFile: (kind, path, suggestedName, bytes) => invoke<string | null>("save_file", pack({ kind, path, suggestedName }, bytes)),
  openRecent: (index) => opened("open_recent", { index }),
  clearRecent: () => invoke<void>("clear_recent"),

  askUnsaved: (name, action) => invoke<UnsavedChoice>("ask_unsaved", { name, action }),
  showMessage: (title, message, error = false) => invoke<void>("show_message", { title, message, error }),
  ask: (title, message, ok, cancel, destructive = false) => invoke<boolean>("ask", { title, message, ok, cancel, destructive }),

  setDocument: (title, dirty) => invoke<void>("set_document", { title, dirty }),
  exitApp: () => invoke<void>("exit_app"),

  writeRecovery: (name, path, bytes) => invoke<void>("write_recovery", pack({ name, path }, bytes)),
  clearRecovery: () => invoke<void>("clear_recovery"),
  takeRecovery: async () => unpack<Omit<Recovered, "bytes">>(await invoke<ArrayBuffer>("take_recovery")),
};
