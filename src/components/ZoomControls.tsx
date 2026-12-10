import { FitIcon, ZoomInIcon, ZoomOutIcon } from "./Icons";

interface Props {
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  /** What "fit" fits, for its tooltip ("the song", "the loop"). */
  fits: string;
  className?: string;
}

/** Horizontal zoom: out, fit, in. Sits in the bottom-right corner of an editor. */
export function ZoomControls({ onZoomOut, onZoomIn, onFit, fits, className = "" }: Props) {
  return (
    <div className={`zoom-controls segmented ${className}`} role="group" aria-label="Zoom">
      <button className="small" onClick={onZoomOut} title="Zoom out (⌘-scroll)" aria-label="Zoom out">
        <ZoomOutIcon size={13} />
      </button>
      <button className="small" onClick={onFit} title={`Zoom to fit ${fits}`} aria-label={`Zoom to fit ${fits}`}>
        <FitIcon size={13} />
      </button>
      <button className="small" onClick={onZoomIn} title="Zoom in (⌘-scroll)" aria-label="Zoom in">
        <ZoomInIcon size={13} />
      </button>
    </div>
  );
}
