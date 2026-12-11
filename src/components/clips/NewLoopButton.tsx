// A "+ New loop" button in a track lane that has no clips, so making the
// first loop doesn't depend on knowing to double-click. It sits at the bar
// the playhead is in (where Paste puts clips too) and opens the new loop in
// the piano roll, ready for notes.

import { barTicksFor, barToTick, meterAtBar, tickToBar } from "../../model/time";
import { clipEdits, selectedClips } from "../../state/clipEdits";
import { useProject } from "../../state/project";
import { openRoll } from "../../state/roll";
import { useTransport } from "../../state/transport";
import { coarsePointer } from "../../compact";
import { PlusIcon } from "../Icons";

interface Props {
  trackId: string;
  /** Pixels per tick. */
  k: number;
  /** Also say how to add loops anywhere (shown once, while the song is empty). */
  hint: boolean;
}

export function NewLoopButton({ trackId, k, hint }: Props) {
  const ppq = useProject((s) => s.project.ppq);
  const meterMap = useProject((s) => s.project.meterMap);
  const cursorTick = useTransport((s) => s.cursorTick);
  const bar = tickToBar(ppq, meterMap, cursorTick);
  const start = barToTick(ppq, meterMap, bar);

  const create = () => {
    clipEdits.create(trackId, start, barTicksFor(ppq, meterAtBar(meterMap, bar)));
    const [id] = selectedClips();
    if (id) openRoll(id);
  };

  return (
    <div className="new-loop" style={{ left: start * k }}>
      <button
        className="new-loop-button"
        // Keep the press away from the lane's select, pan and double-click gestures.
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={create}
        title="Add a one-bar loop here and open it in the piano roll"
      >
        <PlusIcon size={12} /> New loop
      </button>
      {hint && <span className="new-loop-hint">{coarsePointer ? "or double-tap anywhere in a lane" : "or double-click anywhere in a lane"}</span>}
    </div>
  );
}
