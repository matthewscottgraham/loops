// The questions and notices of a FileIO, asked in the page instead of in
// native alerts (askChoice.ts says why). Everything else is left as it is.

import { t } from "../../i18n";
import { askChoice } from "../askChoice";
import type { FileIO, UnsavedChoice } from "./types";

export function withInAppQuestions(io: FileIO): FileIO {
  return {
    ...io,
    askUnsaved: (q) =>
      askChoice<UnsavedChoice>(
        q.title,
        q.message,
        [
          { label: q.discard, value: "discard", danger: true },
          { label: q.cancel, value: "cancel" },
          { label: q.save, value: "save", primary: true },
        ],
        "cancel",
      ),
    showMessage: async (title, message) => {
      await askChoice(title, message, [{ label: t("OK"), value: undefined, primary: true }], undefined);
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
