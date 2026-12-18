// Switching the synth's SoundFont (remembered by the app between runs).

import { engine } from "../engine/api";
import { fileIO } from "../files/io";
import { useTransport } from "./transport";
import { t } from "../i18n";

async function refresh() {
  const status = await engine.status();
  useTransport.setState({ status });
  if (status.state === "ready") useTransport.setState({ presets: await engine.presets() });
}

async function run(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (e) {
    await fileIO.showMessage(t("Couldn't load that SoundFont"), e instanceof Error ? e.message : String(e), true);
  }
  await refresh();
}

export const soundfontCommands = {
  choose: () => run(() => engine.chooseSoundfont()),
  useBundled: () => run(() => engine.useBundledSoundfont()),
};
