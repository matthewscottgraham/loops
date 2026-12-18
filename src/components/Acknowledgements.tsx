// Crusty Loops → Acknowledgements (File → Acknowledgements on iPhone/iPad): the
// licences of the SoundFont and of every library bundled with the app, which
// their licences ask to travel with it.
import { useEffect, useRef, useState } from "react";
import { loadLicenses } from "../about/licenses";
import { useView } from "../state/view";
import { useEscapeToClose } from "./useEscapeToClose";
import { t } from "../i18n";

export const openAcknowledgements = () => useView.setState({ acknowledgementsOpen: true, shortcutsOpen: false });
const close = () => useView.setState({ acknowledgementsOpen: false });

type Loaded = { state: "loading" } | { state: "ready"; text: string } | { state: "error"; message: string };

export function Acknowledgements() {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const done = useRef<HTMLButtonElement>(null);
  useEscapeToClose(close);

  useEffect(() => {
    done.current?.focus();
    let live = true;
    loadLicenses().then(
      (text) => live && setLoaded({ state: "ready", text }),
      (e) => live && setLoaded({ state: "error", message: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="acknowledgements" role="dialog" aria-modal="true" aria-labelledby="ack-title">
        <header>
          <h2 id="ack-title">{t("Acknowledgements")}</h2>
          <button ref={done} onClick={close} title={t("Close (Esc)")}>
            {t("Done")}
          </button>
        </header>
        <p className="ack-intro">
          {t("Crusty Loops is free software under the GNU General Public License, version 3 or later. Its sounds are GeneralUser GS by S. Christian Collins, and it is built with the open-source libraries below, each under its own licence.")}
        </p>
        {loaded.state === "loading" && <p className="ack-note">{t("Loading…")}</p>}
        {loaded.state === "error" && (
          <p className="ack-note ack-error" role="alert">
            {t("Couldn't show the licences:")} {loaded.message}
          </p>
        )}
        {loaded.state === "ready" && (
          // Focusable, so the keyboard can scroll it.
          <pre className="ack-text" tabIndex={0} aria-label={t("Licence texts")}>
            {loaded.text}
          </pre>
        )}
      </div>
    </div>
  );
}
