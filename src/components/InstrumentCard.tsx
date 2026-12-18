// The instrument card: choose a melodic instrument or a drum kit, hearing each
// as you pick it, then add it as a new track or give it to an existing one.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { canAddMelodic } from "../model/actions";
import type { Track } from "../model/types";
import { useProject } from "../state/project";
import { instrumentLimitHint, trackEdits } from "../state/trackEdits";
import { previewInstrument, stopInstrumentPreview, useTransport } from "../state/transport";
import { instrumentGroups, instrumentName, useInstrumentLists } from "./instrumentLists";
import { useEscapeToClose } from "./useEscapeToClose";
import { t } from "../i18n";

interface Props {
  /** The track to change; absent to add a new track. */
  track?: Track;
  onClose: () => void;
}

type Kind = "melodic" | "drum";
type Picks = Record<Kind, number | null>;

export function InstrumentCard({ track, onClose }: Props) {
  const project = useProject((s) => s.project);
  const lists = useInstrumentLists();
  const engineReady = useTransport((s) => s.status.state === "ready");
  // An instrument track needs a free channel, unless it's this one already.
  const melodicAllowed = canAddMelodic(project) || (track !== undefined && !track.isDrum);

  const [kind, setKind] = useState<Kind>(() => (track ? (track.isDrum ? "drum" : "melodic") : melodicAllowed ? "melodic" : "drum"));
  // Each tab remembers its own choice; a track starts on what it plays now.
  const [picks, setPicks] = useState<Picks>(() => ({
    melodic: track && !track.isDrum ? track.program : null,
    drum: track?.isDrum ? track.program : null,
  }));
  const isDrum = kind === "drum";
  const picked = picks[kind];
  const groups = useMemo(() => instrumentGroups(isDrum, lists), [isDrum, lists]);
  const unchanged = track !== undefined && track.isDrum === isDrum && track.program === picked;
  const canConfirm = picked !== null && !unchanged && (isDrum || melodicAllowed);

  const listRef = useRef<HTMLDivElement>(null);
  const titleId = track ? "instrument-card-title-change" : "instrument-card-title-add";

  useEscapeToClose(onClose);
  // Silence any preview when the card goes.
  useEffect(() => () => void stopInstrumentPreview(), []);

  // Show the current choice when the card opens or the tab changes; keyboard users start on it.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = 0;
    const current = list.querySelector<HTMLElement>(".instrument-tile.on");
    current?.scrollIntoView({ block: "center" });
    (current ?? list.querySelector<HTMLElement>(".instrument-tile"))?.focus({ preventScroll: true });
  }, [kind]);

  const pick = (program: number) => {
    setPicks((p) => ({ ...p, [kind]: program }));
    void previewInstrument(isDrum, program);
  };

  const confirm = useCallback(
    (program: number | null = picked) => {
      if (program === null) return;
      if (track) trackEdits.setInstrument(track, isDrum, program);
      else trackEdits.add(isDrum, program, isDrum ? undefined : instrumentName({ isDrum, program }, lists));
      onClose();
    },
    [picked, track, isDrum, lists, onClose],
  );

  const pickedName = picked === null ? null : instrumentName({ isDrum, program: picked }, lists);
  const action = track ? t("Change Instrument") : t("Add Track");

  return createPortal(
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="instrument-card" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>{track ? t("Instrument for {track}", { track: track.name }) : t("Add Track")}</h2>
          <span className="segmented full" role="radiogroup" aria-label={t("Track type")}>
            <button
              role="radio"
              aria-checked={!isDrum}
              className={!isDrum ? "on" : ""}
              disabled={!melodicAllowed}
              title={melodicAllowed ? t("Melodic instruments") : instrumentLimitHint()}
              onClick={() => setKind("melodic")}
            >
              {t("Instrument")}
            </button>
            <button role="radio" aria-checked={isDrum} className={isDrum ? "on" : ""} title={t("Drum kits (MIDI channel 10)")} onClick={() => setKind("drum")}>
              {t("Drums")}
            </button>
          </span>
          {!melodicAllowed && <p className="instrument-card-note">{instrumentLimitHint()}</p>}
        </header>

        <div className="instrument-groups" ref={listRef}>
          {groups.map((g) => (
            <section key={g.name} aria-label={g.name}>
              <h3 className="instrument-group">{g.name}</h3>
              <div className="instrument-grid">
                {g.items.map((p) => {
                  const on = p.program === picked;
                  const current = track !== undefined && track.isDrum === isDrum && track.program === p.program;
                  return (
                    <button
                      key={p.program}
                      className={`instrument-tile ${on ? "on" : ""}`}
                      aria-pressed={on}
                      title={track ? t("{name}: click to hear it, double-click to use it", { name: p.name }) : t("{name}: click to hear it, double-click to add it", { name: p.name })}
                      onClick={() => pick(p.program)}
                      onDoubleClick={() => (isDrum || melodicAllowed) && confirm(p.program)}
                    >
                      <span className="num">{p.program + 1}</span>
                      <span className="name">{p.name}</span>
                      {current && <span className="current-tag">{t("Current")}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        <footer>
          <span className="instrument-card-status" aria-live="polite">
            {!engineReady
              ? t("Sounds are loading: previews will play once they're ready.")
              : pickedName
                ? isDrum ? t("Kit: {name}", { name: pickedName }) : t("Instrument: {name}", { name: pickedName })
                : isDrum ? t("Click a kit to hear it.") : t("Click an instrument to hear it.")}
          </span>
          <button onClick={onClose} title={t("Close without changing anything (Esc)")}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={!canConfirm} onClick={() => confirm()}>
            {action}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
