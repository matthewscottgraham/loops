import { createDemoProject } from "../model/demoProject";
import { createProjectStore } from "../model/store";

/** The app's project store. */
export const useProject = createProjectStore(createDemoProject());
