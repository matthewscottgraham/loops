// Files and dialogs in the browser preview (vite dev server): a file input to
// open, a download to save, window.confirm/alert for questions, and
// localStorage for crash recovery. There are no paths to save back to.

import type { FileIO, FileKind } from "./types";
import { t } from "../../i18n";

const ACCEPT: Record<FileKind, string> = { project: ".loops,.17t", projectCopy: ".loops", midi: ".mid,.midi", audio: ".wav", bank: ".loopsbank" };
const RECOVERY_KEY = "loops-recovery";

export const browserFileIO: FileIO = {
  canSaveInPlace: false,
  makesPackages: false,
  openFile: (kind) =>
    new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ACCEPT[kind];
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return resolve(null);
        resolve({ path: null, version: null, name: file.name.replace(/\.[^.]+$/, ""), bytes: new Uint8Array(await file.arrayBuffer()) });
      };
      input.oncancel = () => resolve(null);
      input.click();
    }),
  takeOpenedFile: async () => null,
  saveFile: async (_kind, _path, suggestedName, bytes) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const a = document.createElement("a");
    a.href = url;
    a.download = suggestedName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return null;
  },
  savePackage: async () => {
    throw new Error(t("The browser preview can't save packages."));
  },
  readIfChanged: async () => null,
  openRecent: async () => null,
  listRecent: async () => [],
  forgetRecent: async () => {},
  clearRecent: async () => {},

  askUnsaved: async (q) => (window.confirm(`${q.title}\n\n${q.message}`) ? "discard" : "cancel"),
  showMessage: async (title, message) => window.alert(`${title}\n\n${message}`),
  ask: async (title, message) => window.confirm(`${title}\n\n${message}`),

  setDocument: async (title) => {
    document.title = title;
  },
  exitApp: async () => {},

  writeRecovery: async (name, _path, _version, bytes) => {
    try {
      localStorage.setItem(RECOVERY_KEY, JSON.stringify({ name, path: null, savedAt: Date.now(), text: new TextDecoder().decode(bytes) }));
    } catch {
      // Storage full or unavailable: the preview just won't recover.
    }
  },
  clearRecovery: async () => localStorage.removeItem(RECOVERY_KEY),
  takeRecovery: async () => {
    try {
      const r = JSON.parse(localStorage.getItem(RECOVERY_KEY) ?? "null");
      return r && { name: r.name, path: null, version: null, savedAt: r.savedAt, bytes: new TextEncoder().encode(r.text) };
    } catch {
      return null;
    }
  },
};
