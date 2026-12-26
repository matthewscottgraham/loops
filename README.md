# Crusty Loops

[![CI](https://github.com/matthewscottgraham/loops/actions/workflows/ci.yml/badge.svg)](https://github.com/matthewscottgraham/loops/actions/workflows/ci.yml)

Sketch songs from MIDI loops on macOS, Windows, iPhone and iPad, and make music that follows a game. Write a loop, place linked copies of it on the timeline, and arrange, mix and export the song. Give a project several songs, sections that loop or jump, parameters and signals, then export it as a bank for the Unity package. Sound comes from a built-in General MIDI SoundFont, or any `.sf2` you choose (in Settings).

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/arrange-dark.png"><img alt="The arrangement: tracks of linked loops, with volume and pan automation lanes open" src="docs/screenshots/arrange-light.png"></picture>

## What it does

- **Arrange:** clips on tracks are linked copies of loops: edit one and every copy follows, or make it unique. Drag loops in from the Loops panel, change a loop's length by dragging a clip's right edge, and split, transpose or mute single clips. Extract loop turns part of the song into a new loop. Sections (Intro, Verse…) can be looped, duplicated or deleted with their bars. Tempo (with tap tempo), time signature and key can change during the song. The track header column collapses to a 64px strip or expands to a width you drag (⌘\).
- **Write loops:** a piano roll that snaps to the grid, shades notes outside the song's key and moves notes by steps of its scale, with a collapsible velocity lane and the other tracks drawn faintly behind. A Chords view builds a loop from chord blocks played as block chords or arpeggios. Drum loops open in a step grid. The tool shelf's Velocity card sets the selected notes — or the whole loop, or one drum sound — to Soft, Regular, Loud or any value on its slider, and Humanize varies them again so an aligned part doesn't sound mechanical.
- **Mix:** volume, pan, mute, solo, and reverb and chorus sends per track, plus automation lanes for volume, pan, reverb, chorus and vibrato: box-select, move, copy and paste points, and bend segments into curves. Automation moves, copies and pastes with the clips above it (toggle beside Snap). The master has low-pass, high-pass and echo lanes for the whole mix; the echo is timed in note values, so it follows the tempo. Up to three buses per song group tracks under a volume and those same effects of their own. Up to 15 instrument tracks (one MIDI channel each) and any number of drum tracks. Play with the metronome on, with a count-in.
- **Songs:** a project holds several songs, each with its own undo history. The song button in the top bar opens a card listing them, where each row previews or moves itself and the song you're in has its own actions below. Copy tracks and loops between songs, and update a copy when its source changes.
- **Interactive music:** a section can loop or go to another when it ends. Parameters (Intensity, Danger…) are 0–1 controls that move track volumes and sends, a bus's or the master's volume, filters and echo, or the tempo. Signals start songs, jump to sections at the next beat, bar or section end (cut or crossfade), set parameters, fade out, or play stingers that land on their hit point. Play mode fires them as a game would.
- **For games:** File → Export Bank for Games… writes every song with its parameters, signals and the sounds it uses as one `.loopsbank`. The runtime (`crates/loops-runtime`, MIT) plays it from C, and the Unity package wraps it (see [Unity](#unity)).
- **English and Spanish:** pick a language in Settings, or follow the system. In Spanish, notes, scales and keys are named in solfège (La menor, Rem7, Do4).
- **Light and dark:** two themes from the [Lost Century](https://lospec.com/palette-list/lost-century) palette. Appearance follows the system, or pick Light or Dark in Settings (⌘, on the Mac, the button at the end of the top bar, or the File menu on iPhone and iPad).
- **Files:** projects save as `.loops` files; on the Mac, new ones are packages with a file per song, made for git (File → Export as Single File… makes one to send). The app opens on a start screen listing the projects you worked on lately, and there is autosave, Open Recent, and crash recovery that keeps a copy of changes not saved yet. Imports MIDI (controller changes become automation lanes) and brings tracks and loops over from other Loops songs (File → Import from Project…). Exports MIDI and WAV for the song, the loop region or one loop. Exports play at the app's level, through the same master limiter.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/start-dark.png"><img width="420" alt="The start screen: New Project, Open Project and the projects opened lately" src="docs/screenshots/start-light.png"></picture>

| Loop editor | Drum steps |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.png"><img alt="The piano roll under the arrangement, editing the Lead track's melody" src="docs/screenshots/editor-light.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/drums-dark.png"><img alt="The drum step grid" src="docs/screenshots/drums-light.png"></picture> |
| **Master filters** | **Play mode** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/filters-dark.png"><img alt="Low-pass and high-pass automation lanes open under the Master row" src="docs/screenshots/filters-light.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/play-dark.png"><img alt="Play mode: signal buttons and parameter sliders beside the song, as a game would drive it" src="docs/screenshots/play-light.png"></picture> |

Help → Getting Started (or the help button in the top bar) walks through the basics; press **⌘/** for every keyboard shortcut. [DESIGN.md](DESIGN.md) has the design, the file formats and how each feature works.

## Install

Download the Mac `.dmg` (Apple silicon, macOS 12 or later) or the Windows installer (64-bit) from the [latest release](https://github.com/matthewscottgraham/loops/releases/latest). Crusty Loops updates itself from then on.

The Mac app is signed with a Developer ID and notarized by Apple, so it opens like any other app. The Windows installer isn't signed, so SmartScreen may say it protected your PC: choose **More info → Run anyway**.

### Unity

The Unity package plays banks from File → Export Bank for Games… on macOS, Windows, iOS and Android (Unity 6 or later). Download `unity-package` from the latest run of the [Unity package workflow](https://github.com/matthewscottgraham/loops/actions/workflows/unity-package.yml), then in Unity choose Window → Package Manager → + → Install package from tarball…. Add a **Loops Player** to a GameObject, give it a bank, and call `Signal`, `SetParameter` and `PlaySong` from your scripts. To work on the package, build this Mac's library with `scripts/unity-natives.sh macos-host` and add `integrations/unity/package.json` from disk; Unity removes the `.meta` files of libraries that aren't built, so don't commit those deletions.

## Build and run

Needs Rust (stable), Node 22+, Xcode command-line tools and [Git LFS](https://git-lfs.com) (for the SoundFont and icons).

```bash
npm install
npm run tauri dev
```

`npm run tauri build` makes an unsigned `.app` and `.dmg` in `target/release/bundle/`. The first time you open it, right-click the app and choose Open. `npm run dev` runs the UI alone in a browser at http://localhost:1420, with a silent stand-in for the engine.

### Releases and updates

Push a version tag (`git tag v1.2.3 && git push origin v1.2.3`, after bumping the version in `package.json`, `src-tauri/Cargo.toml`, `crates/loops-engine/Cargo.toml`, `crates/loops-runtime/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/gen/apple/looper_iOS/Info.plist` and `integrations/unity/package.json`). The Build workflow makes the macOS and Windows installers and a draft GitHub release. Write its notes on the draft, then publish it; that ships it, and the Release notes workflow copies the notes into the release's `latest.json` for the update notice's "What's new" (and again if you edit them later): the Mac and Windows apps check `releases/latest` at launch and daily (and on Crusty Loops → Check for Updates…), offer the new version, and install it after asking about unsaved changes.

Updates are signed. The private key lives outside the repo, in the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets; its public half is in `tauri.conf.json` (`plugins.updater.pubkey`), and the app refuses any update not signed with it. Losing the key means installed copies can't update again, so keep a backup. Without the secret, the workflow still builds installers but no update files.

The Mac build is signed and notarized when these repository secrets are set (without them it's unsigned, and macOS blocks it):

| Secret | What it is |
|---|---|
| `APPLE_CERTIFICATE` | The Developer ID Application certificate and its private key, exported from Keychain Access as a `.p12`, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The password chosen when exporting the `.p12` |
| `APPLE_SIGNING_IDENTITY` | The certificate's name, `Developer ID Application: Name (TEAMID)` (`security find-identity -v -p codesigning` lists it) |
| `APPLE_ID` | The Apple Account email of the developer membership |
| `APPLE_PASSWORD` | An app-specific password for that account (account.apple.com → Sign-In and Security → App-Specific Passwords), not the account password |
| `APPLE_TEAM_ID` | The 10-character team ID, in brackets at the end of the certificate's name |

The build checks the signature, notarization and stapled ticket, and fails if Gatekeeper would refuse the app.

### iPhone and iPad

| Arrangement | Chords |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/compact-dark.png"><img alt="The compact layout on an iPhone in landscape" src="docs/screenshots/compact-light.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chords-dark.png"><img alt="The Chords view on an iPhone: chord blocks, their rhythm and the Chord tool" src="docs/screenshots/chords-light.png"></picture> |

Needs Xcode and an iOS simulator runtime that matches Xcode's SDK version exactly. Your Apple team ID comes from the environment, not the repo:

```bash
export APPLE_DEVELOPMENT_TEAM=XXXXXXXXXX
npx tauri ios build --debug --target aarch64-sim
```

Then install `src-tauri/gen/apple/build/arm64-sim/Loops.app` in the simulator. For a device, build with `--target aarch64 --export-method debugging` and install it with `xcrun devicectl device install app`. The iOS build bundles `dist/` rather than loading the dev server, so rebuild after UI changes.

Builds write your team ID into the Xcode project. Run this once per clone, so git strips it out of commits (CI fails if a team ID gets in):

```bash
git config filter.strip-team.clean "sed '/DEVELOPMENT_TEAM = /d'" && git config filter.strip-team.smudge cat
```

## Tests

```bash
npm test                                         # UI and model tests (Vitest)
cargo test --workspace                           # engine and app tests
cargo test --workspace -- --include-ignored      # also plays through the audio device
```

CI runs the type-check, the UI tests, clippy (no warnings allowed), the engine tests and a check that the third-party licences are current, on every push to main and on pull requests. When the engine, the runtime or the Unity package change, the Unity package workflow builds the runtime for each platform, tests it on macOS, Windows and the iOS Simulator, and packs the package.

## Screenshots

The images above come from `npm run screenshots` (needs Google Chrome). It builds the UI in a screenshots mode, sets up each scene from the demo song (`src/screenshots.ts`), and captures it in the light and dark themes with headless Chrome into `docs/screenshots/<scene>-<light|dark>.png`. The README shows whichever matches your GitHub theme. Run it again after UI changes; add a scene by adding a name to `SCENES` and a `shot` line to `scripts/screenshots.sh`.

## Layout

| Path | What's there |
|---|---|
| `src/model/` | Project types, time maps, automation, the compiler to the engine's format, edit recipes, the undo store |
| `src/state/` | App stores: project, transport and engine sync, view, piano roll |
| `src/components/` | The UI: transport, timeline, track headers, piano roll, step grid |
| `src/files/` | The `.loops` format, MIDI reading and writing, export |
| `crates/loops-engine/` | The audio engine (MIT): real-time sequencer, synth (rustysynth), master bus, offline rendering for WAV export. Owns no thread or device; the host's audio callback pulls frames |
| `crates/loops-runtime/` | Plays exported banks in games (MIT): a C library ([header](crates/loops-runtime/include/loops.h)) and `loops-render`, which plays a bank to a WAV file |
| `integrations/unity/` | The Unity package (MIT): `LoopsPlayer`, the `.loopsbank` importer, an inspector and a sample |
| `src-tauri/src/engine.rs` | The app's audio output: opens the device with cpal and drives the engine |
| `src/i18n/` | The UI's text: `t()`, the language setting and the Spanish table |
| `src-tauri/src/` | File I/O and dialogs, settings, menus (`i18n.rs` translates them) |

## Licence

Loops is free software under the [GNU General Public License v3.0](LICENSE) or later, except its audio engine in `crates/loops-engine` and game runtime in `crates/loops-runtime`, which are under the [MIT licence](crates/loops-engine/LICENSE) so other projects can embed them. The bundled GeneralUser GS SoundFont is © S. Christian Collins, under [its own licence](src-tauri/resources/GeneralUser-GS-LICENSE.txt).

The app also bundles the licence of every Rust crate and npm package it ships with, in [`THIRD-PARTY-LICENSES.txt`](src-tauri/resources/THIRD-PARTY-LICENSES.txt), and shows it under Crusty Loops → Acknowledgements (File → Acknowledgements on iPhone and iPad). After adding, removing or updating a dependency, regenerate it and commit the result; CI fails if it's out of date:

```bash
npm run licenses
```
