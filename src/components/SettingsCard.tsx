// Settings: the app's own choices, in one place (Crusty Loops → Settings…, or
// the button at the end of the top bar). They belong to the app, not the
// project, so nothing here is an undo step.

import { useEffect, useRef, useState } from "react";
import { LANGUAGE_SETTINGS, msg, setLanguage, t, useLanguage, type LanguageSetting } from "../i18n";
import { APPEARANCES, currentAppearance, setAppearance, type Appearance } from "../theme/applyTheme";
import { soundfontCommands } from "../state/soundfont";
import { useTransport } from "../state/transport";
import { checkForUpdates } from "../state/updates";
import { updates } from "../updates/api";
import { useView } from "../state/view";
import { openAcknowledgements } from "./Acknowledgements";
import { MetronomeOptions } from "./transport/MetronomeControl";
import { useEscapeToClose } from "./useEscapeToClose";

export const toggleSettings = () => useView.setState((s) => ({ settingsOpen: !s.settingsOpen, helpOpen: false, shortcutsOpen: false }));
const close = () => useView.setState({ settingsOpen: false });

const APPEARANCE_LABELS: Record<Appearance, string> = { system: msg("System"), light: msg("Light"), dark: msg("Dark") };
/** Each language by its own name, so anyone can find theirs. */
const LANGUAGE_LABELS: Record<LanguageSetting, string> = { system: msg("System"), en: "English", es: "Español" };

export function SettingsCard() {
  const [appearance, setShown] = useState(currentAppearance);
  const status = useTransport((s) => s.status);
  const language = useLanguage((s) => s.setting);
  const done = useRef<HTMLButtonElement>(null);
  useEscapeToClose(close);
  useEffect(() => done.current?.focus(), []);

  const choose = (a: Appearance) => {
    setAppearance(a);
    setShown(a);
  };

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="card settings-card" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header>
          <h2 id="settings-title">{t("Settings")}</h2>
          <button ref={done} onClick={close} title={t("Close (Esc)")}>
            {t("Done")}
          </button>
        </header>

        <section aria-labelledby="settings-appearance">
          <h3 id="settings-appearance">{t("Appearance")}</h3>
          <div className="segmented full" role="group" aria-labelledby="settings-appearance">
            {APPEARANCES.map((a) => (
              <button key={a} className={appearance === a ? "on" : ""} aria-pressed={appearance === a} onClick={() => choose(a)}>
                {t(APPEARANCE_LABELS[a])}
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="settings-language">
          <h3 id="settings-language">{t("Language")}</h3>
          <div className="segmented full" role="group" aria-labelledby="settings-language">
            {LANGUAGE_SETTINGS.map((l) => (
              <button key={l} className={language === l ? "on" : ""} aria-pressed={language === l} lang={l === "system" ? undefined : l} onClick={() => setLanguage(l)}>
                {l === "system" ? t(LANGUAGE_LABELS[l]) : LANGUAGE_LABELS[l]}
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="settings-sounds">
          <h3 id="settings-sounds">{t("Sounds")}</h3>
          <p className="settings-value">{status.state === "ready" ? status.soundfont || t("Built-in") : status.state === "loading" ? t("Loading…") : t("No audio")}</p>
          <div className="settings-actions">
            <button onClick={() => void soundfontCommands.choose()}>{t("Choose SoundFont…")}</button>
            <button onClick={() => void soundfontCommands.useBundled()}>{t("Use built-in")}</button>
          </div>
        </section>

        <section aria-labelledby="settings-metronome" className="metronome-panel">
          <h3 id="settings-metronome">{t("Metronome")}</h3>
          <MetronomeOptions />
        </section>

        <section aria-labelledby="settings-about">
          <h3 id="settings-about">{t("About")}</h3>
          <p className="settings-value">Crusty Loops {__APP_VERSION__}</p>
          <div className="settings-actions">
            {updates.canUpdate && <button onClick={() => void checkForUpdates(true)}>{t("Check for updates")}</button>}
            <button onClick={() => { close(); openAcknowledgements(); }}>{t("Acknowledgements")}</button>
          </div>
        </section>
      </div>
    </div>
  );
}
