// The update notice, in the middle of the screen: offers a new version
// (with its notes open, since they are what the offer is about), shows the
// download and install, and answers Check for Updates… with "up to date" or
// what went wrong. It doesn't block the app. Nothing shows while there's
// nothing to say.

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { fileCommands } from "../state/document";
import { parseNotes, type Inline } from "../updateNotes";
import { checkForUpdates, dismissUpdate, installUpdate, useUpdates } from "../state/updates";
import { t } from "../i18n";

export function UpdateNotice() {
  const status = useUpdates((s) => s.status);
  // Open to begin with; kept here so a re-render doesn't reopen what was closed.
  const [notesOpen, setNotesOpen] = useState(true);
  if (status.kind === "idle") return null;

  const install = () => void installUpdate(fileCommands.settleBeforeUpdate);

  return (
    <section className="update-notice" role="status" aria-live="polite" aria-label={t("Software update")}>
      {status.kind === "checking" && <p className="update-title">{t("Checking for updates…")}</p>}

      {status.kind === "latest" && (
        <>
          <p className="update-title">{t("Crusty Loops is up to date")}</p>
          <p className="update-detail">{status.version ? t("{version} is the latest version.", { version: status.version }) : t("This is the latest version.")}</p>
          <div className="update-actions">
            <button className="primary" onClick={dismissUpdate}>
              OK
            </button>
          </div>
        </>
      )}

      {status.kind === "available" && (
        <>
          <p className="update-title">{t("Crusty Loops {version} is available", { version: status.info.version })}</p>
          <p className="update-detail">
            {t("You have {version}. Installing restarts Crusty Loops; you'll be asked about unsaved changes first.", { version: status.info.currentVersion })}
          </p>
          {status.info.notes && (
            <details className="update-notes" open={notesOpen} onToggle={(e) => setNotesOpen(e.currentTarget.open)}>
              <summary>{t("What's new")}</summary>
              <ReleaseNotes source={status.info.notes} />
            </details>
          )}
          <div className="update-actions">
            <button onClick={dismissUpdate} title={t("Remind me next time Crusty Loops opens")}>
              {t("Later")}
            </button>
            <button className="primary" onClick={install}>
              {t("Install and Restart")}
            </button>
          </div>
        </>
      )}

      {status.kind === "downloading" && (
        <>
          <p className="update-title">{t("Downloading Crusty Loops {version}…", { version: status.info.version })}</p>
          <div
            className="update-progress"
            role="progressbar"
            aria-label={t("Download progress")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={status.fraction === null ? undefined : Math.round(status.fraction * 100)}
          >
            <div className={status.fraction === null ? "indeterminate" : ""} style={status.fraction === null ? undefined : { width: `${status.fraction * 100}%` }} />
          </div>
          <p className="update-detail">{status.fraction === null ? t("Starting…") : `${Math.round(status.fraction * 100)}%`}</p>
        </>
      )}

      {status.kind === "installing" && (
        <>
          <p className="update-title">{t("Installing Crusty Loops {version}…", { version: status.info.version })}</p>
          <p className="update-detail">{t("Crusty Loops will restart in a moment.")}</p>
        </>
      )}

      {status.kind === "error" && (
        <>
          <p className="update-title">{t("Update problem")}</p>
          <p className="update-detail error">{status.message}</p>
          <div className="update-actions">
            <button onClick={dismissUpdate}>{t("Close")}</button>
            <button className="primary" onClick={status.info ? install : () => void checkForUpdates(true)}>
              {t("Try Again")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The notes' Markdown as elements (updateNotes.ts); never as HTML. */
function ReleaseNotes({ source }: { source: string }) {
  const blocks = useMemo(() => parseNotes(source), [source]);
  return (
    <div className="update-notes-body">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "heading":
            // Headings inside a small card read as bold lines, not page titles.
            return (
              <p key={i} className="update-notes-heading">
                {inline(b.content)}
              </p>
            );
          case "paragraph":
            return <p key={i}>{inline(b.content)}</p>;
          case "code":
            return <pre key={i}>{b.text}</pre>;
          case "list": {
            const items = b.items.map((item, j) => <li key={j}>{inline(item)}</li>);
            return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
          }
        }
      })}
    </div>
  );
}

function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.kind) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "code":
        return <code key={i}>{n.text}</code>;
      case "strong":
        return <strong key={i}>{inline(n.children)}</strong>;
      case "em":
        return <em key={i}>{inline(n.children)}</em>;
    }
  });
}
