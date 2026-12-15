// The project's parameters (named 0–1 values a game sets) and, while
// editing, where each slider is now. Adding, renaming and removing them
// aren't undo steps (like the song list); what they move in a song is
// (model/parameters.ts). Moving a slider tells the engine at once, which
// glides there; the song isn't rebuilt.

import { create } from "zustand";
import { engine } from "../engine/api";
import { MAX_PARAMETERS, nextParameterName } from "../model/parameters";
import { newId } from "../model/types";
import { useSongs } from "./songs";

/** Where each parameter's slider is now, by id. Missing: its default. */
export const useParameterValues = create<Record<string, number>>()(() => ({}));

const parameters = () => useSongs.getState().parameters;

export function addParameter(): string | null {
  if (parameters().length >= MAX_PARAMETERS) return null;
  const id = newId("param");
  useSongs.setState({ parameters: [...parameters(), { id, name: nextParameterName(parameters()), default: 0 }] });
  return id;
}

export function renameParameter(id: string, name: string) {
  const clean = name.trim().slice(0, 40);
  if (!clean) return;
  useSongs.setState({ parameters: parameters().map((x) => (x.id === id ? { ...x, name: clean } : x)) });
}

/** Where a parameter starts (saved with the project). */
export function setParameterDefault(id: string, value: number) {
  const v = Math.min(1, Math.max(0, value));
  useSongs.setState({ parameters: parameters().map((x) => (x.id === id ? { ...x, default: v } : x)) });
}

/** Remove a parameter. What it moved goes back to as mixed (its mappings are dropped on save). */
export function removeParameter(id: string) {
  useSongs.setState({ parameters: parameters().filter((x) => x.id !== id) });
  const { [id]: _, ...rest } = useParameterValues.getState();
  useParameterValues.setState(rest, true);
}

/** Move a parameter's slider: the engine glides there (over `seconds`, or the short default). */
export function setParameterValue(id: string, value: number, seconds?: number) {
  const v = Math.min(1, Math.max(0, value));
  useParameterValues.setState({ [id]: v });
  const index = parameters().findIndex((x) => x.id === id);
  if (index >= 0) void engine.setParameter(index, v, seconds);
}

/** Put every slider back where its parameter starts. */
export function resetParameterValues() {
  useParameterValues.setState({}, true);
}
