// The phone's view switch in the top bar, shown once a loop is open: Sequence
// (the arrangement; it closes the loop, as the editor fills the screen) or
// Loop (the open loop's editor). While Loop is showing, EditorSwitch picks the
// editor of an instrument track: Notes or Chords (drums only have Steps). On the desktop the
// editor sits under the sequence with its own close button, and EditorSwitch
// is in its header (RollToolbar.tsx).

import { useMemo } from "react";
import { useProject } from "../../state/project";
import { closeRoll, rollTarget, setChordView, showLoop, useRoll, type RollTarget } from "../../state/roll";
import { useCompact } from "../../compact";
import { useView } from "../../state/view";
import { t } from "../../i18n";

type Choice = { id: string; label: string; title: string; on: boolean; pick: () => void };

function Radios({ label, choices }: { label: string; choices: Choice[] }) {
  return (
    <span className="segmented view-switch" role="radiogroup" aria-label={label}>
      {choices.map((c) => (
        <button key={c.id} role="radio" aria-checked={c.on} aria-label={c.label} className={c.on ? "on" : ""} onClick={c.pick} title={c.title}>
          {c.label}
        </button>
      ))}
    </span>
  );
}

/** Notes or Chords for instrument tracks; nothing for drums, which only have the step grid. */
export function EditorSwitch({ target }: { target: RollTarget }) {
  const chordView = useRoll((s) => s.chordView);
  if (target.track.isDrum) return null;
  const editors: Choice[] = [
    { id: "notes", label: t("Notes"), title: t("Edit the loop note by note"), on: chordView === "notes", pick: () => setChordView("notes") },
    { id: "chords", label: t("Chords"), title: t("Lay out the key's chords and set their rhythm"), on: chordView === "chords", pick: () => setChordView("chords") },
  ];
  return <Radios label={t("Loop editor")} choices={editors} />;
}

/** The top bar's switches; phone only. */
export function ViewSwitch() {
  const page = useView((s) => s.page);
  const clipId = useRoll((s) => s.clipId);
  const project = useProject((s) => s.project);
  const target = useMemo(() => rollTarget(project, clipId), [project, clipId]);
  const phone = useCompact();
  if (!target || !phone) return null;
  const loop = page === "loop";

  const pages: Choice[] = [
    { id: "sequence", label: t("Sequence"), title: t("Close the loop and go back to the whole song"), on: !loop, pick: closeRoll },
    { id: "loop", label: t("Loop"), title: t("Edit {name} (E)", { name: target.pattern.name }), on: loop, pick: showLoop },
  ];

  return (
    <div className="group view-switches">
      <Radios label={t("View")} choices={pages} />
      {loop && <EditorSwitch target={target} />}
    </div>
  );
}
