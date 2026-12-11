// The open document: where it lives on disk, whether it has unsaved
// changes, and the File menu commands.

import { isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import { exportLoopMidi, exportMidi } from "../files/midiExport";
import type { ImportResult } from "../files/importCommon";
import { importMidi } from "../files/midiImport";
import { importTuxGuitar } from "../files/tgImport";
import type { FileKind, OpenedFile } from "../files/io";
import { exportFile, fileIO, shareInsteadOfSave } from "../files/io";
import { askName } from "../files/askName";
import { emptyProject, parseProject, serializeProject } from "../files/projectFile";
import { addTrack } from "../model/actions";
import { extractLoop } from "../model/clips";
import { tickToBar } from "../model/time";
import type { Project } from "../model/types";
import { newId } from "../model/types";
import { produce } from "immer";
import { selectedClips } from "./clipEdits";
import { useProject } from "./project";
import { closeRoll, useRoll } from "./roll";
import { seek, stop, stopAudition, useTransport } from "./transport";
import { selectClips, useView } from "./view";

interface DocumentState {
  /** File the project was opened from or saved to (null: never saved). */
  path: string | null;
  name: string;
  /** The project as last saved or opened; anything else is unsaved. */
  saved: Project;
}

export const useDocument = create<DocumentState>()(() => ({
  path: null,
  name: useProject.getState().project.name,
  saved: useProject.getState().project,
}));

export const isDirty = () => useProject.getState().project !== useDocument.getState().saved;

let busy = false;
/** One file command at a time (dialogs are modal). */
async function exclusive(fn: () => Promise<void>) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (e) {
    await fileIO.showMessage("Something went wrong", e instanceof Error ? e.message : String(e), true);
  } finally {
    busy = false;
  }
}

/** Deal with unsaved changes before `action`. False means stop. */
async function settleUnsaved(action: string): Promise<boolean> {
  if (!isDirty()) return true;
  const choice = await fileIO.askUnsaved(useDocument.getState().name, action);
  if (choice === "cancel") return false;
  if (choice === "save") return saveTo(useDocument.getState().path);
  return true;
}

/** Replace the project (clears undo history and selections, stops playback). */
async function replaceProject(project: Project, path: string | null) {
  await stopAudition();
  if (useTransport.getState().playing) await stop();
  closeRoll();
  selectClips([]);
  useView.setState({ selectedTrackId: project.tracks[0]?.id ?? null });
  useProject.getState().load(project);
  useDocument.setState({ path, name: project.name, saved: project });
  await seek(0);
}

/** Write the project. `path` null asks where. Returns false if cancelled. */
async function saveTo(path: string | null): Promise<boolean> {
  let { name } = useDocument.getState();
  // The iOS app saves into its own Documents folder with no system dialog
  // (files.rs), so the name is asked for here.
  if (!path && isTauri() && shareInsteadOfSave) {
    const picked = await askName("Save As", name);
    if (!picked) return false;
    name = safeName(picked);
  }
  const project = useProject.getState().project;
  const written = await fileIO.saveFile("project", path, `${name}.loops`, new TextEncoder().encode(serializeProject(project)));
  if (!written) {
    // The browser preview downloads a copy; count that as saved.
    if (!path && !isTauri()) useDocument.setState({ saved: project });
    return false;
  }
  const fileName = written.split("/").pop()!.replace(/\.(loops|17t)$/i, "");
  // The name follows the file; it isn't an undoable edit.
  const named = project.name === fileName ? project : { ...project, name: fileName };
  if (named !== project) useProject.setState({ project: named });
  useDocument.setState({ path: written, name: fileName, saved: named });
  return true;
}

function newProjectContent(): Project {
  return produce(emptyProject("Untitled"), (d) => {
    addTrack(d, { isDrum: false, id: newId("trk") });
  });
}

/** A name that's safe as a file name. */
const safeName = (s: string) => s.replace(/[/:\\]/g, "-").trim() || "Untitled";

type Parser = (bytes: Uint8Array, name: string) => ImportResult;

/** Load an imported song as a new, unsaved project. */
async function loadImported(f: OpenedFile, what: string, parse: Parser) {
  let result: ImportResult;
  try {
    result = parse(f.bytes, f.name);
  } catch (e) {
    await fileIO.showMessage(`Couldn't import ${what}`, e instanceof Error ? e.message : String(e), true);
    return;
  }
  await replaceProject(result.project, null);
  useDocument.setState({ saved: emptyProject() });
  if (result.warnings.length) await fileIO.showMessage(`Imported “${f.name}”`, result.warnings.join("\n\n"));
}

/** Import a song file as a new, unsaved project. */
const importSong = (kind: FileKind, what: string, parse: Parser) =>
  exclusive(async () => {
    if (!(await settleUnsaved(`import ${what}`))) return;
    const f = await fileIO.openFile(kind);
    if (f) await loadImported(f, what, parse);
  });

async function loadProjectFile(f: OpenedFile) {
  const project = parseProject(new TextDecoder().decode(f.bytes), f.name);
  await replaceProject({ ...project, name: f.name }, f.path);
}

/** Files opened from Finder: projects open, MIDI and TuxGuitar files import. */
const openPending = () => exclusive(loadPending);

async function loadPending() {
  for (let f = await fileIO.takeOpenedFile(); f; f = await fileIO.takeOpenedFile()) {
    const ext = (f.path ?? "").split(".").pop()?.toLowerCase();
    if (ext === "mid" || ext === "midi") {
      if (await settleUnsaved("import a MIDI file")) await loadImported(f, "a MIDI file", importMidi);
    } else if (ext === "tg") {
      if (await settleUnsaved("import a TuxGuitar file")) await loadImported(f, "a TuxGuitar file", importTuxGuitar);
    } else if (await settleUnsaved("open another project")) {
      await loadProjectFile(f);
    }
  }
}

/** If the last session didn't quit normally, offer its unsaved changes. */
async function offerRecovery() {
  const r = await fileIO.takeRecovery();
  if (!r) return;
  const when = new Date(r.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const recover = await fileIO.ask(
    `Recover unsaved changes to “${r.name}”?`,
    `Loops didn't quit normally last time. A copy of “${r.name}” with unsaved changes was kept (${when}).`,
    "Recover",
    "Discard",
  );
  if (recover) {
    try {
      const project = parseProject(new TextDecoder().decode(r.bytes), r.name);
      await replaceProject({ ...project, name: r.name }, r.path);
      // Still unsaved: Save writes it back to its file (or asks where).
      useDocument.setState({ saved: emptyProject() });
      return;
    } catch (e) {
      await fileIO.showMessage("Couldn't recover the project", e instanceof Error ? e.message : String(e), true);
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
  let written: Project | null = null;
  const write = () => {
    timer = undefined;
    const project = useProject.getState().project;
    if (!isDirty() || project === written) return;
    written = project;
    const { name, path } = useDocument.getState();
    fileIO.writeRecovery(name, path, new TextEncoder().encode(serializeProject(project))).catch((e) => console.warn("recovery copy failed", e));
  };
  const changed = () => {
    if (isDirty()) {
      timer ??= setTimeout(write, DELAY_MS);
    } else {
      clearTimeout(timer);
      timer = undefined;
      if (written) {
        written = null;
        fileIO.clearRecovery().catch(() => {});
      }
    }
  };
  useProject.subscribe(changed);
  useDocument.subscribe(changed);
}

export const fileCommands = {
  newProject: () =>
    exclusive(async () => {
      if (await settleUnsaved("start a new project")) await replaceProject(newProjectContent(), null);
    }),

  open: () =>
    exclusive(async () => {
      if (!(await settleUnsaved("open another project"))) return;
      const f = await fileIO.openFile("project");
      if (f) await loadProjectFile(f);
    }),

  /** File → Open Recent. */
  openRecent: (index: number) =>
    exclusive(async () => {
      if (!(await settleUnsaved("open another project"))) return;
      const f = await fileIO.openRecent(index);
      if (f) await loadProjectFile(f);
    }),
  clearRecent: () => void fileIO.clearRecent(),

  save: () => exclusive(async () => void (await saveTo(useDocument.getState().path))),
  saveAs: () => exclusive(async () => void (await saveTo(null))),

  openPending,
  importMidi: () => importSong("midi", "a MIDI file", importMidi),
  importTuxGuitar: () => importSong("tuxguitar", "a TuxGuitar file", importTuxGuitar),

  /** Send a copy of the project (a .loops file) through the share sheet, e.g. AirDrop it to the Mac. */
  shareProject: () =>
    exclusive(async () => {
      const { name } = useDocument.getState();
      await exportFile("project", `${safeName(name)}.loops`, new TextEncoder().encode(serializeProject(useProject.getState().project)));
    }),

  exportMidi: () =>
    exclusive(async () => {
      const project = useProject.getState().project;
      if (!project.clips.length) {
        await fileIO.showMessage("Nothing to export", "The project has no clips yet.");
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
        await fileIO.showMessage("Export loop", "Select a clip first: its loop is exported once through, at the tempo where the clip starts.");
        return;
      }
      const clip = p.clips.find((c) => c.id === id)!;
      await exportFile("midi", `${safeName(p.patterns[clip.patternId].name)}.mid`, bytes);
    }),

  /** The bars inside the loop region, all audible tracks. */
  exportRegion: () =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const lr = p.loopRegion;
      if (!lr || lr.endTick <= lr.startTick) {
        await fileIO.showMessage("Export loop region", "First mark the bars to export: drag in the loop strip above the bar numbers.");
        return;
      }
      const first = tickToBar(p.ppq, p.meterMap, lr.startTick) + 1;
      const last = tickToBar(p.ppq, p.meterMap, lr.endTick - 1) + 1;
      const range = first === last ? `bar ${first}` : `bars ${first}-${last}`;
      await exportFile("midi", `${safeName(useDocument.getState().name)} (${range}).mid`, exportMidi(p, lr));
    }),

  /** Cut the loop region out of the selected clips (or the selected track's) as new loops. */
  extractLoop: () =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const lr = p.loopRegion;
      if (!lr || lr.endTick <= lr.startTick) {
        await fileIO.showMessage("Extract loop", "First mark the bars to extract: drag in the loop strip above the bar numbers.");
        return;
      }
      const overlaps = (c: Project["clips"][number]) => c.startTick < lr.endTick && c.startTick + c.lengthTicks > lr.startTick;
      let ids = selectedClips().filter((id) => overlaps(p.clips.find((c) => c.id === id)!));
      if (!ids.length) {
        const track = useView.getState().selectedTrackId;
        ids = p.clips.filter((c) => c.trackId === track && overlaps(c)).map((c) => c.id);
      }
      if (!ids.length) {
        await fileIO.showMessage("Extract loop", "Select the clips to extract from: they need to overlap the loop region.");
        return;
      }
      const first = tickToBar(p.ppq, p.meterMap, lr.startTick) + 1;
      const last = tickToBar(p.ppq, p.meterMap, lr.endTick - 1) + 1;
      const range = first === last ? `bar ${first}` : `bars ${first}–${last}`;
      const created = ids.map(() => newId("clip"));
      useProject.getState().edit("Extract loop", (d) => void extractLoop(d, ids, lr.startTick, lr.endTick, (src) => `${src.name} (${range})`.slice(0, 40), created));
      const exists = new Set(useProject.getState().project.clips.map((c) => c.id));
      selectClips(created.filter((id) => exists.has(id)));
    }),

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
    const title = `${useDocument.getState().name}${dirty ? " — Edited" : ""}`;
    const key = `${title}|${dirty}`;
    if (key === last) return;
    last = key;
    fileIO.setDocument(title, dirty);
  };
  update();
  useProject.subscribe(update);
  useDocument.subscribe(update);
  keepRecoveryCopy();
  // Recover from a crash first; then a file double-clicked in Finder may have launched the app.
  exclusive(async () => {
    await offerRecovery();
    await loadPending();
  });
}
