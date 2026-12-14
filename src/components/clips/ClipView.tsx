// One clip in a track lane: its name, a sketch of its notes, repeat lines,
// and the trim/resize edges.

import { memo, useMemo } from "react";
import { loopKeyAt, patternNotes } from "../../model/chordParts";
import { clipNotes } from "../../model/compile";
import type { Clip, KeyChange, Pattern } from "../../model/types";
import type { Key } from "../../model/scales";
import { LinkIcon } from "../Icons";
import { InlineEdit } from "../InlineEdit";
import { formatTranspose } from "../../model/clips";

interface ClipViewProps {
  clip: Clip;
  pattern: Pattern;
  /** The song's key and key changes: the chord part takes its notes from them. */
  songKey: Key | null;
  keyChanges: KeyChange[] | undefined;
  k: number;
  color: string;
  /** On a drum track: transpose doesn't apply. */
  drum: boolean;
  linked: boolean;
  dim: boolean;
  selected: boolean;
  ghost: boolean;
  dragging: boolean;
  renaming: boolean;
  editing: boolean;
  onRenameDone: (name: string | null) => void;
}

export const ClipView = memo(
  function ClipView({ clip, pattern, songKey, keyChanges, k, color, drum, linked, dim, selected, ghost, dragging, renaming, editing, onRenameDone }: ClipViewProps) {
    const keys = useMemo(() => ({ key: songKey, keyChanges }), [songKey, keyChanges]);
    const notes = useMemo(() => clipNotes(clip, pattern, keys, drum), [clip, pattern, keys, drum]);
    const shift = drum ? 0 : (clip.transpose ?? 0);
    // The loop's own range, so a transposed copy sits higher or lower than its siblings.
    const [lo, hi] = useMemo(() => {
      const all = patternNotes(pattern, loopKeyAt(keys, clip.startTick), drum);
      if (!all.length) return [60, 72];
      const ps = all.map((n) => n.pitch);
      return [Math.min(...ps) - 5, Math.max(...ps) + 5];
    }, [pattern, keys, clip.startTick, drum]);
    const span = Math.max(hi - lo + 1, 12);
    const repeats: number[] = [];
    const L = pattern.lengthTicks;
    for (let t = clip.startTick - (clip.offsetTicks % L) + L; t < clip.startTick + clip.lengthTicks; t += L) repeats.push(t - clip.startTick);
    const cls = ["clip", dim && "dim", clip.muted && "muted", selected && "selected", ghost && "ghost", dragging && "dragging", editing && "editing"].filter(Boolean).join(" ");

    return (
      <div
        className={cls}
        data-clip-id={ghost ? undefined : clip.id}
        style={{ left: clip.startTick * k, width: Math.max(2, clip.lengthTicks * k), borderColor: color, background: `${color}26` }}
        title={[pattern.name, linked && "linked", shift && `transposed ${formatTranspose(shift)}`, clip.muted && "muted"].filter(Boolean).join(" · ")}
      >
        <div className="clip-label" style={{ background: `${color}55` }}>
          {linked && <LinkIcon size={10} />}
          {renaming ? (
            <InlineEdit value={pattern.name} width={120} style={{ position: "static" }} onCommit={onRenameDone} onCancel={() => onRenameDone(null)} />
          ) : (
            <span className="clip-name">{pattern.name}</span>
          )}
          {shift !== 0 && <span className="clip-badge">{formatTranspose(shift)}</span>}
          {clip.muted && <span className="clip-badge">Muted</span>}
        </div>
        <svg className="notes" viewBox={`0 0 ${Math.max(1, clip.lengthTicks)} 100`} preserveAspectRatio="none">
          {repeats.map((x) => (
            <line key={x} x1={x} x2={x} y1={0} y2={100} className="repeat-line" vectorEffect="non-scaling-stroke" />
          ))}
          {notes.map((n, i) => (
            <rect
              key={i}
              x={n.tick - clip.startTick}
              width={Math.max(n.duration, 1 / k)}
              y={Math.max(0, Math.min(92, 92 - ((n.pitch - lo) / span) * 88))}
              height={Math.max(88 / span, 3)}
              fill={color}
              opacity={0.45 + (n.velocity / 127) * 0.55}
            />
          ))}
        </svg>
        {!ghost && (
          <>
            <div className="edge edge-start" title="Drag to trim the start" />
            <div className="edge edge-end" title="Drag to resize; past the loop's end it repeats" />
          </>
        )}
      </div>
    );
  },
  // The rename callback changes every render; only re-render for real changes.
  (a, b) =>
    a.clip === b.clip &&
    a.pattern === b.pattern &&
    a.songKey === b.songKey &&
    a.keyChanges === b.keyChanges &&
    a.k === b.k &&
    a.color === b.color &&
    a.drum === b.drum &&
    a.linked === b.linked &&
    a.dim === b.dim &&
    a.selected === b.selected &&
    a.ghost === b.ghost &&
    a.dragging === b.dragging &&
    a.renaming === b.renaming &&
    a.editing === b.editing,
);
