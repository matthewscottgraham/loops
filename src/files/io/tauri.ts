// Files and dialogs in the app: native dialogs and file access in Rust
// (src-tauri/src/files.rs). The UI never names a path the user didn't pick.
// File contents travel as binary frames (./frame.ts), not JSON.

import { invoke } from "@tauri-apps/api/core";
import { pack, unpack } from "./frame";
import { ChangedOutsideError, type FileIO, type OpenedFile, type RecentProject, type Recovered, type SavedFile, type UnsavedChoice } from "./types";

const opened = async (cmd: string, args?: Record<string, unknown>) =>
  unpack<Omit<OpenedFile, "bytes">>(await invoke<ArrayBuffer>(cmd, args));

type SaveResult = ({ status: "saved" } & SavedFile) | { status: "changed" };
function settled(result: SaveResult | null): SavedFile | null {
  if (result?.status === "changed") throw new ChangedOutsideError();
  return result;
}

export const tauriFileIO: FileIO = {
  canSaveInPlace: true,
  makesPackages: /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints <= 1, // iPads say Macintosh too
  openFile: (kind) => opened("open_file", { kind }),
  takeOpenedFile: () => opened("take_opened_file"),
  saveFile: async (kind, path, suggestedName, bytes, replaces = null) =>
    settled(await invoke<SaveResult | null>("save_file", pack({ kind, path, suggestedName, replaces }, bytes))),
  savePackage: async (path, suggestedName, files, replaces = null) =>
    settled(await invoke<SaveResult | null>("save_package", pack({ path, suggestedName, replaces }, new TextEncoder().encode(JSON.stringify(files))))),
  readIfChanged: (path, known) => opened("read_if_changed", { path, known }),
  openRecent: (index) => opened("open_recent", { index }),
  listRecent: () => invoke<RecentProject[]>("list_recent"),
  forgetRecent: (index) => invoke<void>("forget_recent", { index }),
  clearRecent: () => invoke<void>("clear_recent"),

  askUnsaved: (q) => invoke<UnsavedChoice>("ask_unsaved", { ...q }),
  showMessage: (title, message, error = false) => invoke<void>("show_message", { title, message, error }),
  ask: (title, message, ok, cancel, destructive = false) => invoke<boolean>("ask", { title, message, ok, cancel, destructive }),

  setDocument: (title, dirty) => invoke<void>("set_document", { title, dirty }),
  exitApp: () => invoke<void>("exit_app"),

  writeRecovery: (name, path, version, bytes) => invoke<void>("write_recovery", pack({ name, path, version }, bytes)),
  clearRecovery: () => invoke<void>("clear_recovery"),
  takeRecovery: async () => unpack<Omit<Recovered, "bytes">>(await invoke<ArrayBuffer>("take_recovery")),
};
