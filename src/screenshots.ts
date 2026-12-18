// Scenes for the README screenshots (scripts/screenshots.sh). Built only in
// the "screenshots" mode, and picked with ?shot=<name>: each one starts from
// the demo song and sets up the screen through the app's own actions, in the
// theme given by &theme=light|dark (Match System when absent).

import { automationEdits, selectPoints, showLane, toggleAutomation } from "./state/automation";
import { useProject } from "./state/project";
import { openRoll } from "./state/roll";
import { useTransport } from "./state/transport";
import { createDemoProject } from "./model/demoProject";
import { MASTER_ID, PPQ, type Project } from "./model/types";
import { singleSongDocument } from "./model/songs";
import { beginProjectImport } from "./state/projectImport";
import { isAppearance, setAppearance } from "./theme/applyTheme";
import { t } from "./i18n";

const BAR = PPQ * 4;

/** A demo track by its English name (the demo names its tracks in the language in use). */
const track = (name: string) => useProject.getState().project.tracks.find((tr) => tr.name === t(name))!;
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

/** A low-pass sweep opening up over the intro, and a high-pass dip into the theme, on the master. */
function masterFilters() {
  toggleAutomation(MASTER_ID);
  for (const [tick, v] of [[0, 0.3], [4 * BAR, 1]] as const) automationEdits.add(MASTER_ID, "lowpass", tick, v);
  automationEdits.bend({ trackId: MASTER_ID, param: "lowpass", index: 0 }, 0.35, "screenshot");
  showLane(MASTER_ID, "highpass");
  for (const [tick, v] of [[3 * BAR, 0], [4 * BAR, 0.45], [4 * BAR + BAR / 2, 0]] as const) automationEdits.add(MASTER_ID, "highpass", tick, v);
}

/** Another song to import from: the demo, dressed up as an older sketch. */
function sketch(): Project {
  const p = createDemoProject();
  const names: Record<string, [string, number]> = { Drums: ["Breakbeat", 0], Bass: ["Sub bass", 38], Keys: ["Pads", 89], Lead: ["Arp", 81] };
  const loops: Record<string, string> = { Beat: "Break", "Bass line": "Wobble", Chords: "Warm pad", Melody: "Arp line" };
  for (const t of p.tracks) {
    const [name, program] = names[t.name] ?? [t.name, t.program];
    t.name = name;
    if (!t.isDrum) t.program = program;
  }
  for (const pat of Object.values(p.patterns)) pat.name = loops[pat.name] ?? pat.name;
  return p;
}

/** Import from Project, with a track and a loop ticked. */
function importDialog() {
  beginProjectImport(singleSongDocument(sketch()), "Sketch 12.loops");
  // The dialog keeps its ticks to itself: tick them as a person would, once it's drawn.
  setTimeout(() => {
    const rows = [...document.querySelectorAll<HTMLLabelElement>(".import-row")];
    for (const text of ["Pads", "Arp line"]) rows.find((r) => r.querySelector(".import-name")?.textContent === text)?.click();
    (document.activeElement as HTMLElement | null)?.blur();
  }, 100);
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
  filters: () => {
    masterFilters();
    useTransport.setState({ cursorTick: 2 * BAR, displayTick: 2 * BAR });
  },
  import: importDialog,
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
