// What the UI needs from the platform for files and dialogs. Implemented
// natively (Rust, via Tauri) in the app and with browser equivalents in the
// browser preview; see ./index.ts for which one is used.

import { t } from "../../i18n";
/** "projectCopy" is a project to send, not the one being worked on. */
export type FileKind = "project" | "projectCopy" | "midi" | "audio" | "bank";

export interface OpenedFile {
  /** Null in the browser preview, which can't write back to a file. */
  path: string | null;
  /** File name without extension. */
  name: string;
  /** Fingerprint of the contents, to notice changes made outside the app (null in the browser preview). */
  version: string | null;
  /** A project package: `bytes` are its files as JSON (projectPackage.ts PackageFiles). */
  package?: boolean;
  bytes: Uint8Array;
}

export interface SavedFile {
  path: string;
  version: string;
}

/** A save was refused: the file was changed outside the app since it was read or written. */
export class ChangedOutsideError extends Error {
  constructor() {
    super(t("The file was changed outside Crusty Loops."));
  }
}

/** The save-changes question, already in the language in use. */
export interface UnsavedQuestion {
  title: string;
  message: string;
  save: string;
  discard: string;
  cancel: string;
}

export type UnsavedChoice = "save" | "discard" | "cancel";

/** A copy of an unsaved project, kept until it's saved or discarded. */
export interface Recovered {
  name: string;
  /** The project's file, if it had one. */
  path: string | null;
  /** The version of that file the changes were made to, if known. */
  version: string | null;
  /** When the copy was made (ms since 1970). */
  savedAt: number;
  bytes: Uint8Array;
}

/** A project in File → Open Recent, for the start screen. */
export interface RecentProject {
  path: string;
  /** The file's name without its extension. */
  name: string;
  /** The folder it's in, with the home folder as `~`. */
  folder: string;
  /** It isn't where it was, so opening it would fail. */
  missing: boolean;
}

export interface FileIO {
  /**
   * Whether a save writes a real file that later saves overwrite (the app).
   * False in the browser preview, where every save downloads a new copy.
   */
  readonly canSaveInPlace: boolean;
  /** Whether new projects are packages (the Mac, where Finder shows one as a single item). */
  readonly makesPackages: boolean;

  /** Ask for a file to open; null if cancelled. */
  openFile(kind: FileKind): Promise<OpenedFile | null>;
  /** The next file opened from Finder, if any (always null in the browser). */
  takeOpenedFile(): Promise<OpenedFile | null>;
  /**
   * Save to `path` if known, otherwise ask where. Returns null if cancelled
   * (or not known, in the browser). With `replaces`, throws
   * ChangedOutsideError rather than write over any other version.
   */
  saveFile(kind: FileKind, path: string | null, suggestedName: string, bytes: Uint8Array, replaces?: string | null): Promise<SavedFile | null>;
  /** Save a project as a package: text by file name. Otherwise as saveFile. */
  savePackage(path: string | null, suggestedName: string, files: Record<string, string>, replaces?: string | null): Promise<SavedFile | null>;
  /** The open project's file, if it's no longer version `known` (null too if it's gone). */
  readIfChanged(path: string, known: string): Promise<OpenedFile | null>;
  /** Open the `index`th entry of File → Open Recent (always null in the browser). */
  openRecent(index: number): Promise<OpenedFile | null>;
  /** File → Open Recent, newest first, by the same indices as openRecent (empty in the browser). */
  listRecent(): Promise<RecentProject[]>;
  /** Take the `index`th entry off the list; the file itself is left alone. */
  forgetRecent(index: number): Promise<void>;
  clearRecent(): Promise<void>;

  /** "Save changes?" before something that would lose them; `question` says what (see unsavedQuestion). */
  askUnsaved(question: UnsavedQuestion): Promise<UnsavedChoice>;
  showMessage(title: string, message: string, error?: boolean): Promise<void>;
  /**
   * A two-button question; true for `ok`. `destructive`: `ok` can't be
   * undone, so `cancel` is the default button (Return keeps things as they are).
   */
  ask(title: string, message: string, ok: string, cancel: string, destructive?: boolean): Promise<boolean>;

  /** Window title and unsaved-changes flag. */
  setDocument(title: string, dirty: boolean): Promise<void>;
  /** Quit without asking again (unsaved changes were already dealt with). */
  exitApp(): Promise<void>;

  // Crash recovery.
  writeRecovery(name: string, path: string | null, version: string | null, bytes: Uint8Array): Promise<void>;
  clearRecovery(): Promise<void>;
  /** The copy left by a session that didn't end normally, if any. */
  takeRecovery(): Promise<Recovered | null>;
}
