import { toggleLoopsPanel, useView } from "../../state/view";
import { ListIcon } from "../Icons";
import { ShelfButton } from "../ToolShelf";

/** The arrangement's shelf, down its right edge like the piano roll's: the Loops panel. Dragging needs no tool (useLaneGestures.ts). */
export function ArrangeShelf() {
  const loopsPanel = useView((s) => s.loopsPanel);
  return (
    <div className="tool-shelf arrange-shelf" role="toolbar" aria-label="Arrangement tools" aria-orientation="vertical">
      <ShelfButton label="Loops" hint="Every loop in the song; drag one onto a track to place it" active={loopsPanel} onClick={toggleLoopsPanel}>
        <ListIcon size={15} />
      </ShelfButton>
    </div>
  );
}
