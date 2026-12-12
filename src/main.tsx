import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { startApp } from "./startup";

startApp();
// README screenshots (scripts/screenshots.sh); left out of other builds.
if (import.meta.env.MODE === "screenshots") void import("./screenshots").then((m) => m.stageScreenshot());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
