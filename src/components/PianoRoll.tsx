// Piano roll: edits the pattern of one clip. The frame picks the editor for
// the track and view (notes, drum steps or chords); the note editor itself is
// in ./pianoRoll.

import { useEffect, useMemo } from "react";
import { useCompact } from "../compact";
import { useProject } from "../state/project";
import { closeRoll, rollTarget, setRollHeight, useRoll } from "../state/roll";
import { setFocus, useView } from "../state/view";
import { ChordView } from "./ChordView";
import { RollEditor } from "./pianoRoll/RollEditor";
import { RollToolbar } from "./pianoRoll/RollToolbar";
import { StepGrid } from "./StepGrid";
import { ToolCard, ToolShelf } from "./ToolShelf";
import { t } from "../i18n";

export function PianoRoll() {
  const clipId = useRoll((s) => s.clipId);
  const height = useRoll((s) => s.height);
  const compact = useCompact();
  const chordView = useRoll((s) => s.chordView);
  const project = useProject((s) => s.project);
  const target = useMemo(() => rollTarget(project, clipId), [project, clipId]);
  const shown = useView((s) => s.page === "loop");

  useEffect(() => {
    if (clipId && !target) closeRoll();
  }, [clipId, target]);

  // The view switch's Sequence hides the editor; the loop stays open to come back to.
  if (!target || !shown) return null;
  return (
    <div
      className="roll"
      // Compact: the roll takes most of the screen (styles.css), not the dragged height.
      style={compact ? undefined : { flexBasis: height }}
      onPointerDownCapture={(e) => {
        setFocus("roll");
        // Canvases can't take focus; drop it from toolbar controls so shortcuts reach the roll.
        if ((e.target as HTMLElement).tagName === "CANVAS" || (e.target as HTMLElement).classList.contains("roll-scroll")) {
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
      }}
    >
      {!compact && <ResizeHandle />}
      <RollToolbar target={target} />
      <div className="roll-main">
        {/* Drum loops are edited in the step grid: a row per drum sound. */}
        {target.track.isDrum ? (
          <StepGrid target={target} />
        ) : chordView === "chords" ? (
          <ChordView target={target} />
        ) : (
          <RollEditor target={target} />
        )}
        {/* Tools dock on the right, as in the arrangement (Timeline.tsx). */}
        <ToolCard target={target} />
        <ToolShelf isDrum={target.track.isDrum} />
      </div>
    </div>
  );
}

function ResizeHandle() {
  const onPointerDown = (e: React.PointerEvent) => {
    const startY = e.clientY;
    const startH = useRoll.getState().height;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setRollHeight(startH + startY - ev.clientY);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return <div className="roll-resize" onPointerDown={onPointerDown} title={t("Drag to resize the editor")} />;
}
