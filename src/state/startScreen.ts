// The start screen: what the app shows at launch, before there's a project
// to work on. It offers a new project, an open dialog and the projects
// opened lately (File → Open Recent, so the same list the menu shows).
// Any project loading closes it (document.ts calls dismissStartScreen).

import { create } from "zustand";
import { fileIO, type RecentProject } from "../files/io";

interface StartScreenState {
  open: boolean;
  /** Projects opened lately, newest first; the index opens one. */
  recent: RecentProject[];
}

export const useStartScreen = create<StartScreenState>()(() => ({ open: false, recent: [] }));

/** Read File → Open Recent again (empty in the browser preview, which has no list). */
export async function loadRecent(): Promise<void> {
  try {
    useStartScreen.setState({ recent: await fileIO.listRecent() });
  } catch (e) {
    console.warn("couldn't read the recent projects", e);
  }
}

/** Show the start screen, with the recent projects as they are now. */
export async function showStartScreen(): Promise<void> {
  await loadRecent();
  useStartScreen.setState({ open: true });
}

/** Put it away: a project is on screen. */
export function dismissStartScreen(): void {
  if (useStartScreen.getState().open) useStartScreen.setState({ open: false });
}

/** Take a project off the list. The file itself is left alone. */
export async function forgetRecent(index: number): Promise<void> {
  await fileIO.forgetRecent(index);
  await loadRecent();
}
