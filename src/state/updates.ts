// Update notices: a quiet check at launch and once a day, Crusty Loops → Check for
// Updates… on demand, and the install (after unsaved changes are settled,
// as for Quit). UpdateNotice.tsx shows the state.

import { create } from "zustand";
import { updates as defaultUpdates, type UpdateInfo, type Updates } from "../updates/api";
import { t } from "../i18n";

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "latest"; version: string }
  | { kind: "downloading"; info: UpdateInfo; fraction: number | null }
  | { kind: "installing"; info: UpdateInfo }
  | { kind: "error"; message: string; info: UpdateInfo | null };

interface UpdateState {
  status: UpdateStatus;
  /** Versions put off with Later: not offered again until asked for or the app restarts. */
  later: string[];
}

export const useUpdates = create<UpdateState>()(() => ({ status: { kind: "idle" }, later: [] }));

/** Delay before the launch check, so it doesn't compete with start-up. */
const FIRST_CHECK_MS = 5_000;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const set = (status: UpdateStatus) => useUpdates.setState({ status });
const busy = () => ["checking", "downloading", "installing"].includes(useUpdates.getState().status.kind);

/**
 * Look for a newer version. A `manual` check (from the menu) always reports
 * back, even "up to date" or an error; the automatic one only speaks up when
 * there's an update the user hasn't put off.
 */
export async function checkForUpdates(manual: boolean, api: Updates = defaultUpdates): Promise<void> {
  if (!api.canUpdate || busy()) return;
  if (manual) set({ kind: "checking" });
  try {
    const info = await api.check();
    if (info && (manual || !useUpdates.getState().later.includes(info.version))) set({ kind: "available", info });
    else if (manual) set({ kind: "latest", version: await api.currentVersion() });
  } catch (e) {
    if (manual) set({ kind: "error", message: t("Couldn't check for updates: {message}", { message: message(e) }), info: null });
    else if (useUpdates.getState().status.kind === "checking") set({ kind: "idle" });
  }
}

/**
 * Install the offered update: settle unsaved changes first (`settle` returns
 * false if the user cancels), then download, install and restart.
 */
export async function installUpdate(settle: () => Promise<boolean>, api: Updates = defaultUpdates): Promise<void> {
  const { status } = useUpdates.getState();
  const info = status.kind === "available" || status.kind === "error" ? status.info : null;
  if (!info || busy()) return;
  if (!(await settle())) return;
  set({ kind: "downloading", info, fraction: null });
  try {
    await api.install((p) => {
      if (p.kind === "installing") set({ kind: "installing", info });
      else set({ kind: "downloading", info, fraction: p.total ? Math.min(1, p.downloaded / p.total) : null });
    });
  } catch (e) {
    set({ kind: "error", message: t("Couldn't install Crusty Loops {version}: {message}", { version: info.version, message: message(e) }), info });
  }
}

/** Close the notice. Putting off an offered update hides it until the next launch or a manual check. */
export function dismissUpdate(): void {
  const { status, later } = useUpdates.getState();
  if (busy()) return;
  const version = status.kind === "available" ? status.info.version : null;
  useUpdates.setState({ status: { kind: "idle" }, later: version && !later.includes(version) ? [...later, version] : later });
}

/** Check shortly after launch and then daily. Called from startApp(); returns a function that stops it. */
export function initUpdates(api: Updates = defaultUpdates): () => void {
  if (!api.canUpdate || import.meta.env.DEV) return () => {};
  const first = setTimeout(() => void checkForUpdates(false, api), FIRST_CHECK_MS);
  const daily = setInterval(() => void checkForUpdates(false, api), CHECK_EVERY_MS);
  return () => {
    clearTimeout(first);
    clearInterval(daily);
  };
}
