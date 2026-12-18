import { createDemoProject } from "../model/demoProject";
import { createProjectStore } from "../model/store";
import { newProject } from "../files/projectFile";
import { t } from "../i18n";

/**
 * What the app opens with. The demo song is for development, tests and the
 * README screenshots only; shipped builds open a new, empty song, as
 * File → New makes. (Vite drops the demo from production builds.)
 */
/** A new project's one song. */
export const firstSongName = () => t("Song {n}", { n: 1 });

const startWithDemo = import.meta.env.DEV || import.meta.env.MODE === "screenshots";

/** The app's project store. */
export const useProject = createProjectStore(startWithDemo ? createDemoProject() : newProject(firstSongName()));
