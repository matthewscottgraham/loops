// The project's songs. The one being edited lives in the project store
// (useProject), so the editor works on it as before; the others wait here,
// each with its own undo history, and swap in when chosen. Song list changes
// (add, rename, duplicate, delete) aren't undo steps: they mark the project
// edited, and deleting asks first.

import { DEFAULT_KEY } from "../model/scales";
import { produce, produceWithPatches } from "immer";
import { create } from "zustand";
import { addTrack } from "../model/actions";
import { adoptLoopKeys } from "../model/loopKeys";
import { MAX_SONGS, nextSongName, sourceChanged, sourceOf, uniqueSongName, updateFromSource } from "../model/songs";
import { MAX_HISTORY, type EditOptions, type HistoryEntry } from "../model/store";
import { newId, type LoopsDocument, type Parameter, type Pattern, type Project, type Signal, type Song } from "../model/types";
import { emptyProject } from "../files/projectFile";
import { selectPoints } from "./automation";
import { useProject } from "./project";
import { closeRoll } from "./roll";
import { seek, stop, stopAudition, useTransport } from "./transport";
import { selectClips, useView } from "./view";
import { t } from "../i18n";

interface SongEntry extends Song {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

interface SongsState {
  /** In order. The active song's project and history here are stale: useProject holds them. */
  entries: SongEntry[];
  activeId: string;
  /** The project's parameters, shared by every song (state/parameters.ts edits them). */
  parameters: Parameter[];
  /** The project's signals (state/signals.ts edits and fires them). */
  signals: Signal[];
}

const first = useProject.getState().project;
const firstId = newId("song");
export const useSongs = create<SongsState>()(() => ({
  entries: [{ id: firstId, name: first.name, project: first, past: [], future: [] }],
  activeId: firstId,
  parameters: [],
  signals: [],
}));

/** Every song, the active one as it is now. */
export function currentSongs(): Song[] {
  const { entries, activeId } = useSongs.getState();
  const live = useProject.getState().project;
  return entries.map((e) => ({ id: e.id, name: e.name, project: e.id === activeId ? live : e.project }));
}

export const currentDocument = (): LoopsDocument => {
  const { activeId, parameters, signals } = useSongs.getState();
  return { songs: currentSongs(), activeSongId: activeId, ...(parameters.length ? { parameters } : {}), ...(signals.length ? { signals } : {}) };
};

export const activeSongName = () => {
  const { entries, activeId } = useSongs.getState();
  return entries.find((e) => e.id === activeId)?.name ?? "";
};

/** Copy the active song's live state back into its entry. */
function stash(): SongEntry[] {
  const { entries, activeId } = useSongs.getState();
  const { project, past, future } = useProject.getState();
  return entries.map((e) => (e.id === activeId ? { ...e, project, past, future } : e));
}

/** Put a song on screen, clearing what belongs to the one there now. */
function show(entries: SongEntry[], target: SongEntry) {
  closeRoll();
  selectClips([]);
  selectPoints(null);
  useView.setState({ selectedTrackId: target.project.tracks[0]?.id ?? null });
  useSongs.setState({ entries, activeId: target.id });
  useProject.setState({ project: target.project, past: target.past, future: target.future });
}

/** Replace every song (new, open, import, recover): histories start empty. */
export function loadDocument(doc: LoopsDocument) {
  // Loops from older files and imports take the key where they first play, so they follow key changes.
  for (const s of doc.songs) adoptLoopKeys(s.project);
  const active = doc.songs.find((s) => s.id === doc.activeSongId) ?? doc.songs[0];
  useSongs.setState({ entries: doc.songs.map((s) => ({ ...s, past: [], future: [] })), activeId: active.id, parameters: doc.parameters ?? [], signals: doc.signals ?? [] });
  useProject.getState().load(active.project);
}

/** Edit the song shown next. */
export async function switchSong(id: string) {
  const { activeId } = useSongs.getState();
  const entries = stash();
  const target = entries.find((e) => e.id === id);
  if (!target || id === activeId) return;
  await stopAudition();
  if (useTransport.getState().playing) await stop();
  show(entries, target);
  await seek(0);
}

/** Show the song the music has gone on to, without stopping it. False if it's gone. */
export function followSong(id: string): boolean {
  const entries = stash();
  const target = entries.find((e) => e.id === id);
  if (target && id !== useSongs.getState().activeId) show(entries, target);
  return !!target;
}

/** A new song set up like a new project (one instrument track), at this song's tempo, meter and key; shown at once. */
export async function addSong(): Promise<string | null> {
  const entries = stash();
  if (entries.length >= MAX_SONGS) return null;
  const like = useProject.getState().project;
  const project = produce(emptyProject(like.name), (d) => {
    d.ppq = like.ppq;
    d.tempoMap = [{ tick: 0, bpm: like.tempoMap[0]?.bpm ?? 120 }];
    d.meterMap = [{ ...like.meterMap[0], bar: 0 }];
    d.key = { ...(like.key ?? DEFAULT_KEY) };
    addTrack(d, { isDrum: false });
  });
  return insertAfterActive(entries, { id: newId("song"), name: nextSongName(entries), project, past: [], future: [] });
}

/** A copy of a song, right after it; shown at once. Its loops are its own from then on. */
export async function duplicateSong(id: string): Promise<string | null> {
  const entries = stash();
  const src = entries.find((e) => e.id === id);
  if (!src || entries.length >= MAX_SONGS) return null;
  return insertAfterActive(entries, { id: newId("song"), name: uniqueSongName(entries, `${src.name} copy`), project: src.project, past: [], future: [] }, id);
}

async function insertAfterActive(entries: SongEntry[], entry: SongEntry, after = useSongs.getState().activeId): Promise<string> {
  const at = entries.findIndex((e) => e.id === after);
  const next = [...entries];
  next.splice(at + 1, 0, entry);
  useSongs.setState({ entries: next });
  await switchSong(entry.id);
  return entry.id;
}

export function renameSong(id: string, name: string) {
  const clean = name.trim().slice(0, 60);
  if (!clean) return;
  useSongs.setState({ entries: useSongs.getState().entries.map((e) => (e.id === id ? { ...e, name: clean } : e)) });
}

/** Remove a song (never the last). Loops copied from it keep their notes and lose the link. */
export async function deleteSong(id: string) {
  const { entries, activeId } = useSongs.getState();
  if (entries.length < 2) return;
  if (id === activeId) {
    const i = entries.findIndex((e) => e.id === id);
    await switchSong(entries[i + 1]?.id ?? entries[i - 1].id);
  }
  useSongs.setState({ entries: useSongs.getState().entries.filter((e) => e.id !== id) });
}

/** Move a song up (−1) or down (+1) the list. */
export function moveSong(id: string, delta: number) {
  const entries = [...useSongs.getState().entries];
  const i = entries.findIndex((e) => e.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= entries.length) return;
  [entries[i], entries[j]] = [entries[j], entries[i]];
  useSongs.setState({ entries });
}

/** An undoable edit to any song: the active one through the project store, another in its own history (undone when it's shown). */
export function editSong(id: string, label: string, recipe: (draft: Project) => void, opts?: EditOptions) {
  const { entries, activeId } = useSongs.getState();
  if (id === activeId) return useProject.getState().edit(label, recipe, opts);
  const entry = entries.find((e) => e.id === id);
  if (!entry) return;
  const [project, patches, inverse] = produceWithPatches(entry.project, recipe);
  if (!patches.length) return;
  const past = [...entry.past, { label, patches, inverse, time: Date.now() }].slice(-MAX_HISTORY);
  useSongs.setState({ entries: entries.map((e) => (e.id === id ? { ...e, project, past, future: [] } : e)) });
}

/** Where a copied loop came from, and whether that has changed since: null when it isn't linked, or its source is gone. */
export function loopSourceInfo(pattern: Pattern): { songName: string; changed: boolean } | null {
  const songs = currentSongs();
  const found = sourceOf(songs, pattern);
  return found ? { songName: found.song.name, changed: sourceChanged(songs, pattern) } : null;
}

/** Update from source: the loop takes its source's notes, length, key and chords again (one undo step; edits made to the copy go). */
export function updateLoopFromSource(patternId: string) {
  const songs = currentSongs();
  useProject.getState().edit(t("Update from source"), (d) => void updateFromSource(d, patternId, songs));
}

/** Stop a copied loop following its source. */
export function unlinkLoop(patternId: string) {
  useProject.getState().edit(t("Unlink loop"), (d) => {
    const p = d.patterns[patternId];
    if (p) delete p.source;
  });
}
