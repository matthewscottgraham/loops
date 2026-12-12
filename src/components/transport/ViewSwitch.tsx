// The phone's view switch in the top bar, shown once a loop is open: Sequence
// (the arrangement; it closes the loop, as the editor fills the screen) or
// Loop (the open loop's editor). While Loop is showing, EditorSwitch picks the
// editor: Notes or Chords (Steps or Notes for drums). On the desktop the
// editor sits under the sequence with its own close button, and EditorSwitch
// is in its header (RollToolbar.tsx).

import { useMemo } from "react";
import { useProject } from "../../state/project";
import { closeRoll, rollTarget, setChordView, setDrumView, showLoop, useRoll, type RollTarget } from "../../state/roll";
import { useCompact } from "../../compact";
import { useView } from "../../state/view";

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

/** Notes or Chords for instrument tracks, Steps or Notes for drums. */
export function EditorSwitch({ target }: { target: RollTarget }) {
  const drumView = useRoll((s) => s.drumView);
  const chordView = useRoll((s) => s.chordView);
  const editors: Choice[] = target.track.isDrum
    ? [
        { id: "steps", label: "Steps", title: "A row per drum sound: tap steps on and off", on: drumView === "steps", pick: () => setDrumView("steps") },
        { id: "notes", label: "Notes", title: "The full piano roll, with lengths and free timing", on: drumView === "roll", pick: () => setDrumView("roll") },
      ]
    : [
        { id: "notes", label: "Notes", title: "Edit the loop note by note", on: chordView === "notes", pick: () => setChordView("notes") },
        { id: "chords", label: "Chords", title: "Lay out the key's chords and set their rhythm", on: chordView === "chords", pick: () => setChordView("chords") },
      ];
  return <Radios label="Loop editor" choices={editors} />;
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
    { id: "sequence", label: "Sequence", title: "Close the loop and go back to the whole song", on: !loop, pick: closeRoll },
    { id: "loop", label: "Loop", title: `Edit ${target.pattern.name}; Play loops it (E)`, on: loop, pick: showLoop },
  ];

  return (
    <div className="group view-switches">
      <Radios label="View" choices={pages} />
      {loop && <EditorSwitch target={target} />}
    </div>
  );
}
