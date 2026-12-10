// The open document: where it lives on disk, whether it has unsaved
// changes, and the File menu commands.

import { isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import { exportMidi } from "../files/midiExport";
import type { ImportResult } from "../files/importCommon";
import { importMidi } from "../files/midiImport";
import { importTuxGuitar } from "../files/tgImport";
import type { FileKind, OpenedFile } from "../files/io";
import { askUnsaved, exitApp, openFile, saveFile, setDocument, showMessage, takeOpenedFile } from "../files/io";
import { emptyProject, parseProject, serializeProject } from "../files/projectFile";
import { addTrack } from "../model/actions";
import { extractLoop } from "../model/clips";
import { tickToBar } from "../model/time";
import type { Project } from "../model/types";
import { newId } from "../model/types";
import { produce } from "immer";
import { selectedClips } from "./clipEdits";
import { useProject } from "./project";
import { closeRoll } from "./roll";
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
    await showMessage("Something went wrong", e instanceof Error ? e.message : String(e), true);
  } finally {
    busy = false;
  }
}

/** Deal with unsaved changes before `action`. False means stop. */
async function settleUnsaved(action: string): Promise<boolean> {
  if (!isDirty()) return true;
  const choice = await askUnsaved(useDocument.getState().name, action);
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
  const { name } = useDocument.getState();
  const project = useProject.getState().project;
  const written = await saveFile("project", path, `${name}.loops`, new TextEncoder().encode(serializeProject(project)));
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

type Parser = (bytes: Uint8Array, name: string) => ImportResult;

/** Load an imported song as a new, unsaved project. */
async function loadImported(f: OpenedFile, what: string, parse: Parser) {
  let result: ImportResult;
  try {
    result = parse(f.bytes, f.name);
  } catch (e) {
    await showMessage(`Couldn't import ${what}`, e instanceof Error ? e.message : String(e), true);
    return;
  }
  await replaceProject(result.project, null);
  useDocument.setState({ saved: emptyProject() });
  if (result.warnings.length) await showMessage(`Imported “${f.name}”`, result.warnings.join("\n\n"));
}

/** Import a song file as a new, unsaved project. */
const importSong = (kind: FileKind, what: string, parse: Parser) =>
  exclusive(async () => {
    if (!(await settleUnsaved(`import ${what}`))) return;
    const f = await openFile(kind);
    if (f) await loadImported(f, what, parse);
  });

async function loadProjectFile(f: OpenedFile) {
  const project = parseProject(new TextDecoder().decode(f.bytes), f.name);
  await replaceProject({ ...project, name: f.name }, f.path);
}

/** Files opened from Finder: projects open, MIDI and TuxGuitar files import. */
const openPending = () =>
  exclusive(async () => {
    for (let f = await takeOpenedFile(); f; f = await takeOpenedFile()) {
      const ext = (f.path ?? "").split(".").pop()?.toLowerCase();
      if (ext === "mid" || ext === "midi") {
        if (await settleUnsaved("import a MIDI file")) await loadImported(f, "a MIDI file", importMidi);
      } else if (ext === "tg") {
        if (await settleUnsaved("import a TuxGuitar file")) await loadImported(f, "a TuxGuitar file", importTuxGuitar);
      } else if (await settleUnsaved("open another project")) {
        await loadProjectFile(f);
      }
    }
  });

export const fileCommands = {
  newProject: () =>
    exclusive(async () => {
      if (await settleUnsaved("start a new project")) await replaceProject(newProjectContent(), null);
    }),

  open: () =>
    exclusive(async () => {
      if (!(await settleUnsaved("open another project"))) return;
      const f = await openFile("project");
      if (f) await loadProjectFile(f);
    }),

  save: () => exclusive(async () => void (await saveTo(useDocument.getState().path))),
  saveAs: () => exclusive(async () => void (await saveTo(null))),

  openPending,
  importMidi: () => importSong("midi", "a MIDI file", importMidi),
  importTuxGuitar: () => importSong("tuxguitar", "a TuxGuitar file", importTuxGuitar),

  exportMidi: () =>
    exclusive(async () => {
      const project = useProject.getState().project;
      if (!project.clips.length) {
        await showMessage("Nothing to export", "The project has no clips yet.");
        return;
      }
      await saveFile("midi", null, `${useDocument.getState().name}.mid`, exportMidi(project));
    }),

  /** Cut the loop region out of the selected clips (or the selected track's) as new loops. */
  extractLoop: () =>
    exclusive(async () => {
      const p = useProject.getState().project;
      const lr = p.loopRegion;
      if (!lr || lr.endTick <= lr.startTick) {
        await showMessage("Extract loop", "First mark the bars to extract: drag in the loop strip above the bar numbers.");
        return;
      }
      const overlaps = (c: Project["clips"][number]) => c.startTick < lr.endTick && c.startTick + c.lengthTicks > lr.startTick;
      let ids = selectedClips().filter((id) => overlaps(p.clips.find((c) => c.id === id)!));
      if (!ids.length) {
        const track = useView.getState().selectedTrackId;
        ids = p.clips.filter((c) => c.trackId === track && overlaps(c)).map((c) => c.id);
      }
      if (!ids.length) {
        await showMessage("Extract loop", "Select the clips to extract from: they need to overlap the loop region.");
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
      if (await settleUnsaved("quit")) await exitApp();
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
    setDocument(title, dirty);
  };
  update();
  useProject.subscribe(update);
  useDocument.subscribe(update);
  // A file double-clicked in Finder may have launched the app.
  openPending();
}
