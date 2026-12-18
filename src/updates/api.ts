// App updates for wherever the UI is running: the desktop app checks GitHub
// releases through the Rust side (src-tauri/src/updates.rs); the browser
// preview, iPhone and iPad have none (the App Store updates the iOS app).

import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { shareInsteadOfSave } from "../files/io";
import { t } from "../i18n";

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
}

export type UpdateProgress = { kind: "downloading"; downloaded: number; total: number | null } | { kind: "installing" };

export interface Updates {
  /** Whether this build can update itself. */
  canUpdate: boolean;
  /** The version running now. */
  currentVersion(): Promise<string>;
  /** A newer version, or null when this one is the latest. Rejects with a message if the check fails. */
  check(): Promise<UpdateInfo | null>;
  /** Download, verify and install the update the last check found, then restart. Only resolves if it couldn't. */
  install(onProgress: (p: UpdateProgress) => void): Promise<void>;
}

const tauriUpdates: Updates = {
  canUpdate: true,
  currentVersion: getVersion,
  check: () => invoke<UpdateInfo | null>("check_update"),
  install: (onProgress) => {
    const progress = new Channel<UpdateProgress>();
    progress.onmessage = onProgress;
    return invoke<void>("install_update", { progress });
  },
};

const noUpdates: Updates = {
  canUpdate: false,
  currentVersion: async () => "",
  check: async () => null,
  install: async () => {
    throw new Error(t("This version can't update itself."));
  },
};

export const updates: Updates = isTauri() && !shareInsteadOfSave ? tauriUpdates : noUpdates;
