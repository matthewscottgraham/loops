// The update notice, bottom left: offers a new version (with its notes),
// shows the download and install, and answers Check for Updates… with
// "up to date" or what went wrong. Nothing shows while there's nothing to say.

import { fileCommands } from "../state/document";
import { checkForUpdates, dismissUpdate, installUpdate, useUpdates } from "../state/updates";

export function UpdateNotice() {
  const status = useUpdates((s) => s.status);
  if (status.kind === "idle") return null;

  const install = () => void installUpdate(fileCommands.settleBeforeUpdate);

  return (
    <section className="update-notice" role="status" aria-live="polite" aria-label="Software update">
      {status.kind === "checking" && <p className="update-title">Checking for updates…</p>}

      {status.kind === "latest" && (
        <>
          <p className="update-title">Loops is up to date</p>
          <p className="update-detail">{status.version ? `${status.version} is the latest version.` : "This is the latest version."}</p>
          <div className="update-actions">
            <button className="primary" onClick={dismissUpdate}>
              OK
            </button>
          </div>
        </>
      )}

      {status.kind === "available" && (
        <>
          <p className="update-title">Loops {status.info.version} is available</p>
          <p className="update-detail">
            You have {status.info.currentVersion}. Installing restarts Loops; you'll be asked about unsaved changes first.
          </p>
          {status.info.notes && (
            <details className="update-notes">
              <summary>What's new</summary>
              <p>{status.info.notes}</p>
            </details>
          )}
          <div className="update-actions">
            <button onClick={dismissUpdate} title="Remind me next time Loops opens">
              Later
            </button>
            <button className="primary" onClick={install}>
              Install and Restart
            </button>
          </div>
        </>
      )}

      {status.kind === "downloading" && (
        <>
          <p className="update-title">Downloading Loops {status.info.version}…</p>
          <div
            className="update-progress"
            role="progressbar"
            aria-label="Download progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={status.fraction === null ? undefined : Math.round(status.fraction * 100)}
          >
            <div className={status.fraction === null ? "indeterminate" : ""} style={status.fraction === null ? undefined : { width: `${status.fraction * 100}%` }} />
          </div>
          <p className="update-detail">{status.fraction === null ? "Starting…" : `${Math.round(status.fraction * 100)}%`}</p>
        </>
      )}

      {status.kind === "installing" && (
        <>
          <p className="update-title">Installing Loops {status.info.version}…</p>
          <p className="update-detail">Loops will restart in a moment.</p>
        </>
      )}

      {status.kind === "error" && (
        <>
          <p className="update-title">Update problem</p>
          <p className="update-detail error">{status.message}</p>
          <div className="update-actions">
            <button onClick={dismissUpdate}>Close</button>
            <button className="primary" onClick={status.info ? install : () => void checkForUpdates(true)}>
              Try Again
            </button>
          </div>
        </>
      )}
    </section>
  );
}
