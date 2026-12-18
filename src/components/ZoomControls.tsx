import { FitIcon, ZoomInIcon, ZoomOutIcon } from "./Icons";
import { t } from "../i18n";

interface Props {
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  /** What "fit" fits, for its tooltip ("the song", "the loop"). */
  /** What fitting does, as in "Zoom to fit the song". */
  fit: string;
  className?: string;
}

/** Horizontal zoom: out, fit, in. Sits in the bottom-right corner of an editor. */
export function ZoomControls({ onZoomOut, onZoomIn, onFit, fit, className = "" }: Props) {
  return (
    <div className={`zoom-controls segmented ${className}`} role="group" aria-label={t("Zoom")}>
      <button className="small" onClick={onZoomOut} title={t("Zoom out (⌘-scroll)")} aria-label={t("Zoom out")}>
        <ZoomOutIcon size={13} />
      </button>
      <button className="small" onClick={onFit} title={fit} aria-label={fit}>
        <FitIcon size={13} />
      </button>
      <button className="small" onClick={onZoomIn} title={t("Zoom in (⌘-scroll)")} aria-label={t("Zoom in")}>
        <ZoomInIcon size={13} />
      </button>
    </div>
  );
}
