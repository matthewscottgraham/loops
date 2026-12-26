import { Acknowledgements } from "./components/Acknowledgements";
import { Shortcuts } from "./components/Shortcuts";
import { HelpCard } from "./components/HelpCard";
import { SettingsCard } from "./components/SettingsCard";
import { StartScreen } from "./components/StartScreen";
import { AudioExportDialog } from "./components/AudioExportDialog";
import { ImportProjectDialog } from "./components/ImportProjectDialog";
import { SelectionBar } from "./components/CommandBar";
import { shareInsteadOfSave } from "./files/io";
import { PianoRoll } from "./components/PianoRoll";
import { Timeline } from "./components/Timeline";
import { Transport } from "./components/Transport";
import { UpdateNotice } from "./components/UpdateNotice";
import { useView } from "./state/view";
import "./styles.css";

// The app's frame. Commands, shortcuts and other global wiring are set up
// once by startup.ts (see commands.ts and keyboard.ts).

export default function App() {
  const shortcutsOpen = useView((s) => s.shortcutsOpen);
  const acknowledgementsOpen = useView((s) => s.acknowledgementsOpen);
  const settingsOpen = useView((s) => s.settingsOpen);
  const helpOpen = useView((s) => s.helpOpen);

  return (
    <div className="app">
      <Transport />
      <Timeline />
      <PianoRoll />
      {/* iPhone/iPad: no keyboard or right-click, so selections get an edit bar. */}
      {shareInsteadOfSave && <SelectionBar />}
      {shortcutsOpen && <Shortcuts />}
      {settingsOpen && <SettingsCard />}
      {helpOpen && <HelpCard />}
      {acknowledgementsOpen && <Acknowledgements />}
      <StartScreen />
      <AudioExportDialog />
      <ImportProjectDialog />
      <UpdateNotice />
    </div>
  );
}
