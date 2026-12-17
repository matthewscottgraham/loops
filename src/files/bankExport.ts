// A project as a bank for games (docs/V2.md §6): every song compiled, with the
// project's parameters and signals pointing at them by index. The engine
// checks it and adds the sounds (crates/loops-engine/src/bank.rs).

import type { BankAction, BankContent, BankSong } from "../engine/types";
import { compileProject, songEndTick } from "../model/compile";
import { compileParameters } from "../model/parameters";
import { liveSignals } from "../model/signals";
import type { Id, LoopsDocument, Parameter, Project, SignalAction, Song } from "../model/types";

/** The sections a song plays: those that start before its end, as compileSections keeps. */
const playedSections = (p: Project) => {
  const end = songEndTick(p);
  return p.sections.filter((s) => s.tick < end);
};

function bankSong({ name, project }: Song, parameters: Parameter[]): BankSong {
  return {
    name,
    // As it plays in the editor, loop region included; parameters start where the project says.
    model: { ...compileProject(project), ...compileParameters(project, parameters, {}) },
    sectionNames: playedSections(project).map((s) => s.name),
    hitTick: project.hitTick ?? 0,
    keepsTempo: project.keepsTempo === true,
  };
}

export function bankContent(doc: LoopsDocument): BankContent {
  const parameters = doc.parameters ?? [];
  const songAt = (id: Id) => doc.songs.findIndex((s) => s.id === id);

  /** Null if it points at something that isn't in the bank. */
  const action = (a: SignalAction): BankAction | null => {
    switch (a.kind) {
      case "playSong": {
        const { songId, ...rest } = a;
        return { ...rest, song: songAt(songId) };
      }
      case "stinger": {
        const { songId, ...rest } = a;
        return { ...rest, song: songAt(songId) };
      }
      case "goToSection": {
        const { songId, sectionId, ...rest } = a;
        const song = songAt(songId);
        const section = playedSections(doc.songs[song].project).findIndex((s) => s.id === sectionId);
        return section < 0 ? null : { ...rest, song, section };
      }
      case "setParameter": {
        const { parameterId, ...rest } = a;
        return { ...rest, parameter: parameters.findIndex((p) => p.id === parameterId) };
      }
      case "stop":
        return a;
    }
  };

  return {
    songs: doc.songs.map((s) => bankSong(s, parameters)),
    parameters: parameters.map((p) => ({ name: p.name, default: p.default })),
    signals: liveSignals(doc).map((s) => ({ name: s.name, actions: s.actions.map(action).filter((a) => a !== null) })),
  };
}
