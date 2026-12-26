// Scenes for the README screenshots (scripts/screenshots.sh). Built only in
// the "screenshots" mode, and picked with ?shot=<name>: each one starts from
// the demo song and sets up the screen through the app's own actions, in the
// theme given by &theme=light|dark (Match System when absent).

import { automationEdits, selectPoints, showLane, toggleAutomation } from "./state/automation";
import { useProject } from "./state/project";
import { openRoll } from "./state/roll";
import { useTransport } from "./state/transport";
import { MASTER_ID, PPQ } from "./model/types";
import { isAppearance, setAppearance } from "./theme/applyTheme";
import { addAction, addSignal, renameSignal } from "./state/signals";
import { addParameter, renameParameter, setParameterValue } from "./state/parameters";
import { useSongs } from "./state/songs";
import { togglePlayPanel } from "./state/view";
import { addMapping, setMappingEnds } from "./model/parameters";
import { useStartScreen } from "./state/startScreen";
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

/** Play mode, as a game would drive the demo: Intensity brings the drums up, Danger closes the low-pass, and signals jump between sections. */
function playMode() {
  const parameter = (name: string, value: number) => {
    const id = addParameter()!;
    renameParameter(id, name);
    setParameterValue(id, value);
    return id;
  };
  const intensity = parameter("Intensity", 0.7);
  const danger = parameter("Danger", 0.25);
  useProject.getState().edit("screenshot", (p) => {
    const drums = addMapping(p, intensity, { kind: "trackVolume", trackId: p.tracks.find((tr) => tr.isDrum)!.id })!;
    setMappingEnds(p, drums, 0.3, 1);
    addMapping(p, danger, { kind: "masterLowpass" });
  });
  const songId = useSongs.getState().activeId;
  const sections = useProject.getState().project.sections;
  const signal = (name: string, action: Parameters<typeof addAction>[1]) => {
    const id = addSignal()!;
    renameSignal(id, name);
    addAction(id, action);
  };
  signal("Explore", { kind: "goToSection", songId, sectionId: sections[0].id, when: "bar", fade: 1 });
  signal("Battle", { kind: "goToSection", songId, sectionId: sections[1].id, when: "beat" });
  signal("Calm down", { kind: "setParameter", parameterId: intensity, value: 0.2, seconds: 4 });
  signal("Game over", { kind: "stop", fade: 2 });
  togglePlayPanel();
}

/**
 * The start screen with a recent list. The browser has no File → Open Recent,
 * so the scene stands one in; the rest of the screen is the app's own.
 */
function startScreen() {
  const recent = [
    { name: "Tide Pool", folder: "~/Music/Crusty Loops" },
    { name: "Boss Fight", folder: "~/Games/Deep Run/audio" },
    { name: "Menu Theme", folder: "~/Games/Deep Run/audio" },
    { name: "Sketches", folder: "~/Desktop" },
  ];
  useStartScreen.setState({ open: true, recent: recent.map((r) => ({ ...r, path: `${r.folder}/${r.name}.loops`, missing: false })) });
}

const SCENES: Record<string, () => void> = {
  start: startScreen,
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
  play: () => {
    playMode();
    useTransport.setState({ cursorTick: 5 * BAR, displayTick: 5 * BAR });
  },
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
