// The track header column's right edge: drag to widen or narrow it,
// double-click for the default width, or focus it and use the arrow keys.

import { useRef } from "react";
import { MAX_WIDTH, MIN_WIDTH, setHeaderWidth } from "../../state/trackHeaders";
import { t } from "../../i18n";

const KEY_STEP = 16;

export function HeaderResize({ width }: { width: number }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      className="header-resize"
      style={{ left: width - 3 }}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Track header width")}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      title={t("Drag to resize the track headers; double-click for the usual width")}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current) setHeaderWidth(drag.current.width + e.clientX - drag.current.x);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => setHeaderWidth(null)}
      onKeyDown={(e) => {
        const by = e.key === "ArrowLeft" ? -KEY_STEP : e.key === "ArrowRight" ? KEY_STEP : 0;
        if (!by) return;
        e.preventDefault();
        e.stopPropagation();
        setHeaderWidth(width + by);
      }}
    />
  );
}
