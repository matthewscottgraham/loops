// The licences of everything bundled with Loops, for Acknowledgements.
// scripts/third-party-licenses.mjs writes the file; the app bundles it.
import { invoke, isTauri } from "@tauri-apps/api/core";

/** Where the browser preview (Vite's dev server) finds the same file. */
const DEV_PATH = "/src-tauri/resources/THIRD-PARTY-LICENSES.txt";

async function fetchInPreview(): Promise<string> {
  const res = await fetch(DEV_PATH);
  if (!res.ok) throw new Error(`Run \`npm run licenses\` to make ${DEV_PATH}.`);
  return res.text();
}

/** The licences text. Rejects with a message if it can't be read. */
export const loadLicenses: () => Promise<string> = isTauri() ? () => invoke<string>("third_party_licenses") : fetchInPreview;
