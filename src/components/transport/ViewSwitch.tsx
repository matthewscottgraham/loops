// The top bar's view switch, shown once a loop is open: Sequence (the
// arrangement) or Loop (the open loop's editor). While Loop is showing, a
// second switch picks the editor: Notes or Chords (Steps or Notes for drums).
// On a phone Sequence closes the loop (the editor fills the screen there, so
// there's no keeping it beside the song); elsewhere it stays open to go back to.

import { useMemo } from "react";
import { useProject } from "../../state/project";
import { closeRoll, rollTarget, setChordView, setDrumView, showLoop, showSequence, useRoll } from "../../state/roll";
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

export function ViewSwitch() {
  const page = useView((s) => s.page);
  const clipId = useRoll((s) => s.clipId);
  const project = useProject((s) => s.project);
  const drumView = useRoll((s) => s.drumView);
  const chordView = useRoll((s) => s.chordView);
  const target = useMemo(() => rollTarget(project, clipId), [project, clipId]);
  const phone = useCompact();
  if (!target) return null;
  const loop = page === "loop";

  const pages: Choice[] = [
    { id: "sequence", label: "Sequence", title: phone ? "Close the loop and go back to the whole song" : "The whole song: tracks and clips (E)", on: !loop, pick: phone ? closeRoll : showSequence },
    { id: "loop", label: "Loop", title: `Edit ${target.pattern.name}; Play loops it (E)`, on: loop, pick: showLoop },
  ];

  const editors: Choice[] = target.track.isDrum
      ? [
          { id: "steps", label: "Steps", title: "A row per drum sound: tap steps on and off", on: drumView === "steps", pick: () => setDrumView("steps") },
          { id: "notes", label: "Notes", title: "The full piano roll, with lengths and free timing", on: drumView === "roll", pick: () => setDrumView("roll") },
        ]
      : [
          { id: "notes", label: "Notes", title: "Edit the loop note by note", on: chordView === "notes", pick: () => setChordView("notes") },
          { id: "chords", label: "Chords", title: "Lay out the key's chords and set their rhythm", on: chordView === "chords", pick: () => setChordView("chords") },
        ];

  return (
    <div className="group view-switches">
      <Radios label="View" choices={pages} />
      {loop && <Radios label="Loop editor" choices={editors} />}
    </div>
  );
}
