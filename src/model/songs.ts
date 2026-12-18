// A project's songs (format 7): each a full arrangement of its own. Loops
// imported from one song into another remember their source, so a change to
// the original can be offered as "Update from source" (docs/V2.md §3).

import { newId, type LoopsDocument, type Pattern, type Project, type Song } from "./types";
import { t } from "../i18n";

/** Most songs a project keeps. */
export const MAX_SONGS = 100;

/** A one-song document, as older files and imports open. */
export function singleSongDocument(project: Project, name = project.name, id = newId("song")): LoopsDocument {
  return { songs: [{ id, name, project }], activeSongId: id };
}

/** The name for a new song: "Song N", N the first free number from the song count up. */
export function nextSongName(songs: { name: string }[]): string {
  const names = new Set(songs.map((s) => s.name));
  for (let i = songs.length + 1; ; i++) if (!names.has(t("Song {n}", { n: i }))) return t("Song {n}", { n: i });
}

export function uniqueSongName(songs: { name: string }[], base: string): string {
  const names = new Set(songs.map((s) => s.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/**
 * A fingerprint of what a loop plays: its length, notes, key and chord part,
 * at a fixed resolution so songs saved at different ones compare equal. Ids
 * and the name are left out: renaming a loop doesn't make it "changed".
 */
export function loopHash(p: Pattern, ppq: number): string {
  const t = (ticks: number) => Math.round((ticks * 960) / ppq);
  const notes = p.notes
    .map((n) => [t(n.startTick), t(n.durationTicks), n.pitch, n.velocity])
    .sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1] || a[3] - b[3]);
  const chords = (p.chords ?? [])
    .map((c) => [t(c.startTick), t(c.lengthTicks), c.degree, c.shift, c.quality, c.seventh, c.inversion, c.octave])
    .sort((a, b) => (a[0] as number) - (b[0] as number));
  const rhythm = p.chordRhythm ? { ...p.chordRhythm, hits: p.chordRhythm.hits.map((h) => [t(h.tick), h.velocity]) } : null;
  return fnv1a(JSON.stringify([t(p.lengthTicks), notes, p.key ?? null, chords, rhythm]));
}

/** 32-bit FNV-1a, as hex: plenty to tell an edited loop from its last copy. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The loop a copy came from, if its song and the loop are still there. */
export function sourceOf(songs: Song[], pattern: Pattern): { song: Song; pattern: Pattern } | null {
  const src = pattern.source;
  if (!src) return null;
  const song = songs.find((s) => s.id === src.songId);
  const from = song?.project.patterns[src.patternId];
  return song && from ? { song, pattern: from } : null;
}

/** Whether a copied loop's source has changed since it was copied or last updated. */
export function sourceChanged(songs: Song[], pattern: Pattern): boolean {
  const found = sourceOf(songs, pattern);
  return !!found && loopHash(found.pattern, found.song.project.ppq) !== pattern.source!.hash;
}

/**
 * Replace a copied loop's notes, length, key and chord part with its
 * source's (in `p`, an Immer draft). Its name, clips and link stay; edits
 * made to the copy are overwritten. False if the source is gone.
 */
export function updateFromSource(p: Project, patternId: string, songs: Song[]): boolean {
  const copy = p.patterns[patternId];
  const found = copy && sourceOf(songs, copy);
  if (!found) return false;
  const from = found.pattern;
  const scale = p.ppq / found.song.project.ppq;
  const sc = (ticks: number) => Math.max(0, Math.round(ticks * scale));
  copy.lengthTicks = Math.max(1, sc(from.lengthTicks));
  copy.notes = from.notes.map((n) => ({ ...n, id: newId("n"), startTick: sc(n.startTick), durationTicks: Math.max(1, sc(n.durationTicks)) }));
  if (from.key) copy.key = { ...from.key };
  else delete copy.key;
  if (from.chords) copy.chords = from.chords.map((c) => ({ ...c, id: newId("chord"), startTick: sc(c.startTick), lengthTicks: Math.max(1, sc(c.lengthTicks)) }));
  else delete copy.chords;
  if (from.chordRhythm) copy.chordRhythm = { ...from.chordRhythm, hits: from.chordRhythm.hits.map((h) => ({ ...h, tick: sc(h.tick) })) };
  else delete copy.chordRhythm;
  copy.source = { ...copy.source!, hash: loopHash(from, found.song.project.ppq) };
  return true;
}

/** Drop links to songs that aren't in the document (a song deleted, or a damaged file). */
export function dropDeadSources(doc: LoopsDocument): LoopsDocument {
  const ids = new Set(doc.songs.map((s) => s.id));
  return {
    ...doc,
    songs: doc.songs.map((song) => {
      const dead = Object.values(song.project.patterns).filter((p) => p.source && !ids.has(p.source.songId));
      if (!dead.length) return song;
      const patterns = { ...song.project.patterns };
      for (const p of dead) {
        const { source: _, ...rest } = p;
        patterns[p.id] = rest;
      }
      return { ...song, project: { ...song.project, patterns } };
    }),
  };
}
