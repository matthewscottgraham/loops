import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { syncLanguageMenu } from "./engine/api";
import { applyLanguage, onLanguage, useLanguage } from "./i18n";
import { startApp } from "./startup";

startApp();
// README screenshots (scripts/screenshots.sh); left out of other builds.
if (import.meta.env.MODE === "screenshots") void import("./screenshots").then((m) => m.stageScreenshot());

applyLanguage();
onLanguage((language) => void syncLanguageMenu(language));

/** The app, drawn afresh when the language changes. */
function Root() {
  const language = useLanguage((s) => s.language);
  return <App key={language} />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
