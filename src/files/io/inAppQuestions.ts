// The questions and notices of a FileIO, asked in the page instead of in
// native alerts (askChoice.ts says why). Everything else is left as it is.

import { askChoice } from "../askChoice";
import type { FileIO, UnsavedChoice } from "./types";

export function withInAppQuestions(io: FileIO): FileIO {
  return {
    ...io,
    askUnsaved: (name, action) =>
      askChoice<UnsavedChoice>(
        `Save changes to “${name}”?`,
        `Your changes will be lost if you don't save them before you ${action}.`,
        [
          { label: "Don't Save", value: "discard", danger: true },
          { label: "Cancel", value: "cancel" },
          { label: "Save", value: "save", primary: true },
        ],
        "cancel",
      ),
    showMessage: async (title, message) => {
      await askChoice(title, message, [{ label: "OK", value: undefined, primary: true }], undefined);
    },
    ask: (title, message, ok, cancel, destructive = false) =>
      askChoice(
        title,
        message,
        [
          { label: cancel, value: false, primary: destructive },
          { label: ok, value: true, primary: !destructive, danger: destructive },
        ],
        false,
      ),
  };
}
