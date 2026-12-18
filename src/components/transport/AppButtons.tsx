// The end of the top bar: the version, Help and Settings. Phones have no room:
// there they are in the File menu (CommandBar.tsx), or the menu bar.

import { toggleHelp } from "../HelpCard";
import { toggleSettings } from "../SettingsCard";
import { HelpIcon, SettingsIcon } from "../Icons";
import { useView } from "../../state/view";
import { t } from "../../i18n";

export function AppButtons() {
  const helpOpen = useView((s) => s.helpOpen);
  const settingsOpen = useView((s) => s.settingsOpen);
  return (
    <div className="group app-buttons">
      <span className="app-version" title={t("Crusty Loops version")}>
        v{__APP_VERSION__}
      </span>
      <button className="icon ghost" onClick={toggleHelp} title={t("Getting started")} aria-label={t("Help")} aria-expanded={helpOpen}>
        <HelpIcon />
      </button>
      <button className="icon ghost" onClick={toggleSettings} title={t("Settings")} aria-label={t("Settings")} aria-expanded={settingsOpen}>
        <SettingsIcon />
      </button>
    </div>
  );
}
