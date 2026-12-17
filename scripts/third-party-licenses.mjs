// Writes src-tauri/resources/THIRD-PARTY-LICENSES.txt: the licence of every
// Rust crate and npm package that ships inside Loops, plus the SoundFont's.
// MIT, BSD, Apache and the rest ask for their notices to travel with the
// binaries; tauri.conf.json bundles this file and the app shows it
// (Loops → Acknowledgements on the Mac, File → Acknowledgements on iPhone).
//
// Also writes crates/loops-runtime/THIRD-PARTY-LICENSES.txt, for games: only
// what's in the runtime library.
//
//   node scripts/third-party-licenses.mjs           # rewrite the files
//   node scripts/third-party-licenses.mjs --check   # fail if one is out of date
//
// Run it after changing dependencies (CI runs --check). Needs `npm ci` (or
// install) done, and reads crates from Cargo's registry via `cargo metadata`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI = join(ROOT, "src-tauri");
const OUT = join(TAURI, "resources", "THIRD-PARTY-LICENSES.txt");
const RUNTIME = join(ROOT, "crates", "loops-runtime");
const RUNTIME_OUT = join(RUNTIME, "THIRD-PARTY-LICENSES.txt");
const SOUNDFONT_LICENSE = join(TAURI, "resources", "GeneralUser-GS-LICENSE.txt");
const TEXTS = join(ROOT, "scripts", "licence-texts");

/** The platforms Loops ships on (the Mac app is for Apple silicon only). */
const TARGETS = ["aarch64-apple-darwin", "aarch64-apple-ios", "x86_64-pc-windows-msvc"];
/** Where games run the runtime (docs/V2.md). */
const RUNTIME_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin", "aarch64-apple-ios", "x86_64-pc-windows-msvc", "aarch64-linux-android", "armv7-linux-androideabi"];

/** Licence, notice and copyright files a package ships. */
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i;

/** For an "A OR B" choice with no licence file to quote, the licence we take, best first. */
const PREFERRED = ["MIT", "BSD-3-Clause", "MPL-2.0", "Apache-2.0"];

// Most crates quote the Apache License in full: once, at the end, is enough.
const APACHE_TERMS = "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION";
const APACHE_START = /^[ \t]*Apache License[ \t]*\n[ \t]*Version 2\.0, January 2004/m;
const APACHE_END = "END OF TERMS AND CONDITIONS";
const APACHE_REF = "[The terms of the Apache License, Version 2.0: see the end of this file.]";

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

/** Same text on every OS: LF endings, no trailing spaces or blank lines at the ends. */
const tidy = (text) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");

/**
 * An Apache License text with its standard terms swapped for a pointer to the
 * one full copy. What a crate adds around them (its copyright, a filled-in
 * appendix) stays; the appendix's unfilled template ("[yyyy]") goes.
 */
function shortenApache(text) {
  const start = text.search(APACHE_START);
  const end = text.indexOf(APACHE_END);
  if (!text.includes(APACHE_TERMS) || start < 0 || end < start) return text;
  const before = text.slice(0, start).trim();
  const after = text.slice(end + APACHE_END.length).trim();
  return [before, APACHE_REF, after.includes("[yyyy]") ? "" : after].filter(Boolean).join("\n\n");
}

const licenseFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .map((e) => e.name)
    .sort()
    .map((name) => tidy(readFileSync(join(dir, name), "utf8")))
    .filter(Boolean);

/** A standard licence text for a package that ships none, filled in with its authors. */
function templateText(pkg, problems) {
  const ids = pkg.license.split(/\s+OR\s+|\//).map((s) => s.replace(/[()]/g, "").trim());
  if (/\sAND\s/.test(pkg.license) || ids.length === 0) {
    problems.push(`${pkg.label}: no licence file, and "${pkg.license}" needs one quoted by hand`);
    return [];
  }
  const id = PREFERRED.find((p) => ids.includes(p));
  if (!id || !existsSync(join(TEXTS, `${id}.txt`))) {
    problems.push(`${pkg.label}: no licence file; add scripts/licence-texts/<id>.txt for one of: ${ids.join(", ")}`);
    return [];
  }
  const authors = pkg.authors.map((a) => a.replace(/\s*<[^>]*>/, "").trim()).filter(Boolean);
  const copyright = authors.length ? authors.join(", ") : `the ${pkg.name} authors`;
  return [tidy(readFileSync(join(TEXTS, `${id}.txt`), "utf8").replaceAll("{{copyright}}", copyright))];
}

/** Rust crates linked into the crate in `dir` on any of `targets` (not build scripts or proc macros). */
function rustPackages(dir, targets) {
  const shipped = new Set();
  for (const target of targets) {
    const tree = run("cargo", ["tree", "--locked", "-e", "normal,no-proc-macro", "--target", target, "--prefix", "none", "-f", "{p}"], dir);
    for (const line of tree.split("\n")) {
      const [name, version] = line.trim().split(/\s+/);
      if (name && version?.startsWith("v")) shipped.add(`${name}@${version.slice(1)}`);
    }
  }
  const meta = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1"], dir));
  return meta.packages
    .filter((p) => p.source && shipped.has(`${p.name}@${p.version}`)) // `source` is unset for Loops itself
    .map((p) => ({
      name: p.name,
      label: `${p.name} ${p.version}`,
      license: p.license ?? "",
      authors: p.authors ?? [],
      dir: dirname(p.manifest_path),
      extra: p.license_file ? [join(dirname(p.manifest_path), p.license_file)] : [],
    }));
}

/** A package that is only type declarations: nothing of it reaches the bundle. */
const typesOnly = (pkg) => pkg.name.startsWith("@types/") || (!pkg.main && !pkg.module && !pkg.exports && !!(pkg.types || pkg.typings));

/** npm packages the frontend bundle is built from (dependencies, not devDependencies). */
function npmPackages() {
  const paths = run("npm", ["ls", "--omit=dev", "--all", "--parseable"], ROOT).split("\n").filter(Boolean).slice(1);
  return [...new Set(paths)]
    .map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) }))
    .filter(({ pkg }) => !typesOnly(pkg))
    .map(({ dir, pkg }) => ({
      name: pkg.name,
      label: `${pkg.name} ${pkg.version}`,
      license: typeof pkg.license === "object" ? (pkg.license?.type ?? "") : (pkg.license ?? ""),
      authors: [typeof pkg.author === "object" ? pkg.author?.name : pkg.author].filter(Boolean),
      dir,
      extra: [],
    }));
}

/** Packages that share exactly the same licence text, listed together under it. */
function section(title, packages, problems) {
  const groups = new Map();
  for (const pkg of packages) {
    const extra = pkg.extra.filter((f) => existsSync(f)).map((f) => tidy(readFileSync(f, "utf8")));
    let texts = [...new Set([...licenseFiles(pkg.dir), ...extra])];
    if (!texts.length) texts = templateText(pkg, problems);
    if (!texts.length) continue;
    texts = [...new Set(texts.map(shortenApache))];
    const key = texts.join("\n\n");
    const group = groups.get(key) ?? { licenses: new Set(), labels: [] };
    group.labels.push(pkg.label);
    if (pkg.license) group.licenses.add(pkg.license);
    groups.set(key, group);
  }
  const rule = "-".repeat(78);
  const blocks = [...groups]
    .map(([text, g]) => ({ text, labels: g.labels.sort(), licenses: [...g.licenses].sort() }))
    .sort((a, b) => a.labels[0].localeCompare(b.labels[0]))
    .map((g) => [rule, g.labels.join(", "), `Licence: ${g.licenses.join("; ") || "see below"}`, "", g.text].join("\n"));
  return [`${"=".repeat(78)}\n${title}\n${"=".repeat(78)}`, ...blocks].join("\n\n");
}

const sounds = (title) => `${"=".repeat(78)}\n${title}\n${"=".repeat(78)}\n\n${tidy(readFileSync(SOUNDFONT_LICENSE, "utf8"))}`;

const app = (problems) => [
  [
    "Loops: third-party licences",
    "",
    "Loops is free software under the GNU General Public License, version 3 or",
    "later; its source is at https://github.com/matthewscottgraham/loops.",
    "It includes the following software and sounds, each under its own licence.",
  ].join("\n"),
  sounds("Sounds: GeneralUser GS SoundFont, by S. Christian Collins"),
  section("The app's interface (npm packages)", npmPackages(), problems),
  section("The app's engine (Rust crates)", rustPackages(TAURI, TARGETS), problems),
];

const runtime = (problems) => [
  [
    "Loops runtime: third-party licences",
    "",
    "The Loops runtime is under the MIT licence (LICENSE, beside this file). It",
    "includes the following software, each under its own licence. The SoundFont's",
    "applies to banks exported with the sounds that come with Loops.",
  ].join("\n"),
  sounds("Sounds in banks: GeneralUser GS SoundFont, by S. Christian Collins"),
  section("Rust crates", rustPackages(RUNTIME, RUNTIME_TARGETS), problems),
];

/** A file's whole text, from the parts `make` gives. */
function build(make) {
  const problems = [];
  const parts = make(problems);
  if (parts.some((p) => p.includes(APACHE_REF))) {
    parts.push(`${"=".repeat(78)}\nApache License, Version 2.0\n${"=".repeat(78)}\n\n${tidy(readFileSync(join(TEXTS, "Apache-2.0.txt"), "utf8"))}`);
  }
  if (problems.length) {
    console.error(`Couldn't find a licence to quote for:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  return `${parts.join("\n\n\n")}\n`;
}

const files = [
  [OUT, build(app)],
  [RUNTIME_OUT, build(runtime)],
];
if (process.argv.includes("--check")) {
  const old = files.filter(([path, text]) => !existsSync(path) || readFileSync(path, "utf8") !== text);
  if (old.length) {
    console.error(`Out of date: ${old.map(([path]) => path).join(", ")}. Run \`npm run licenses\` and commit the result.`);
    process.exit(1);
  }
  console.log("Third-party licences are up to date.");
} else {
  for (const [path, text] of files) {
    // Write beside it, then swap, so a failed run never leaves half a file.
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
    console.log(`Wrote ${path} (${Math.round(text.length / 1024)} KB).`);
  }
}
