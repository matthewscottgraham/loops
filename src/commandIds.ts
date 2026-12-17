// The commands the native menu (src-tauri/src/lib.rs) and the Rust side can
// send to the UI. Kept free of imports so tests can check it against the Rust.

/** Every command id the menu (or the Rust side) can send. Menu ids must be listed here; commands.test.ts checks. */
export const COMMAND_IDS = [
  "undo",
  "redo",
  "duplicate",
  "split",
  "make-unique",
  "extract-loop",
  "select-all",
  "new",
  "open",
  "save",
  "save-as",
  "import-midi",
  "import-tuxguitar",
  "import-from-project",
  "song-new",
  "song-duplicate",
  "song-rename",
  "song-delete",
  "song-next",
  "song-previous",
  "song-import",
  "export-midi",
  "export-project",
  "export-loop",
  "export-region",
  "export-audio",
  "export-loop-audio",
  "export-region-audio",
  "clear-recent",
  "choose-soundfont",
  "bundled-soundfont",
  "appearance-system",
  "appearance-light",
  "appearance-dark",
  "acknowledgements",
  "check-updates",
  "shortcuts",
  "quit",
  // Sent by the Rust side, not a menu item.
  "close-requested",
  "open-pending",
] as const;

export type CommandId = (typeof COMMAND_IDS)[number];
