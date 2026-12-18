// App commands: what the native menu sends (src-tauri/src/lib.rs, build_menu),
// what ⌘-keys run in the browser preview, and the Editor that edit commands
// act on (notes when the piano roll has focus, otherwise clips).

import { songCommands } from "./state/songCommands";
import type { CommandId } from "./commandIds";
import { automationEdits, automationFocused } from "./state/automation";
import { openAcknowledgements } from "./components/Acknowledgements";
import { toggleShortcuts } from "./components/Shortcuts";
import { toggleHelp } from "./components/HelpCard";
import { toggleSettings } from "./components/SettingsCard";
import { clipEdits } from "./state/clipEdits";
import { fileCommands } from "./state/document";
import { useProject } from "./state/project";
import { loopShown, noteEdits } from "./state/roll";
import { soundfontCommands } from "./state/soundfont";
import { useView } from "./state/view";
import { toggleTrackHeaders } from "./state/trackHeaders";
import { setAppearance } from "./theme/applyTheme";
import { checkForUpdates } from "./state/updates";

export { COMMAND_IDS, type CommandId } from "./commandIds";

/** File → Open Recent items are "recent:<index>". */
const RECENT_PREFIX = "recent:";

/** Selection editing, the same for notes and clips. Each returns whether it did anything. */
export interface Editor {
  copy(): boolean;
  cut(): boolean;
  paste(): boolean;
  deleteSelected(): boolean;
  selectAll(): void;
  duplicate(): void;
  makeUnique(): void;
}

const noteEditor: Editor = {
  copy: noteEdits.copy,
  cut: noteEdits.cut,
  paste: noteEdits.paste,
  deleteSelected: noteEdits.deleteSelected,
  selectAll: noteEdits.selectAll,
  duplicate: noteEdits.duplicate,
  makeUnique: noteEdits.makeUnique,
};

const clipEditor: Editor = {
  copy: clipEdits.copy,
  cut: clipEdits.cut,
  paste: () => clipEdits.paste(),
  deleteSelected: clipEdits.deleteSelected,
  selectAll: clipEdits.selectAll,
  duplicate: clipEdits.duplicateSelected,
  makeUnique: clipEdits.makeUniqueSelected,
};

const automationEditor: Editor = {
  copy: automationEdits.copy,
  cut: automationEdits.cut,
  paste: () => automationEdits.paste(),
  deleteSelected: automationEdits.deleteSelected,
  selectAll: automationEdits.selectAll,
  duplicate: automationEdits.duplicate,
  makeUnique: automationEdits.makeUnique,
};

export const rollFocused = () => useView.getState().focus === "roll" && loopShown();

/** What edit commands act on right now. */
export const editor = (): Editor => (rollFocused() ? noteEditor : automationFocused() && !loopShown() ? automationEditor : clipEditor);

// Sliders keep focus after a drag; only text entry should swallow shortcuts.
export const isTyping = (t: EventTarget | null) =>
  (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox") ||
  t instanceof HTMLTextAreaElement ||
  t instanceof HTMLSelectElement ||
  (t instanceof HTMLElement && t.isContentEditable);

const COMMANDS: Record<CommandId, () => unknown> = {
  undo: () => useProject.getState().undo(),
  redo: () => useProject.getState().redo(),
  duplicate: () => editor().duplicate(),
  split: clipEdits.splitSelected,
  "make-unique": () => editor().makeUnique(),
  "extract-loop": fileCommands.extractLoop,
  "select-all": () => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement && isTyping(el)) el.select();
    else editor().selectAll();
  },
  new: fileCommands.newProject,
  open: fileCommands.open,
  save: fileCommands.save,
  "save-as": fileCommands.saveAs,
  "import-midi": fileCommands.importMidi,
  "import-from-project": fileCommands.importFromProject,
  "song-new": songCommands.add,
  "song-duplicate": songCommands.duplicate,
  "song-rename": () => void songCommands.rename(),
  "song-delete": () => void songCommands.remove(),
  "song-next": songCommands.next,
  "song-previous": songCommands.previous,
  "song-import": () => void songCommands.importFromSong(),
  "export-midi": fileCommands.exportMidi,
  "export-project": fileCommands.exportProject,
  "export-bank": fileCommands.exportBank,
  "export-loop": () => fileCommands.exportLoop(),
  "export-region": fileCommands.exportRegion,
  "export-audio": fileCommands.exportAudio,
  "export-loop-audio": () => fileCommands.exportLoopAudio(),
  "export-region-audio": fileCommands.exportRegionAudio,
  "clear-recent": fileCommands.clearRecent,
  "choose-soundfont": soundfontCommands.choose,
  "bundled-soundfont": soundfontCommands.useBundled,
  "appearance-system": () => setAppearance("system"),
  "appearance-light": () => setAppearance("light"),
  "appearance-dark": () => setAppearance("dark"),
  acknowledgements: openAcknowledgements,
  "check-updates": () => checkForUpdates(true),
  shortcuts: toggleShortcuts,
  settings: toggleSettings,
  help: toggleHelp,
  "toggle-track-headers": toggleTrackHeaders,
  quit: fileCommands.quit,
  "close-requested": fileCommands.quit,
  "open-pending": fileCommands.openPending,
};

const isCommandId = (id: string): id is CommandId => Object.prototype.hasOwnProperty.call(COMMANDS, id);

/** Run a command from the native menu (or a ⌘-key in the browser preview). Unknown ids are ignored. */
export function runCommand(id: string) {
  if (id.startsWith(RECENT_PREFIX)) return fileCommands.openRecent(Number(id.slice(RECENT_PREFIX.length)));
  if (isCommandId(id)) return COMMANDS[id]();
}
