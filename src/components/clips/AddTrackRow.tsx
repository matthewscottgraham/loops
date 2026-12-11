// The row under the tracks: add an instrument or drum track, choosing what it plays first.

import { useState } from "react";
import { canAddMelodic } from "../../model/actions";
import { useProject } from "../../state/project";
import { INSTRUMENT_LIMIT_HINT, trackEdits } from "../../state/trackEdits";
import { InstrumentPicker, instrumentName, useInstrumentLists } from "../InstrumentPicker";
import { Popover } from "../Popover";

export function AddTrackRow() {
  const project = useProject((s) => s.project);
  const canInstrument = canAddMelodic(project);
  const lists = useInstrumentLists();
  // Adding a track starts by choosing what it plays; the track is made on the pick.
  const [choosing, setChoosing] = useState<{ isDrum: boolean; at: { x: number; y: number } } | null>(null);
  const open = (isDrum: boolean, e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setChoosing({ isDrum, at: { x: r.left, y: r.bottom + 4 } });
  };
  return (
    <div className="row add-track-row">
      <div className="row-header add-track">
        <button className="ghost" onClick={(e) => open(false, e)} disabled={!canInstrument} title={canInstrument ? "Add an instrument track" : INSTRUMENT_LIMIT_HINT}>
          + Instrument
        </button>
        <button className="ghost" onClick={(e) => open(true, e)} title="Add a drum track">
          + Drums
        </button>
      </div>
      <div className="lane" />
      {choosing && (
        <Popover at={choosing.at} onClose={() => setChoosing(null)}>
          <InstrumentPicker
            track={{ isDrum: choosing.isDrum, program: -1 }}
            title={choosing.isDrum ? "New drum track: choose a kit" : "New track: choose an instrument"}
            onPick={(program) => {
              const isDrum = choosing.isDrum;
              trackEdits.add(isDrum, program, isDrum ? undefined : instrumentName({ isDrum, program }, lists));
            }}
            onClose={() => setChoosing(null)}
          />
        </Popover>
      )}
    </div>
  );
}
