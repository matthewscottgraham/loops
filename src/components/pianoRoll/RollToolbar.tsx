// The piano roll's toolbar: loop name, linked clips, grid and loop length.
// What's drawn (other tracks, the key), and the grid with the loop length, each open a small card.
// On the desktop it also picks the editor (Notes, Chords, Steps) and closes
// it; on a phone those are in the top bar's view switch. Its Play plays just
// this loop (the top bar's plays the song).

import { useEffect, useMemo, useRef, useState } from "react";
import { barTicksFor, beatTicks, tickToPosition } from "../../model/time";
import { gridLabel } from "../../model/notes";
import { formatTranspose } from "../../model/clips";
import { clipEdits } from "../../state/clipEdits";
import { useCompact } from "../../compact";
import { keyAt, keyStartAt } from "../../model/keys";
import { findKey } from "../../model/keyFinder";
import { keyName, type Key } from "../../model/scales";
import type { Note, Project } from "../../model/types";
import { noteEdits, showSequence, toggleHighlightKey, toggleOtherTracks, applyFoundKey, useRoll, type RollTarget } from "../../state/roll";
import { toggleLoopPlayback } from "../../state/playback";
import { useTransport } from "../../state/transport";
import { CaretIcon, CloseIcon, LinkIcon, PlayIcon, StopIcon } from "../Icons";
import { Popover } from "../Popover";
import { InlineEdit } from "../InlineEdit";
import { GridSelect } from "../ToolShelf";
import { EditorSwitch } from "../transport/ViewSwitch";
import { SourceBadge } from "../SourceBadge";
import { t } from "../../i18n";

export function RollToolbar({ target }: { target: RollTarget }) {
  const { project, clip, pattern, track } = target;
  const [renaming, setRenaming] = useState(false);
  const [card, setCard] = useState<{ kind: CardKind; at: { x: number; y: number }; anchor: HTMLElement } | null>(null);
  const toggleCard = (kind: CardKind, e: React.MouseEvent<HTMLElement>) => {
    if (card?.kind === kind) return setCard(null);
    const r = e.currentTarget.getBoundingClientRect();
    setCard({ kind, at: { x: r.left, y: r.bottom + 4 }, anchor: e.currentTarget });
  };
  const chordView = useRoll((s) => s.chordView);
  const showOthers = useRoll((s) => s.showOtherTracks);
  const grid = useRoll((s) => s.grid);
  const highlightKey = useRoll((s) => s.highlightKey);
  const key = track.isDrum ? null : keyAt(project, clip.startTick);
  // Both only apply to the notes of an instrument track (drums have the step grid).
  const othersApply = !track.isDrum && chordView === "notes";
  const keyApplies = !track.isDrum && chordView === "notes";
  const phone = useCompact();
  const ready = useTransport((s) => s.status.state === "ready");
  const looping = useTransport((s) => s.auditionClipId === clip.id);

  const linked = project.clips.filter((c) => c.patternId === pattern.id).length;
  const meter = tickToPosition(project.ppq, project.meterMap, clip.startTick).meter;
  const barT = barTicksFor(project.ppq, meter);
  const beatT = beatTicks(project.ppq, meter.den);
  const bars = pattern.lengthTicks / barT;
  const barsLabel = Number.isInteger(bars) ? String(bars) : bars.toFixed(2).replace(/0$/, "");

  const setBars = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return;
    noteEdits.setLength(Math.max(beatT, Math.round((n * barT) / beatT) * beatT));
  };

  return (
    <div className="roll-toolbar">
      <div className="roll-toolbar-main">
      <button
        className={`small roll-play ${looping ? "on" : ""}`}
        onClick={() => void toggleLoopPlayback()}
        disabled={!ready}
        title={looping ? t("Stop (⇧Space)") : t("Play this loop (⇧Space)")}
        aria-label={t("Play this loop")}
        aria-pressed={looping}
      >
        {looping ? <StopIcon size={10} /> : <PlayIcon size={12} />}
      </button>
      <span className="roll-title">
      <span className="roll-swatch" style={{ background: track.color }} />
      <span className="roll-track">{track.name}</span>
      <span className="roll-sep">/</span>
      {renaming ? (
        <InlineEdit
          value={pattern.name}
          width={140}
          style={{ position: "static" }}
          onCommit={(v) => {
            setRenaming(false);
            clipEdits.rename(pattern.id, v);
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <span className="roll-name" onDoubleClick={() => setRenaming(true)} title={t("Double-click to rename")}>
          {pattern.name}
        </span>
      )}
      </span>
      {!phone && <EditorSwitch target={target} />}
      {!track.isDrum && (clip.transpose ?? 0) !== 0 && (
        <span className="roll-group linked-note" title={t("This clip plays the loop transposed. Change it from the clip's menu.")}>
          {t("Plays")} {formatTranspose(clip.transpose!)}
          <span className="linked-word"> {t("in this clip")}</span>
        </span>
      )}
      <SourceBadge pattern={pattern} compact={phone} />
      {clip.muted && (
        <span className="roll-group linked-note" title={t("This clip is muted in the song; audition still plays it")}>
          {t("Muted")}<span className="linked-word"> {t("in the song")}</span>
        </span>
      )}

      {(othersApply || keyApplies) && (
        <button
          className={`roll-menu-button ${card?.kind === "view" ? "open" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={card?.kind === "view"}
          title={t("What's drawn behind the notes")}
          onClick={(e) => toggleCard("view", e)}
        >
          {t("View")} <CaretIcon />
        </button>
      )}

      {keyApplies && (
        <button
          className={`roll-menu-button ${card?.kind === "key" ? "open" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={card?.kind === "key"}
          title={t("Suggest the key these notes are in")}
          onClick={(e) => toggleCard("key", e)}
        >
          {phone ? t("Key") : t("Find Key")} <CaretIcon />
        </button>
      )}

      <button
        className={`roll-menu-button roll-length ${card?.kind === "length" ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={card?.kind === "length"}
        aria-label={bars === 1 ? t("Grid {grid}, loop length {bars} bar", { grid: gridLabel(grid), bars: barsLabel }) : t("Grid {grid}, loop length {bars} bars", { grid: gridLabel(grid), bars: barsLabel })}
        title={t("Change the grid or the loop length")}
        onClick={(e) => toggleCard("length", e)}
      >
        <span className="roll-menu-label">{t("Grid")}</span> {gridLabel(grid)}
        <span className="roll-menu-sep" aria-hidden="true">·</span>
        {bars === 1 ? t("{n} bar", { n: barsLabel }) : t("{n} bars", { n: barsLabel })} <CaretIcon />
      </button>


      {/* Links sit at the right: they're about the clip, not how the loop is drawn. */}
      {linked > 1 && (
        <span className="roll-group roll-linked">
          <span className="linked-note" title={t("{n} clips play this loop; edits change all of them", { n: linked })}>
            <LinkIcon size={12} /> {linked}<span className="linked-word"> {t("linked|count")}</span>
          </span>
          <button onClick={noteEdits.makeUnique} title={t("Give this clip its own copy of the loop (⌘U)")}>
            {t("Make unique")}
          </button>
        </span>
      )}
      </div>
      {!phone && (
        <div className="roll-toolbar-end">
          <button className="small ghost" onClick={showSequence} title={t("Close the editor (Esc, or E to bring it back)")} aria-label={t("Close the editor")}>
            <CloseIcon size={12} />
          </button>
        </div>
      )}
      {card && (
        <Popover at={card.at} anchor={card.anchor} onClose={() => setCard(null)}>
          {card.kind === "view" ? (
            <div className="roll-card" role="dialog" aria-label={t("View")}>
              <div className="roll-card-title">{t("Show")}</div>
              {othersApply && (
                <label title={t("Draw the notes other tracks play here, faintly, for reference")}>
                  <input type="checkbox" checked={showOthers} onChange={toggleOtherTracks} />
                  {t("Other tracks")}
                </label>
              )}
              {keyApplies && (
                <label title={key ? t("Shade the rows by the key here ({key}): notes in it lighter, the rest darker", { key: keyName(key) }) : undefined}>
                  <input type="checkbox" checked={highlightKey && key !== null} disabled={!key} onChange={toggleHighlightKey} />
                  {t("Highlight key")}{key ? ` (${keyName(key)})` : ""}
                </label>
              )}
              {keyApplies && !key && <p className="roll-card-note">{t("The song has no key here yet: set one in the Key lane.")}</p>}
            </div>
          ) : card.kind === "key" ? (
            <FindKeyCard
              notes={pattern.notes}
              barTicks={barT}
              songKey={key}
              fromBar={keyBar(project, clip.startTick)}
              onUse={(k) => {
                applyFoundKey(k);
                setCard(null);
              }}
            />
          ) : (
            <LengthCard bars={bars} label={barsLabel} onSet={setBars} />
          )}
        </Popover>
      )}
    </div>
  );
}

type CardKind = "view" | "length" | "key";

/** The bar (1-based) where the key in effect at `tick` starts: where Use sets the new one. */
const keyBar = (p: Project, tick: number) => tickToPosition(p.ppq, p.meterMap, keyStartAt(p, tick)).bar + 1;

const sameKey = (a: Key | null, b: Key) => !!a && a.root === b.root && a.scale === b.scale;

/** Find Key: the likeliest keys for the loop's notes, each of which can become the song's key here. */
function FindKeyCard({ notes, barTicks, songKey, fromBar, onUse }: { notes: Note[]; barTicks: number; songKey: Key | null; fromBar: number; onUse: (key: Key) => void }) {
  const result = useMemo(() => findKey(notes, barTicks), [notes, barTicks]);
  if (!result) {
    return (
      <div className="roll-card key-card" role="dialog" aria-label={t("Find key")}>
        <div className="roll-card-title">{t("Find key")}</div>
        <p className="roll-card-note">{t("Add at least three different notes first.")}</p>
      </div>
    );
  }
  const [best, ...others] = result.guesses;
  return (
    <div className="roll-card key-card" role="dialog" aria-label={t("Find key")}>
      <div className="roll-card-title">{result.clear ? t("These notes sound like") : t("A close call: most likely")}</div>
      <ul className="key-guesses">
        {[best, ...others].map((g, i) => {
          const current = sameKey(songKey, g.key);
          return (
            <li key={`${g.key.root}-${g.key.scale}`} className={i === 0 ? "best" : undefined}>
              <span className="key-guess-name">{keyName(g.key)}</span>
              {current ? (
                <span className="key-guess-current">{t("Song's key here")}</span>
              ) : (
                <button className={i === 0 ? "small primary" : "small"} onClick={() => onUse(g.key)} title={t("Make {key} the song's key from bar {bar}", { key: keyName(g.key), bar: fromBar })}>
                  {t("Use")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="roll-card-note">
        {t("Use makes it the song's key from bar {bar}. This loop keeps its notes; other loops there follow the new key.", { bar: fromBar })}
      </p>
    </div>
  );
}

/** The grid, and the loop length in bars: − and + step a bar, or type one (fractions allowed). */
function LengthCard({ bars, label, onSet }: { bars: number; label: string; onSet: (bars: number) => void }) {
  const [text, setText] = useState(label);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(label), [label]);
  const commit = () => {
    const v = parseFloat(text);
    if (Number.isFinite(v) && v > 0 && v !== bars) onSet(v);
    else setText(label);
  };
  return (
    <div className="roll-card" role="dialog" aria-label={t("Grid and loop length")}>
      <label className="roll-card-field" title={t("Grid for drawing, moving and quantizing")}>
        <span className="roll-card-title">{t("Grid")}</span>
        <GridSelect />
      </label>
      <div className="roll-card-title">{t("Loop length")}</div>
      <div className="roll-card-row">
        <button className="small" onClick={() => onSet(bars - 1)} disabled={bars <= 1} aria-label={t("One bar shorter")}>
          −
        </button>
        <input
          ref={input}
          type="text"
          inputMode="decimal"
          value={text}
          aria-label={t("Bars")}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
        <span>{bars === 1 ? t("bar") : t("bars")}</span>
        <button className="small" onClick={() => onSet(Math.floor(bars) + 1)} aria-label={t("One bar longer")}>
          +
        </button>
      </div>
      <p className="roll-card-note">{t("Or drag the end marker in the ruler for finer steps.")}</p>
    </div>
  );
}
