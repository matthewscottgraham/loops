// A copied loop whose source (in another song) has changed: says so, and
// updates it on a click. Shown in the Loops panel and the piano roll.

import { loopSourceInfo, updateLoopFromSource, useSongs } from "../state/songs";
import type { Pattern } from "../model/types";
import { t } from "../i18n";

export function SourceBadge({ pattern, compact = false }: { pattern: Pattern; compact?: boolean }) {
  // Other songs change when switching or copying into them.
  useSongs((s) => s.entries);
  const info = loopSourceInfo(pattern);
  if (!info?.changed) return null;
  return (
    <button
      type="button"
      className="source-badge"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        updateLoopFromSource(pattern.id);
      }}
      title={t("Changed in “{songName}”. Update takes its notes again, replacing edits made here.", { songName: info.songName })}
      aria-label={t("Changed in {songName}: update this loop", { songName: info.songName })}
    >
      {compact ? t("Update") : <>{t("Changed in “{songName}”", { songName: info.songName })} · <strong>{t("Update")}</strong></>}
    </button>
  );
}
