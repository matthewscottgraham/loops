import { Shortcuts } from "./components/Shortcuts";
import { AudioExportDialog } from "./components/AudioExportDialog";
import { SelectionBar } from "./components/CommandBar";
import { shareInsteadOfSave } from "./files/io";
import { PianoRoll } from "./components/PianoRoll";
import { Timeline } from "./components/Timeline";
import { Transport } from "./components/Transport";
import { useView } from "./state/view";
import "./styles.css";

// The app's frame. Commands, shortcuts and other global wiring are set up
// once by startup.ts (see commands.ts and keyboard.ts).

export default function App() {
  const shortcutsOpen = useView((s) => s.shortcutsOpen);

  return (
    <div className="app">
      <Transport />
      <Timeline />
      <PianoRoll />
      {/* iPhone/iPad: no keyboard or right-click, so selections get an edit bar. */}
      {shareInsteadOfSave && <SelectionBar />}
      {shortcutsOpen && <Shortcuts />}
      <AudioExportDialog />
    </div>
  );
}
