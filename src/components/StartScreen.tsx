// The start screen: at launch, with nothing recovered and nothing opened from
// Finder, the app starts here instead of in an empty Untitled project. A new
// project, an open dialog, and the projects opened lately (the same list as
// File → Open Recent, so the row's index opens it). Any of them loads a
// project, which puts the screen away (state/startScreen.ts).

import { CloseIcon } from "./Icons";
import { fileCommands } from "../state/document";
import { forgetRecent, loadRecent, useStartScreen } from "../state/startScreen";
import { t } from "../i18n";

export function StartScreen() {
  const open = useStartScreen((s) => s.open);
  const recent = useStartScreen((s) => s.recent);
  if (!open) return null;
  return (
    <div className="start-screen">
      <div className="start">
        <div className="start-title">
          <h1>Crusty Loops</h1>
          <p className="start-version">v{__APP_VERSION__}</p>
        </div>
        <div className="start-actions">
          <button className="primary" autoFocus onClick={() => void fileCommands.newProject()}>
            {t("New Project")}
          </button>
          <button onClick={() => void fileCommands.open()}>{t("Open Project")}</button>
        </div>
        {recent.length > 0 && (
          <section className="start-recent" aria-labelledby="start-recent">
            <h2 id="start-recent">{t("Recent")}</h2>
            <ul>
              {recent.map((p, i) => (
                <li key={p.path} className={p.missing ? "missing" : undefined}>
                  {/* A file that's gone comes off the list as it fails to open, so read the list again. */}
                  <button className="recent-open" onClick={() => void fileCommands.openRecent(i).then(loadRecent)}>
                    <span className="recent-name">{p.name}</span>
                    <small>{p.missing ? t("Not where it was: {folder}", { folder: p.folder }) : p.folder}</small>
                  </button>
                  <button className="icon ghost recent-forget" title={t("Take off this list")} aria-label={t("Take “{name}” off this list", { name: p.name })} onClick={() => void forgetRecent(i)}>
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
