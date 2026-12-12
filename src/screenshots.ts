// Scenes for the README screenshots (scripts/screenshots.sh). Built only in
// the "screenshots" mode, and picked with ?shot=<name>: each one starts from
// the demo song and sets up the screen through the app's own actions, in the
// theme given by &theme=light|dark (Match System when absent).

import { automationEdits, selectPoints, showLane, toggleAutomation } from "./state/automation";
import { useProject } from "./state/project";
import { openRoll } from "./state/roll";
import { useTransport } from "./state/transport";
import { PPQ } from "./model/types";
import { isAppearance, setAppearance } from "./theme/applyTheme";

const BAR = PPQ * 4;

const track = (name: string) => useProject.getState().project.tracks.find((t) => t.name === name)!;
const clipOn = (name: string) => useProject.getState().project.clips.find((c) => c.trackId === track(name).id)!;

/** A few automation lanes with points, open under Bass and Keys. */
function automation() {
  const bass = track("Bass").id;
  const keys = track("Keys").id;
  toggleAutomation(bass);
  for (const [tick, v] of [[0, 0.55], [2 * BAR, 1], [4 * BAR, 1], [6 * BAR, 0.3]] as const) automationEdits.add(bass, "volume", tick, v);
  toggleAutomation(keys);
  showLane(keys, "pan", 0);
  for (const [tick, v] of [[0, 0.2], [4 * BAR, 0.8], [8 * BAR, 0.2]] as const) automationEdits.add(keys, "pan", tick, v);
  automationEdits.setStep({ trackId: bass, param: "volume", index: 2 }, true);
  automationEdits.bend({ trackId: keys, param: "pan", index: 0 }, 0.3, "screenshot");
}

const SCENES: Record<string, () => void> = {
  arrange: () => {
    automation();
    useTransport.setState({ cursorTick: 3 * BAR, displayTick: 3 * BAR });
  },
  editor: () => openRoll(clipOn("Lead").id),
  drums: () => openRoll(clipOn("Drums").id),
  compact: automation,
  // The Keys loop is chord blocks, so it opens in the Chords view with the Chord tool.
  chords: () => openRoll(clipOn("Keys").id),
};

/** Set up the scene named in the URL, if any. */
export function stageScreenshot() {
  const params = new URLSearchParams(location.search);
  const name = params.get("shot");
  const theme = params.get("theme");
  if (isAppearance(theme)) setAppearance(theme);
  const scene = name ? SCENES[name] : undefined;
  if (!scene) return;
  scene();
  // The selected point would draw highlighted; leave the screen at rest.
  selectPoints(null);
  document.documentElement.dataset.shot = name!;
}
