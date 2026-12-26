// The open document: where it lives on disk, whether it has unsaved
// changes, autosave, and the File menu commands.

import { create } from "zustand";
import { bankContent } from "../files/bankExport";
import { exportLoopMidi, exportMidi } from "../files/midiExport";
import { exportModel } from "../files/exportModel";
import { compileAudition } from "../model/compile";
import { makeAndExportBank, renderAndExport } from "./audioExport";
import type { ImportResult } from "../files/importCommon";
import { importMidi } from "../files/midiImport";
import type { FileKind, OpenedFile, UnsavedQuestion } from "../files/io";
import { msg, t, useLanguage } from "../i18n";
import { ChangedOutsideError, exportFile, fileIO, shareInsteadOfSave } from "../files/io";
import { askName } from "../files/askName";
import { newProject, parseDocument, serializeDocument } from "../files/projectFile";
import { packageFiles, parsePackage, type SongFiles } from "../files/projectPackage";
import { extractLoop } from "../model/clips";
import { singleSongDocument } from "../model/songs";
import { tickToBar } from "../model/time";
import type { LoopsDocument, Project } from "../model/types";
import { newId } from "../model/types";
import { selectedClips } from "./clipEdits";
import { firstSongName, useProject } from "./project";
import { closeRoll, useRoll } from "./roll";
import { seek, stop, stopAudition, useTransport } from "./transport";
import { selectClips, useView } from "./view";
import { beginProjectImport } from "./projectImport";
import { currentDocument, currentSongs, loadDocument, useSongs } from "./songs";
import { resetParameterValues } from "./parameters";
import { dismissStartScreen, showStartScreen } from "./startScreen";

interface DocumentState {
  /** File the project was opened from or saved to (null: never saved). */
  path: string | null;
  /** The version of that file last read or written, to notice changes made outside the app. */
  version: string | null;
  /** The project is a package (a folder), with these song files; null for a single file. */
  songFiles: SongFiles | null;
  name: string;
  /** The songs as last saved or opened; anything else is unsaved. */
  saved: LoopsDocument;
}

export const useDocument = create<DocumentState>()(() => ({
  path: null,
  version: null,
  songFiles: null,
  name: t("Untitled"),
  saved: currentDocument(),
}));

/** Matches nothing: the document is unsaved until it's written (imports, recoveries). */
const NEVER_SAVED: LoopsDocument = { songs: [], activeSongId: "" };

/** Unsaved: a song edited, added, removed, renamed or moved, or a parameter changed, since the last save. Switching songs isn't an edit. */
export function isDirty(): boolean {
  const { songs: saved, parameters, signals } = useDocument.getState().saved;
  const live = useSongs.getState();
  const changed = <T,>(a: T[] | undefined, b: T[]) => (a ?? []) !== b && ((a?.length ?? 0) > 0 || b.length > 0);
  if (changed(parameters, live.parameters) || changed(signals, live.signals)) return true;
  const now = currentSongs();
  return now.length !== saved.length || now.some((s, i) => s.id !== saved[i].id || s.name !== saved[i].name || s.project !== saved[i].project);
}

let busy = false;
/** One file command at a time (dialogs are modal). */
async function exclusive(fn: () => Promise<void>) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (e) {
    await fileIO.showMessage(t("Something went wrong"), e instanceof Error ? e.message : String(e), true);
  } finally {
    busy = false;
  }
}

/** Whether the project can be written without asking where: it has a file, or (iPhone/iPad) gets one in the app's folder. */
const savesItself = () => fileIO.canSaveInPlace && (useDocument.getState().path !== null || namesInApp());

/** What would lose unsaved changes. */
type UnsavedAction = "new" | "open" | "import" | "update" | "quit";

const UNSAVED_MESSAGES: Record<UnsavedAction, string> = {
  new: msg("Your changes will be lost if you don't save them before you start a new project."),
  open: msg("Your changes will be lost if you don't save them before you open another project."),
  import: msg("Your changes will be lost if you don't save them before you import."),
  update: msg("Your changes will be lost if you don't save them before you update and restart."),
  quit: msg("Your changes will be lost if you don't save them before you quit."),
};

/** The save-changes question about `name` before `action`, in the language in use. */
export function unsavedQuestion(name: string, action: UnsavedAction): UnsavedQuestion {
  return { title: t("Save changes to “{name}”?", { name }), message: t(UNSAVED_MESSAGES[action]), save: t("Save"), discard: t("Don't Save"), cancel: t("Cancel") };
}

/** Deal with unsaved changes before `action`: save them if autosave would have, otherwise ask. False means stop. */
async function settleUnsaved(action: UnsavedAction): Promise<boolean> {
  if (!isDirty()) return true;
  if (savesItself()) {
    try {
      if (await saveTo(useDocument.getState().path, false)) return true;
    } catch (e) {
      console.warn("save failed", e); // ask instead: choosing Save says what's wrong
    }
  }
  const choice = await fileIO.askUnsaved(unsavedQuestion(useDocument.getState().name, action));
  if (choice === "cancel") return false;
  if (choice === "save") return saveTo(useDocument.getState().path);
  return true;
}

interface SavedAt {
  path: string | null;
  version: string | null;
  songFiles: SongFiles | null;
}
const NOWHERE: SavedAt = { path: null, version: null, songFiles: null };

/** Replace every song, named `name` (clears undo history and selections, stops playback). */
async function replaceDocument(doc: LoopsDocument, name: string, at: SavedAt = NOWHERE) {
  // Whatever brought a project in (new, open, recent, import, recovery), the start screen's work is done.
  dismissStartScreen();
  await stopAudition();
  if (useTransport.getState().playing) await stop();
  closeRoll();
  selectClips([]);
  resetParameterValues();
  const active = doc.songs.find((s) => s.id === doc.activeSongId) ?? doc.songs[0];
  useView.setState({ selectedTrackId: active.project.tracks[0]?.id ?? null });
  loadDocument(doc);
  useDocument.setState({ ...at, name, saved: currentDocument() });
  await seek(0);
}

/** One song as a whole new document. */
const replaceProject = (project: Project) => replaceDocument(singleSongDocument(project), project.name);

/** The iOS app saves into its own Documents folder with no system dialog (files.rs), so names are asked for in the app. */
const namesInApp = () => fileIO.canSaveInPlace && shareInsteadOfSave;
const encode = (doc: LoopsDocument) => new TextEncoder().encode(serializeDocument(doc));
/** A saved file's name, without folder or extension. */
const fileNameOf = (path: string) => path.split("/").pop()!.replace(/\.(loops|17t)$/i, "");

/**
 * Write `doc` where it's kept, as what it is there: a package or a single
 * file. With no path it asks where, and the Mac makes a package. Null if cancelled.
 */
async function writeDocument(doc: LoopsDocument, name: string, at: SavedAt): Promise<(SavedAt & { path: string }) | null> {
  const fileName = `${safeName(name)}.loops`;
  if (at.path ? at.songFiles : fileIO.makesPackages) {
    const { files, songFiles } = packageFiles(doc, at.songFiles ?? {});
    const saved = await fileIO.savePackage(at.path, fileName, files, at.version);
    return saved && { path: saved.path, version: saved.version, songFiles };
  }
  const saved = await fileIO.saveFile("project", at.path, fileName, encode(doc), at.version);
  return saved && { path: saved.path, version: saved.version, songFiles: null };
}

/**
 * Write the project. `path` null asks where (on iPhone/iPad, for a name)
 * unless `ask` is false: autosave keeps the current name. A file changed
 * outside the app isn't written over without asking; loading it instead also
 * settles what was unsaved. Returns false if cancelled.
 */
async function saveTo(path: string | null, ask = true): Promise<boolean> {
  let { name } = useDocument.getState();
  if (!path && ask && namesInApp()) {
    const picked = await askName(t("Save As"), name);
    if (!picked) return false;
    name = safeName(picked);
  }
  const doc = currentDocument();
  const { songFiles } = useDocument.getState();
  const write = (replaces: string | null) => writeDocument(doc, name, { path, version: replaces, songFiles });
  let written;
  try {
    written = await write(useDocument.getState().version);
  } catch (e) {
    if (!(e instanceof ChangedOutsideError)) throw e;
    const replace = await fileIO.ask(t("“{name}” was changed outside Crusty Loops", { name }), t("Reload it and lose your unsaved changes, or save over it?"), t("Save Over It"), t("Reload"), true);
    if (!replace) return reloadChanged();
    written = await write(null);
  }
  if (!written) {
    // The browser preview downloads a copy; count that as saved.
    if (!path && !fileIO.canSaveInPlace) useDocument.setState({ saved: doc });
    return false;
  }
  // The name follows the file; it isn't an undoable edit.
  useDocument.setState({ ...written, name: fileNameOf(written.path), saved: doc });
  return true;
}

/** Load the project's file again if it was changed outside the app, staying on the same song. False if it can't be read. */
async function reloadChanged(quiet = false): Promise<boolean> {
  const { path, version } = useDocument.getState();
  if (!path || !version) return false;
  const f = await fileIO.readIfChanged(path, version);
  if (!f) return !isDirty();
  // Edited while the file was being read: the next save asks which to keep.
  if (quiet && isDirty()) return false;
  let doc: LoopsDocument;
  let songFiles: SongFiles | null;
  try {
    ({ doc, songFiles } = readDocument(f));
  } catch (e) {
    if (!quiet) await fileIO.showMessage(t("Couldn't reload the project"), e instanceof Error ? e.message : String(e), true);
    return false;
  }
  const { activeId } = useSongs.getState();
  if (doc.songs.some((s) => s.id === activeId)) doc = { ...doc, activeSongId: activeId };
  await replaceDocument(doc, f.name, { path, version: f.version, songFiles });
  return true;
}

/**
 * Back in the app: pick up changes made to the file outside it (git, another
 * editor). With unsaved changes here, the next save asks instead. A file that
 * can't be read (half-way through a merge, say) is left until it can.
 */
function watchFile() {
  const check = async () => {
    if (busy || isDirty()) return;
    busy = true;
    try {
      await reloadChanged(true);
    } catch (e) {
      console.warn("couldn't check the project's file", e);
    } finally {
      busy = false;
    }
  };
  window.addEventListener("focus", check);
}

const newProjectContent = (name: string): Project => newProject(name);

/** A name that's safe as a file name. */
/** The loop region and its bars ("bars 5-8"), or null (after saying how to mark one). */
async function loopRegionToExport(): Promise<{ range: { startTick: number; endTick: number }; bars: string } | null> {
  const p = useProject.getState().project;
  const lr = p.loopRegion;
  if (!lr || lr.endTick <= lr.startTick) {
    await fileIO.showMessage(t("Export loop region"), t("First mark the bars to export: drag in the loop strip above the bar numbers."));
    return null;
  }
  const first = tickToBar(p.ppq, p.meterMap, lr.startTick) + 1;
  const last = tickToBar(p.ppq, p.meterMap, lr.endTick - 1) + 1;
  return { range: { startTick: lr.startTick, endTick: lr.endTick }, bars: first === last ? `bar ${first}` : `bars ${first}-${last}` };
}

const safeName = (s: string) => s.replace(/[/:\\]/g, "-").trim() || t("Untitled");

type Parser = (bytes: Uint8Array, name: string) => ImportResult;

/** Load an imported song as a new, unsaved project. */
async function loadImported(f: OpenedFile, what: string, parse: Parser) {
  let result: ImportResult;
  try {
    result = parse(f.bytes, f.name);
  } catch (e) {
    await fileIO.showMessage(t("Couldn't import {what}", { what }), e instanceof Error ? e.message : String(e), true);
    return;
  }
  await replaceProject(result.project);
  useDocument.setState({ saved: NEVER_SAVED });
  if (result.warnings.length) await fileIO.showMessage(t("Imported “{file}”", { file: f.name }), result.warnings.join("\n\n"));
}

/** Import a song file as a new, unsaved project. */
const importSong = (kind: FileKind, what: string, parse: Parser) =>
  exclusive(async () => {
    if (!(await settleUnsaved("import"))) return;
    const f = await fileIO.openFile(kind);
    if (f) await loadImported(f, what, parse);
  });

/** The songs in an opened file or package. */
function readDocument(f: Pick<OpenedFile, "bytes" | "name" | "package">): { doc: LoopsDocument; songFiles: SongFiles | null } {
  const text = new TextDecoder().decode(f.bytes);
  return f.package ? parsePackage(JSON.parse(text), f.name) : { doc: parseDocument(text, f.name), songFiles: null };
}

async function loadProjectFile(f: OpenedFile) {
  const { doc, songFiles } = readDocument(f);
  await replaceDocument(doc, f.name, { path: f.path, version: f.version, songFiles });
}

/** The song files of the package a recovered project came from (the recovery copy is one file), or null if it wasn't a package. */
async function songFilesAt(path: string | null): Promise<SongFiles | null> {
  const f = path === null ? null : await fileIO.readIfChanged(path, "");
  if (!f?.package) return null;
  try {
    return readDocument(f).songFiles;
  } catch {
    return {}; // Unreadable now: songs get files named after them.
  }
}

/** Files opened from Finder: projects open, MIDI files import. */
const openPending = () => exclusive(loadPending);

async function loadPending() {
  for (let f = await fileIO.takeOpenedFile(); f; f = await fileIO.takeOpenedFile()) {
    const ext = (f.path ?? "").split(".").pop()?.toLowerCase();
    if (ext === "mid" || ext === "midi") {
      if (await settleUnsaved("import")) await loadImported(f, t("a MIDI file"), importMidi);
    } else if (await settleUnsaved("open")) {
      await loadProjectFile(f);
    }
  }
}

/** A recovery copy is on disk, to remove once nothing is unsaved. */
let recoveryKept = false;

/** If the last session didn't quit normally, offer its unsaved changes. */
async function offerRecovery() {
  const r = await fileIO.takeRecovery();
  if (!r) return;
  const when = new Date(r.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const recover = await fileIO.ask(
    t("Recover unsaved changes to “{name}”?", { name: r.name }),
    t("Crusty Loops didn't quit normally last time. A copy of “{name}” with unsaved changes was kept ({when}).", { name: r.name, when }),
    t("Recover"),
    t("Discard"),
  );
  if (recover) {
    try {
      await replaceDocument(readDocument(r).doc, r.name, { path: r.path, version: r.version, songFiles: await songFilesAt(r.path) });
      // Still unsaved: autosave writes it back to its file, or Save asks where.
      useDocument.setState({ saved: NEVER_SAVED });
      recoveryKept = true; // only now: loading it counts as saved for a moment
      return;
    } catch (e) {
      await fileIO.showMessage(t("Couldn't recover the project"), e instanceof Error ? e.message : String(e), true);
    }
  }
  await fileIO.clearRecovery();
}

/**
 * Keep a recovery copy of the project while it has unsaved changes, written
 * shortly after edits (at most every couple of seconds), and remove it once
 * the changes are saved or discarded.
 */
function keepRecoveryCopy() {
  const DELAY_MS = 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let written: string | null = null;
  const write = () => {
    timer = undefined;
    if (!isDirty()) return;
    const text = serializeDocument(currentDocument());
    if (text === written) return;
    written = text;
    recoveryKept = true;
    const { name, path, version } = useDocument.getState();
    fileIO.writeRecovery(name, path, version, new TextEncoder().encode(text)).catch((e) => console.warn("recovery copy failed", e));
  };
  const changed = () => {
    if (isDirty()) {
      timer ??= setTimeout(write, DELAY_MS);
    } else {
      clearTimeout(timer);
      timer = undefined;
      written = null;
      if (recoveryKept) {
        recoveryKept = false;
        fileIO.clearRecovery().catch(() => {});
      }
    }
  };
  useProject.subscribe(changed);
  useSongs.subscribe(changed);
  useDocument.subscribe(changed);
}

/**
 * Autosave: shortly after edits, write the project back to its file. On
 * iPhone/iPad a project that has no file yet (imported, recovered) gets one
 * in the app's Documents folder under its name (a name already taken gets a
 * number, so nothing is overwritten). On the Mac that takes a save dialog, so
 * such a project waits for Save, with the recovery copy kept meanwhile. If a
 * save fails it says so once, and tries again after each edit.
 */
function autoSave() {
  const DELAY_MS = 1500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failed = false;
  const write = async () => {
    timer = undefined;
    if (!isDirty() || !savesItself()) return;
    // A file dialog is open (or another save is running): try again after it.
    if (busy) return void (timer = setTimeout(write, DELAY_MS));
    busy = true;
    try {
      await saveTo(useDocument.getState().path, false);
      failed = false;
    } catch (e) {
      // The title keeps "Edited", and the recovery copy has the changes.
      console.warn("autosave failed", e);
      if (!failed) await fileIO.showMessage(t("Couldn't save “{name}”", { name: useDocument.getState().name }), e instanceof Error ? e.message : String(e), true);
      failed = true;
    } finally {
      busy = false;
    }
  };
  const changed = () => {
    if (isDirty() && savesItself()) timer ??= setTimeout(write, DELAY_MS);
  };
  useProject.subscribe(changed);
  useSongs.subscribe(changed);
  useDocument.subscribe(changed);
}

export const fileCommands = {
  /** A new project, named first and written straight away, so autosave has a file to keep up to date. */
  newProject: () =>
    exclusive(async () => {
      if (!(await settleUnsaved("new"))) return;
      let name = t("Untitled");
      // The Mac's save dialog asks for the name itself.
      if (!fileIO.canSaveInPlace || namesInApp()) {
        const picked = await askName(t("New Project"), name, t("Create"));
        if (!picked) return;
        name = safeName(picked);
      }
      const project = newProjectContent(name);
      // The browser preview has nowhere to write; its Save downloads a copy.
      const doc = singleSongDocument(project, firstSongName());
      if (!fileIO.canSaveInPlace) return replaceDocument(doc, name);
      const at = await writeDocument(doc, name, NOWHERE);
      if (at) await replaceDocument(doc, fileNameOf(at.path), at);
    }),

  open: () =>
    exclusive(async () => {
      if (!(await settleUnsaved("open"))) return;
      const f = await fileIO.openFile("project");
      if (f) await loadProjectFile(f);
    }),

  /** File → Open Recent. */
  openRecent: (index: number) =>
    exclusive(async () => {
      if (!(await settleUnsaved("open"))) return;
      const f = await fileIO.openRecent(index);
      if (f) await loadProjectFile(f);
    }),
  clearRecent: () => void fileIO.clearRecent(),

  save: () => exclusive(async () => void (await saveTo(useDocument.getState().path))),
  saveAs: () => exclusive(async () => void (await saveTo(null))),

  openPending,
  importMidi: () => importSong("midi", t("a MIDI file"), importMidi),

  /** Bring tracks and loops over from another project, into this one (ImportProjectDialog). */
  importFromProject: () =>
    exclusive(async () => {
      const f = await fileIO.openFile("project");
      if (!f) return;
      let source: LoopsDocument;
      try {
        source = readDocument(f).doc;
      } catch (e) {
        await fileIO.showMessage(t("Couldn't import from that project"), e instanceof Error ? e.message : String(e), true);
        return;
      }
      beginProjectImport(source, f.name);
    }),

  /** A copy of the project as one .loops file, to send: through the share sheet on iPhone/iPad (e.g. AirDrop it to the Mac), saved elsewhere. */
  exportProject: () =>
    exclusive(async () => {
      const { name } = useDocument.getState();
      // On the Mac, not the name of the package it's likely to be saved beside.
      await exportFile("projectCopy", `${fileIO.makesPackages ? t("{name} (single file)", { name: safeName(name) }) : safeName(name)}.loops`, encode(currentDocument()));
    }),

  exportMidi: () =>
    exclusive(async () => {
      const project = useProject.getState().project;
      if (!project.clips.length) {
        await fileIO.showMessage(t("Nothing to export"), t("The project has no clips yet."));
        return;
      }
      await exportFile("midi", `${safeName(useDocument.getState().name)}.mid`, exportMidi(project));
    }),

  /** One pass of a loop as its own MIDI file: the clip open in the piano roll, else the selected one. */
  exportLoop: (clipId?: string) =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const id = clipId ?? useRoll.getState().clipId ?? selectedClips()[0];
      const bytes = id ? exportLoopMidi(p, id) : null;
      if (!bytes) {
        await fileIO.showMessage(t("Export loop"), t("Select a clip first."));
        return;
      }
      const clip = p.clips.find((c) => c.id === id)!;
      await exportFile("midi", `${safeName(p.patterns[clip.patternId].name)}.mid`, bytes);
    }),

  /** The bars inside the loop region, all audible tracks. */
  exportRegion: () =>
    exclusive(async () => {
      const region = await loopRegionToExport();
      if (!region) return;
      const p = useProject.getState().project;
      await exportFile("midi", `${safeName(useDocument.getState().name)} (${region.bars}).mid`, exportMidi(p, region.range));
    }),

  /** The song as a WAV file: what you hear, once through, with the reverb tail. */
  exportAudio: () =>
    exclusive(async () => {
      const project = useProject.getState().project;
      if (!project.clips.length) {
        await fileIO.showMessage(t("Nothing to export"), t("The project has no clips yet."));
        return;
      }
      const name = safeName(useDocument.getState().name);
      await renderAndExport({ model: exportModel(project), loopPass: false, title: t("Exporting the song"), fileName: `${name}.wav` });
    }),

  /** One pass of a loop as a WAV file that joins up when repeated (what the piano roll's audition plays). */
  exportLoopAudio: (clipId?: string) =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const id = clipId ?? useRoll.getState().clipId ?? selectedClips()[0];
      const model = id ? compileAudition(p, id) : null;
      if (!model) {
        await fileIO.showMessage(t("Export loop"), t("Select a clip first."));
        return;
      }
      const clip = p.clips.find((c) => c.id === id)!;
      const name = p.patterns[clip.patternId].name;
      await renderAndExport({ model, loopPass: true, title: t("Exporting “{name}”", { name }), fileName: `${safeName(name)}.wav` });
    }),

  /** The bars inside the loop region as a WAV file, with the reverb tail. */
  exportRegionAudio: () =>
    exclusive(async () => {
      const region = await loopRegionToExport();
      if (!region) return;
      const p = useProject.getState().project;
      const name = safeName(useDocument.getState().name);
      await renderAndExport({ model: exportModel(p, region.range), loopPass: false, title: t("Exporting {bars}", { bars: region.bars }), fileName: `${name} (${region.bars}).wav` });
    }),

  /** Every song with the parameters, signals and sounds, as one file for games. */
  exportBank: () => exclusive(() => makeAndExportBank(bankContent(currentDocument()), `${safeName(useDocument.getState().name)}.loopsbank`)),

  /** Cut the loop region out of the selected clips (or the selected track's) as new loops. */
  extractLoop: () =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const lr = p.loopRegion;
      if (!lr || lr.endTick <= lr.startTick) {
        await fileIO.showMessage(t("Extract loop"), t("First mark the bars to extract: drag in the loop strip above the bar numbers."));
        return;
      }
      const overlaps = (c: Project["clips"][number]) => c.startTick < lr.endTick && c.startTick + c.lengthTicks > lr.startTick;
      let ids = selectedClips().filter((id) => overlaps(p.clips.find((c) => c.id === id)!));
      if (!ids.length) {
        const track = useView.getState().selectedTrackId;
        ids = p.clips.filter((c) => c.trackId === track && overlaps(c)).map((c) => c.id);
      }
      if (!ids.length) {
        await fileIO.showMessage(t("Extract loop"), t("Select the clips to extract from: they need to overlap the loop region."));
        return;
      }
      const first = tickToBar(p.ppq, p.meterMap, lr.startTick) + 1;
      const last = tickToBar(p.ppq, p.meterMap, lr.endTick - 1) + 1;
      const range = first === last ? `bar ${first}` : `bars ${first}–${last}`;
      const created = ids.map(() => newId("clip"));
      useProject.getState().edit(t("Extract loop"), (d) => void extractLoop(d, ids, lr.startTick, lr.endTick, (src) => `${src.name} (${range})`.slice(0, 40), created));
      const exists = new Set(useProject.getState().project.clips.map((c) => c.id));
      selectClips(created.filter((id) => exists.has(id)));
    }),

  /** Before installing an update (it restarts the app): settle unsaved changes. False means stop. */
  settleBeforeUpdate: () => settleUnsaved("update"),

  /** Window close / Quit: settle unsaved changes, then quit. */
  quit: () =>
    exclusive(async () => {
      if (await settleUnsaved("quit")) await fileIO.exitApp();
    }),
};

/** Keep the window title and the unsaved-changes flag up to date. */
export function initDocument() {
  let last = "";
  const update = () => {
    const dirty = isDirty();
    const name = useDocument.getState().name;
    const title = dirty ? t("{name} — Edited", { name }) : name;
    const key = `${title}|${dirty}`;
    if (key === last) return;
    last = key;
    fileIO.setDocument(title, dirty);
  };
  update();
  // A project not named yet takes the new language's "Untitled".
  let untitled = t("Untitled");
  useLanguage.subscribe(() => {
    if (useDocument.getState().name === untitled) useDocument.setState({ name: t("Untitled") });
    untitled = t("Untitled");
    update();
  });
  useProject.subscribe(update);
  useSongs.subscribe(update);
  useDocument.subscribe(update);
  keepRecoveryCopy();
  autoSave();
  watchFile();
  // Recover from a crash first; then a file double-clicked in Finder may have launched the app.
  exclusive(async () => {
    await offerRecovery();
    await loadPending();
    // Neither brought a project in: start from the new/open screen rather than an empty Untitled.
    // (Screenshot scenes set themselves up in the demo song, so they skip it.)
    if (import.meta.env.MODE !== "screenshots" && useDocument.getState().path === null && !isDirty()) await showStartScreen();
  });
}
