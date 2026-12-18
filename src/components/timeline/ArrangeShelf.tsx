import { toggleLoopsPanel, togglePlayPanel, useView } from "../../state/view";
import { ListIcon, SignalIcon } from "../Icons";
import { ShelfButton } from "../ToolShelf";
import { t } from "../../i18n";

/** The arrangement's shelf, down its right edge like the piano roll's: the Loops and Play mode panels. Dragging needs no tool (useLaneGestures.ts). */
export function ArrangeShelf() {
  const loopsPanel = useView((s) => s.loopsPanel);
  const playPanel = useView((s) => s.playPanel);
  return (
    <div className="tool-shelf arrange-shelf" role="toolbar" aria-label={t("Arrangement tools")} aria-orientation="vertical">
      <ShelfButton label={t("Loops")} hint={t("Every loop in the song; drag one onto a track to place it")} active={loopsPanel} onClick={toggleLoopsPanel}>
        <ListIcon size={15} />
      </ShelfButton>
      <ShelfButton label={t("Play mode")} hint={t("Fire signals and move parameters, as a game would")} active={playPanel} onClick={togglePlayPanel}>
        <SignalIcon size={15} />
      </ShelfButton>
    </div>
  );
}
