import { setTool, toggleLoopsPanel, useView } from "../../state/view";
import { HandIcon, ListIcon, PointerIcon } from "../Icons";
import { ShelfButton } from "../ToolShelf";

/** The arrangement's tools, down its left edge like the piano roll's. */
export function ArrangeShelf() {
  const tool = useView((s) => s.tool);
  const loopsPanel = useView((s) => s.loopsPanel);
  return (
    <div className="tool-shelf arrange-shelf" role="toolbar" aria-label="Arrangement tools" aria-orientation="vertical">
      <ShelfButton label="Pan" hint="Drag to scroll the song; tap a clip to select it, then drag it" active={tool === "pan"} onClick={() => setTool("pan")}>
        <HandIcon size={15} />
      </ShelfButton>
      <ShelfButton label="Select" hint="Drag across clips to select them" active={tool === "select"} onClick={() => setTool("select")}>
        <PointerIcon size={15} />
      </ShelfButton>
      <span className="shelf-sep" />
      <ShelfButton label="Loops" hint="Every loop in the song; drag one onto a track to place it" active={loopsPanel} onClick={toggleLoopsPanel}>
        <ListIcon size={15} />
      </ShelfButton>
    </div>
  );
}
