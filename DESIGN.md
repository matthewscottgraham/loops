# Crusty Loops: Design

(Originally called 17t Looper, then Loops. Projects are `.loops` files; older `.17t` files still open.)

**The name.** Only the name people see is Crusty Loops. The bundle ID (`com.matthewscottgraham.loops`), the `.loops` file type, the name saved inside project files (`"app": "Loops"`), the crates and the repository keep "Loops", so updates, file associations and saved projects carry on. Two places keep the product name "Loops" on purpose: `tauri.windows.conf.json`, as the Windows installer keys its install folder and uninstall entry on the product name and a new one would install a second copy beside the old; and `tauri.ios.conf.json`, as the tauri CLI finds the built iOS app by that name (`PRODUCT_NAME` in the Xcode project). iOS shows Crusty Loops through `CFBundleDisplayName`. Release files have their spaces turned into dashes (build.yml), as GitHub would rename them and break `latest.json`.


An app for sketching music ideas: build looping MIDI patterns, arrange them on a timeline, play them back with a General MIDI SoundFont, and move material in and out via MIDI and TuxGuitar files. It runs on macOS, iPhone and iPad.

## 1. Decisions (from the interview)

| Area | Decision |
|---|---|
| Platform | macOS desktop app at first; iPhone and iPad came after v1 (§9) |
| Shell | Tauri (Rust backend + webview UI) |
| Frontend | React + TypeScript; timeline and piano roll drawn on canvas |
| Audio engine | Rust: sequencer + SoundFont synth (`rustysynth`), output via `cpal` |
| Sound | Bundled small free GM SoundFont, user can load their own `.sf2` |
| Loop model | Timeline arrangement; loops are **patterns**, placed as **linked clips** ("make unique" breaks the link) |
| Tempo / meter | Tempo map and time-signature map that can change at any bar |
| Tracks | Volume, pan, mute, solo, GM instrument (drums on ch. 10); master volume |
| Piano roll | Draw/move/resize/delete, multi-select, copy/paste, snap and quantize (incl. triplets), velocity lane, scale/key highlight with optional snap-to-scale |
| Transport | Play/stop, timeline loop region, loop-audition of the clip in the editor |
| Editing | Full undo/redo |
| MIDI input | None in v1 (mouse only) |
| Import | `.mid` (type 0/1) and TuxGuitar `.tg`. Each source track → one long clip, plus a split / "extract loop" tool |
| `.tg` fidelity | Notes only: pitch, timing, velocity, ties, tempo/time-sig, instrument. Bends, slides, vibrato and tab positions are ignored |
| Export | Whole arrangement as a type-1 `.mid` with tempo and time-signature maps |
| Saving | Own project file (JSON, `.loops`) |

## 2. Architecture

```
┌──────────── React UI (webview) ────────────┐
│ Project store (source of truth + undo)     │
│ Timeline · Piano roll · Mixer · Transport  │
│ Import/export parsers (TS)                 │
└───────────────┬────────────▲───────────────┘
   Tauri commands│            │events (playhead ~30 Hz,
   (snapshot/diff)            │ engine status)
┌───────────────▼────────────┴───────────────┐
│ Rust engine (crates/loops-engine, MIT)      │
│ Scheduler: flattens clips → event list      │
│ rustysynth synth → master filters → bus     │
│ src-tauri: cpal output, file I/O, menus     │
└─────────────────────────────────────────────┘
```

- **The UI owns the project state.** Each edit produces a new immutable state (undo = stack of states or patches). After each change the UI sends the engine a compiled, flattened **playback model**: per-track note events in absolute ticks, plus the tempo map and mixer values.
- **The engine owns time.** The audio callback renders the synth in blocks; the scheduler turns ticks into sample positions using the tempo map and fires note on/off with sample accuracy. Playhead position is sent back to the UI as events.
- **Live updates while playing:** the engine swaps in a new playback model between audio blocks (lock-free handoff, e.g. `arc-swap` or a ring buffer). Notes sounding at the time of the swap are released cleanly.
- **Mixer changes** (volume/pan/mute/solo/master) go through a lightweight command, not a full model rebuild, so faders respond instantly. They map to CC7/CC10 per channel plus engine-side gain.
- **The engine is its own crate** (`crates/loops-engine`, MIT; the app stays GPL). It has no Tauri or cpal in it: the host pulls audio with `Player::render` and talks to it through a `Controller` (`player::link`), so the app's cpal stream (`src-tauri/src/engine.rs`), audio export and, in v2, the game runtime all drive the same code (docs/V2.md).
- **Parsers live in TypeScript.** MIDI and `.tg` import/export are pure functions over bytes. That keeps them testable in isolation and close to the data model. Rust only reads and writes the files.

## 3. Data model

Time is stored in **ticks, PPQ 960**. Bars and beats are always derived through the time-signature map.

```ts
Project {
  version: number
  ppq: 960
  tempoMap:   { tick: number; bpm: number }[]                 // first at tick 0
  meterMap:   { bar: number; num: number; den: number }[]     // first at bar 0
  master:     { volume: number }
  tracks:     Track[]
  patterns:   Record<PatternId, Pattern>
  clips:      Clip[]
  loopRegion: { startTick: number; endTick: number; enabled: boolean } | null
  key:        { root: PitchClass; scale: ScaleName } | null   // for highlighting
  keyChanges: { tick, root, scale }[]                          // later keys, on bar lines (the Key lane)
  chordFavourites: { root, typeId, inversion }[]              // chords pinned in the Chord tool
}

  sections:   { id, tick, name }[]                             // named parts of the song, on bar lines
  view?:      { lanes?: Record<TrackId, AutoParam[]> }         // automation lanes left open; not undo steps

Track   { id, name, color, program: 0-127, isDrum: boolean,
          volume: 0-1, pan: -1..1, mute: boolean, solo: boolean,
          reverb: 0-1, chorus: 0-1,                            // effect sends, CC91 / CC93
          automation?: { [param]: { tick, value: 0-1, step? }[] } }  // volume, pan, reverb, chorus, vibrato

Pattern { id, name, lengthTicks: number, notes: Note[] }      // the "loop"
Note    { id, pitch: 0-127, startTick, durationTicks, velocity: 1-127 }  // relative to pattern

Clip    { id, trackId, patternId, startTick: number,
          lengthTicks: number,     // at most the pattern's length after offsetTicks
          offsetTicks: number }    // where inside the pattern playback starts
```

- **Linked instances:** clips that share a `patternId` share notes. "Make unique" clones the pattern and repoints that clip.
- **Arbitrary loop lengths:** `Pattern.lengthTicks` is set in bars (any whole number, optionally beats) and converted using the meter at the clip's position. Dragging a clip's right edge changes it too, for every linked clip: longer adds empty bars, shorter hides notes (they come back if it grows again). Clips after a growing one are pushed along, only as far as they must go, taking their automation if it follows clips. A clip that starts past a shorter end goes. A clip that stops short of the loop's end (after a split, say) shows more or less of it, and changes the loop only past its end. Clips never repeat their loop: place another linked clip instead. Older projects' repeating clips become linked clips, one per pass, on opening (`splitRepeats`).
- **Channels:** tracks get MIDI channels in order, skipping 10. Drum tracks use 10.

## 4. UI layout

```
┌ Transport: ▶ ■ ⟲loop │ BPM 120 │ 4/4 │ bar:beat │ key/scale │ master vol ┐
├ Track headers ──────┬ Timeline (bars ruler + tempo/meter lanes) ─────────┤
│ name  M S  vol pan  │ [clip A ][clip A' ]      [clip B        ]          │
│ instrument ▾        │      [clip C          ]                            │
├─────────────────────┴──────────────────────────────────────────────────────┤
│ Piano roll for selected clip (keys │ notes grid │ velocity lane)          │
│ snap ▾  quantize  length: [4] bars  audition ⟲  make unique               │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Timeline:** drag to move clips, drag the right edge to change the loop's length, Alt-drag to place a linked copy, split at playhead, "extract loop" from a selection. The tempo and meter lanes edit change points.
- **Piano roll:** opens the selected clip's pattern. Linked clips show a link badge. Audition mode cycles the pattern from its start at the current tempo, independent of the song position.
- **Keyboard:** Space play/stop, Cmd-Z / Shift-Cmd-Z undo/redo, Cmd-C/V/D, Delete, Q quantize, L toggle loop region.
- **Writing:** text in the app is short. Labels, hints, tooltips and dialogs say what's needed and don't explain what a user would reasonably understand (what a slider or a Delete button does, what undo is). A hint earns its place only when the behaviour isn't obvious.

## 5. File formats

**MIDI import:** type 0 and type 1 files. Type 0 is split by channel into tracks. Ticks are rescaled to PPQ 960. Tempo and meter meta events go into the maps. Program change sets `Track.program`. Channel 10 sets `isDrum`. Each track becomes one pattern plus one clip covering its full length. Controllers (`importAutomation.ts`): CC10/91/93 that never change set pan and the sends, and ones that change become lanes, starting at the GM default before the first change; CC1 becomes a Vibrato lane. Track volume is the loudest CC7, and the Volume lane is CC7 relative to it times CC11 (a level that never changes folds into the volume). A value held longer than a 32nd note before a jump of more than one step becomes a held point; ramps are thinned (Ramer–Douglas–Peucker, within one controller step), so Loops' own MIDI exports come back with their lanes. Controllers on a track with no notes go to the tracks playing that channel. Drum tracks keep the Volume lane only and warn about other changes.

**MIDI export:** type 1 file. Track 0 holds the conductor (tempo, time signatures, track names). Then one track per project track, with program, CC7/CC10 from the mixer and the flattened notes. Muted tracks are excluded, and solo is respected (matches what you hear).

**TuxGuitar `.tg` import:** parse the binary format, then walk measures → beats → voices → notes. A note's pitch is the string's tuning plus the fret. Tied notes merge into the previous note. Measure headers supply tempo and time-signature changes. Each TG track becomes a project track with its program, and the percussion flag maps to `isDrum`. Effects are ignored.
> Sample files (from 2008–09) are kept locally in `sampleTGs/`, not in the public repository; the tests that read them skip when the folder is missing. They are in the legacy binary formats `TuxGuitar File Format - 0.9`, `1.0` and `1.1`. The parser reads all three, using TuxGuitar's own readers as the spec (`TuxGuitar-compat/.../io/tg/v09`, `v10`, `v11` `TGSongReaderImpl.java`). 0.9 stores notes as a flat list of components; 1.1 adds a second voice per beat and moves solo/mute into the track header. Newer `.tg` versions (1.2 on) can be added the same way.

**Project file (`.loops`, formerly `.17t`):** the `Project` JSON above, versioned so later versions can migrate older files. Format 2 added a clip's `transpose` and `muted`; format 3 added a track's `automation`. Format 5 added a loop's `key`: its notes are written in that key, so each is also a scale degree, and a loop played in another key moves each note to the same degree there, as chord parts do (`model/loopKeys.ts`; drum loops never move). Loops without one take the key where they first play when a song is opened or its key is changed. The piano roll shows a loop in the key where the open clip starts, and an edit first rewrites the loop in that key, in the same undo step (`editLoop`). Format 6 added the master's filter lanes (`Project.master.automation`, low-pass and high-pass). Format 7 holds several songs: `project.songs` is a list of songs, each a `Project`'s fields with its own `id` and `name`, plus `activeSong`; older files open as one song (`parseDocument`). An older Loops refuses a newer format rather than play it wrong.

## 6. Tech stack

- Tauri 2, Rust stable, `rustysynth`, `cpal`, `arc-swap`, `serde`
- React 18 + TS, Vite, Zustand (store) + Immer patches (undo), canvas rendering for timeline and roll
- MIDI parsing/writing: `midi-file` (npm) or a small in-house reader/writer
- Bundled SoundFont: **GeneralUser GS** (permissive licence, ~30 MB). TimGM6mb (~6 MB, GPL) is the fallback if size matters
- Tests: Vitest for parsers and model ops (round-trip MIDI fixtures), `cargo test` for scheduler timing math

## 7. Milestones

1. **Skeleton:** Tauri + React app, Rust engine plays a hard-coded pattern through the SoundFont.
2. **Model + transport:** project store, undo/redo, tempo/meter maps, play/stop/loop region, playhead sync.
3. **Tracks + mixer:** add/remove tracks, instrument, volume/pan/mute/solo, master.
4. **Timeline:** clips, linked instances, resize, split, make unique.
5. **Piano roll:** editing, snap/quantize, velocity lane, scale highlight, audition.
6. **Files:** save/open `.loops`, MIDI import/export, extract-loop tool.
7. **TuxGuitar import** (needs sample files).
8. **Polish:** keyboard shortcuts (and a ⌘/ sheet listing them), load a custom `.sf2` (remembered in the app's settings file), app icon and About box, `.loops` file association, macOS app bundle and `.dmg` (unsigned).

## 8. Out of scope for v1

MIDI keyboard input/recording (not planned: Loops is mouse-first), external MIDI out, Guitar Pro files, rendering guitar effects, audio tracks, plugins, Windows/Linux. (iOS was out of scope for v1 and came later.)

## 9. After v1

- **iPhone and iPad:** the same app built for iOS with Tauri. A compact layout for short or narrow screens (one-row transport, narrower headers), bigger touch targets, a command bar with the File menu and edit tools in place of the menu bar, and tap for menus where the Mac right-clicks. Projects save in the app's Loops folder (On My iPhone → Loops); exports go to the share sheet. Questions and notices are asked in the page, as a native alert makes the web view miss the next taps. Safe-area insets come from the app (`safeArea.ts`), as the iOS window reports portrait insets in landscape.
- **Effects:** per-track reverb and chorus sends (CC91/93), live like the other mixer values. Drum tracks share channel 10, so the highest send wins. Projects from before default to the synth's own reverb (40/127).
- **Export:** one pass of a loop, or the loop region, as MIDI (tempo and meter maps sliced to start at 0).
- **Open Recent and crash recovery:** the recent list lives in the settings file and rebuilds the File menu. While the project has unsaved changes the UI writes a copy (throttled to every 2 s) to the app's data folder; it's removed when the changes are saved or discarded, so one found at launch means a crash.
- **Autosave:** a project with a file is written back to it 1.5 s after an edit (`document.ts`); undo is an edit like any other. Quit, New and Open save it too, and only ask when there's no file yet or the save fails. A failed save shows one message, then tries again after each edit. On the Mac a project with no file waits for Save, covered by the recovery copy; on iPhone and iPad it gets one in the app's folder.
- **Project packages** (docs/V2.md §3): a project can be a folder with a file per song, for git. `projectPackage.ts` makes and checks the files' text: keys in a fixed order, and one line per note, clip or point (`layOut`). `package.rs` reads and writes the folder: only files that changed, only names it would make itself, and never through links. They cross the bridge as one JSON object of text by file name. The document keeps which file each song has (`songFiles`), so renaming a song keeps its file. New projects and Save As make packages on the Mac (`makesPackages`); single files stay single files until Save As, and File → Export as Single File… makes one to send. iPhone and iPad open and save both, and make single files. The package's type is in `tauri.conf.json`. The iOS picker can't filter for packages, so it offers every file and a wrong choice gets a message (`picker`, `project_at`). Windows has no packages: it opens one by its `project.json`, and `tauri.windows.conf.json` has its own `fileAssociations` without the package, so change both lists.
- **Changes made outside the app** (git, another editor): the UI keeps the `version` (a fingerprint of the contents) of the file it last read or wrote, and `save_file` refuses to replace any other version. With nothing unsaved, the project reloads when the window comes to the front, staying on the same song. Otherwise the next save asks whether to reload or save over it. A file that can't be read (half-way through a merge) leaves the open project alone. The recovery copy keeps the version too.
- **Sections:** named markers on bar lines; each runs to the next or to the song's end. Duplicate inserts a linked copy of the bars (splitting clips at the edges and copying tempo/meter changes); delete removes the bars and closes the gap.
- **Loops panel:** every pattern in use, draggable onto a track as a linked clip.
- **Groove:** Q / ⇧Q snap notes to the grid (starts, or starts and lengths); ⌥↑/↓ moves notes by scale degrees. The Quantize (with swing), Groove (humanize, strum) and Key & scale cards were removed when the loop editor was simplified (notes always snap now); `quantizeNotes` keeps its swing option for later.
- **Piano roll:** other tracks' notes drawn faintly; drum loops open in a step grid by default.
- **Audio export:** the song, the loop region or one loop as a 16-bit 44.1 kHz WAV. Rust renders it off the audio thread with a synth of its own built from the loaded SoundFont, so playback carries on; progress comes back on a channel and it can be cancelled. The song and region get the reverb tail (until silent, at most 5 s); a loop is the second of two passes, so it joins up when repeated. It goes through the same master bus as the app (below), so the file is as loud as playback. Capped at 15 minutes (the render is held in memory). On iPhone/iPad the file goes to the share sheet from a Share button, as the sheet only opens from a fresh tap. MIDI and audio export share `exportModel` so they pick the same notes.
- **Metronome and count-in:** the engine clicks on each beat of the time-signature map (an accent on beat 1), so it follows meter changes, seeks and loop wraps. The UI sends the meter map with the playback model (an audition gets the meter where its clip starts). The click is a short synthesized sine mixed in after master volume and the level meter, so it isn't in the song, the meter or exports. A count-in of 1–2 bars in the meter at the cursor plays before the song starts, even with the metronome off; transport reports the beats left so the UI shows "Count-in N" and holds the playhead until the song starts. On/off, volume and count-in are app settings (the settings file), not part of the project. K toggles it.
- **Clip transpose and mute:** each clip can play its loop up to two octaves higher or lower, or be muted, without breaking the link. Transpose is applied in `clipNotes` after the key, so playback, both exports, clip thumbnails, the other-track notes in the piano roll and Extract loop (which bakes it into the new loop) all follow; drum tracks ignore it. Muted clips are skipped when the song is compiled; an audition still plays them. The piano roll shows the loop's own notes, with a "Plays +5 in this clip" note. Saving bumped the file format to 2.
- **Master bus:** the app and audio export share one master bus (`crates/loops-engine/src/master.rs`): master volume, a fixed +9 dB make-up gain (rustysynth halves its output and GM SoundFonts leave lots of headroom, so songs used to play around −12 dBFS), then a look-ahead peak limiter with its ceiling at −1 dBFS. The limiter holds the lowest gain needed over the next 1.5 ms and averages it over that window, so the cut ramps in before a peak and nothing passes the ceiling; it lets go over about 100 ms. With the master at its default the demo peaks around −3 dBFS and isn't limited at all; everything turned up gets a few dB cut on a tiny share of samples. The level meter reads after the limiter, so it no longer shows clipping; the metronome click is added after it. Replaced normalizing each export to −1 dBFS, which made files much louder than playback.
- **Automation:** lanes belong to tracks (`Track.automation`), with points at ticks holding 0–1 values that ramp to the next point or, with `step`, hold until it. Volume drives CC11 expression (resting at 127, so it scales the track's volume slider, CC7); pan, reverb and chorus drive CC10/91/93 in place of the track's setting; vibrato drives CC1 modulation. `compile` turns lanes into CC events, sampled every 64th note along ramps and sent only when the 7-bit value changes. The engine sorts them before notes at the same tick, catches each lane up to its value on seek, loop wrap and new songs, and the mixer leaves an automated controller to its lane (it resends the track's setting when the lane goes). Drum tracks share channel 10, so they get Volume only, applied to each hit's velocity. Both exports carry the CCs (a region starts each lane at its value there). Duplicating a section copies its points and moves later ones on; deleting one removes them and pins the value either side of the cut. Which lanes are open is saved with the project (`view.lanes`, by track id) through the store's `setView`, which marks the project edited but adds no undo step; undo patches never touch it, and the engine ignores view-only changes. rustysynth has no filter, so there's no per-track cutoff lane; the master has filter lanes instead (below). Saving bumped the file format to 3.
- **Editing many automation points, and curves:** a selection is a set of point indices in one lane (`state/automation.ts`). Drag empty lane space to box-select (⇧ adds; on touch, hold then drag); a click that doesn't move adds a point. ⇧-click toggles a point, ⌘A selects the lane, Esc clears; the header shows "3 selected" ("3 pts" in the compact layout). Dragging moves the selection together (`movedPoints`): clamped so values stay in 0–1 and ticks at 0 or later, replacing the unselected points it lands on; ⇧ moves values only, finely; ⌘ ignores Snap. ⌫ deletes; ⌘C/⌘X/⌘V use an automation clipboard of their own (ticks relative to the first point) and paste at the playhead into the selected lane or the last one clicked, any lane or track; ⌘D repeats the selection after itself in whole bars. A paste replaces what's inside its span and pins the values at its edges. Clicking a lane sets an `automation` focus, so `editor()` routes these commands there. `AutoPoint.curve` (−1 to 1) bends the segment after a point as `x^(2^(3·curve))`; positive starts slowly, `step` wins. A handle at each segment's middle (on hover, or on the selected points' segments) drags to bend it through the value dragged to (`curveThrough`), or ⌥-drag the segment; double-click it, or Straighten in the point menu, to straighten. `valueAt` follows curves, so playback and both exports needed nothing new. `withPins` splits a curved segment by fitting each half and adds midpoints where a half strays more than half a CC step. Each gesture is one undo step. File format 4.
- **Automation follows clips:** moving, copying (⌥-drag), duplicating and pasting clips takes the automation under them: on the clip's own track, every lane with a point in [start, end), touching clips joined into one span (`mergeSpans`). `liftSpan` takes each lane's slice pinned at the span's edges; a move clears the source (`clearSpan`: the values just outside are pinned, so the line ramps across as if the points were deleted), and `laySpan` puts it down like a paste, pinning the values around it (an empty lane at its resting value). Everything is lifted before anything is laid, so a move onto its own old place works. The clip clipboard keeps the lifted automation by track and tick offset; pasting onto a drum track keeps volume only. Delete, cut, resize, split and Extract loop leave lanes alone, so cut then paste copies automation rather than moving it. It's part of the clip edit's undo step. The toggle beside Snap ("Automation follows clips", `aria-pressed`) is on by default and saved as `project.view.automationFollows: false` when off, outside undo; an older Loops ignores it. During a clip drag, the open lanes of the dragged clips' tracks outline where the carried automation will land.
- **Engine crate (1.2):** the engine moved from `src-tauri/src/engine` into `crates/loops-engine` (MIT) in a Cargo workspace at the repo root, so builds land in `target/` there. `player.rs` holds what the audio callback did (commands, the garbage channel for freeing off the audio thread, the shared playhead atomics) behind `link()` → `Controller` + `Endpoint` and a host-pulled `Player`; `soundfont.rs` lists presets. The app keeps only the cpal device layer. This is milestone 1 of v2 (docs/V2.md).
- **Master filters (1.2):** the master row under the tracks has an A button for two automation lanes, Low-pass and High-pass: 12 dB/oct Butterworth biquads on the mixed signal (`filter.rs`), before the master bus. A lane's 0–1 value maps to 20 Hz–20 kHz on a log scale (`cutoffHz`); a low-pass at 1 or a high-pass at 0 is bypassed, which is also where they rest with no lane. Lanes edit like track lanes (points, curves, selection) and follow section duplicate and delete; they don't move with clips. `compile` sends them as `masterControls` (16-bit values, sampled every 64th note along ramps); the engine glides to each value over ~20 ms so sweeps don't click, and jumps straight there on seek, loop wrap and new songs. Audio export follows them; MIDI export can't carry them. File format 6.
- **Import from Project (1.2):** File → Import from Project… reads another `.loops` file (through `parseProject`, so it's checked like any open) and shows its tracks and loops. A ticked track comes in as a copy of its instrument, mix and effects; "with their clips" (on by default) also brings its clips at the same bars, the loops they play and its automation. Ticked loops go onto a chosen track, or new tracks like their own, one after another from the playhead and after any clips already there, so nothing is overwritten; drum loops only go on drum tracks. Everything gets new ids and unclashing names, loops keep their key (so they follow this song's keys), ticks are rescaled if the resolutions differ, and the instrument-track limit is kept (what's left out is listed afterwards). One undo step (`model/importProject.ts`). v2's copy track to song and import loop build on this.
- **Songs (v2 milestone 2):** a project holds up to 100 songs, each its own arrangement with its own tracks, loops, tempo, key and undo history. The song being edited lives in the project store as before, so the editor didn't change; the others wait in `state/songs.ts` with their histories and swap in when chosen (the song button at the left of the top bar: switch, New Song at this song's tempo and key, Duplicate, Rename, Move Up/Down, Delete, which asks). Changes to the list aren't undo steps but mark the project edited; an edit to a song that isn't shown (Copy to Song) goes into that song's own history. The track menu's **Copy to “Song”…** copies a track, with or without its clips, loops and automation; **Import from Another Song…** opens the Import from Project dialog on this project's other songs. Loops copied between songs keep `Pattern.source` (the song, the loop and a fingerprint of what it played, `loopHash`): when the source changes, the Loops panel and piano roll show "Changed in “Song” · Update", which takes the source's notes, length, key and chords again in one undo step; the loop's menu also unlinks it. Links to a deleted song are ignored and dropped on the next open. File format 7.
- **Starting song:** shipped builds open a new, empty song (one instrument track, as File → New makes). The demo song (`model/demoProject.ts`) is for development (`npm run dev`, `tauri dev`), tests and the README screenshots; Vite leaves it out of production builds (`state/project.ts`).
- **Song names:** a new project's song is "Song 1"; New Song takes the next free "Song N" (N counting up from the number of songs). On the phone's loop page the song button is hidden: the bar has no room, and switching songs closes the loop anyway.
- **Alerts (Mac):** native alerts (ask, message, save changes?) are sheets on the Loops window (`files.rs` `alert`). Without a parent window the dialog library uses the system's notification alerts, which may never appear: the crash-recovery question at launch never showed, and every later alert and file action (Save, Open, Quit) waited behind it.
- **Song menu (Mac):** New Song (⌥⌘N), Duplicate, Rename, Next and Previous Song (⇧⌘] and ⇧⌘[, wrapping round), Import from Another Song and Delete, the same commands as the song button (`state/songCommands.ts`).
- **Find Key:** the piano roll's Find Key button (Key on the phone; instrument loops in the Notes view) suggests the key the loop's notes are in (`model/keyFinder.ts`). The notes' lengths per pitch class are matched against the Krumhansl–Kessler major and minor profiles, which find the key signature; between that key and its relative (same notes) the tonic is the one the bass lands on more at bar downbeats, the first counting double, since the profiles lean to the major (A–F–C–G reads as A minor, not C major). The card lists that pair and the next best key, marks the song's key, and says "a close call" when it isn't clear. Use makes the choice the song's key from where the current key starts and labels the loop as in it, so the loop sounds the same; other loops there follow, as with any key change (`keyFromLoop`, one undo step). Major and minor only: modes share their notes with a major key and can't be told apart this way.
- **Default key:** new projects (and the app at launch) and new songs start in C major, or a new song takes the current song's key; imports keep the key they find, or none.
- **Section ends and jumps (v2 milestone 3):** a section says what happens at its end (`Section.end`): carry on (none), **loop** until told otherwise, or **go to** another section; the section menu sets it, and the lane marks it at the section's end (↻, or → and the name). `compileSections` sends each section's span with the tick it jumps to; the engine's sequencer jumps there at the end as it wraps the loop region (notes released, controllers chased). The loop region, when on, wins over section ends. `jump(tick, when)` waits for `now`, the next `beat` or `bar`, or the `sectionEnd` of the section playing (the song's end outside sections), and replaces a section's own end at that point; a newer request replaces one waiting, and seek or stop drops it. While playing, the section menu jumps there (Now, next beat, next bar, when this part ends). Audio export plays the song as laid out, without section ends. Removing or deleting a section makes ends that went to it carry on; ends are checked when a file is read (an end going to itself is a loop). Format 7 (unreleased), so no version bump.
- **Delete prompts:** a question about something that can't be undone (`fileIO.ask(…, destructive)`, e.g. Delete Song) has Cancel as the default button, so Return keeps things as they are.
- **Parameters (v2 milestone 3):** named 0–1 controls a game sets (Intensity, Danger…). The list belongs to the project (`LoopsDocument.parameters`: id, name, where it starts), shared by every song so the runtime finds them by name; adding, renaming and removing them aren't undo steps, like the song list. What a parameter moves belongs to each song (`Project.paramMappings`), with undo: a track's volume, reverb or chorus, or the master volume, low-pass or high-pass, along a curve from the parameter's value to a level (the panel sets the level at 0 and at 1; the file allows up to 32 points). A volume or send target scales the level as set (1 = as set): volume on top of volume automation (which drives expression), a send on top of the mixer or a send lane (the lane's values are scaled). A filter target sets the filter's position like a filter lane; with both, the more closed wins (lower low-pass, higher high-pass). New mappings start sensibly: volume and sends rise from none to as set, the low-pass closes from off to 317 Hz, the high-pass opens to 632 Hz. The song carries each parameter's value and its mappings by index (`parameterValues`, `mappings`); the slider sends `set_parameter`, and the engine glides there over 0.25 s (`PARAMETER_GLIDE_SECONDS`) and rescales the volumes every 64 frames, without rebuilding the song. A new parameter starts at its value; a new song keeps gliding to the value the host set. Tracks sharing a channel are balanced by velocity, as with faders. Audio export uses the values the song was sent with. Mappings of a removed parameter or track are dropped when saving and reading. The panel opens from Parameters in the top bar: a slider per parameter, "Start at" to save where it starts, and per song what it moves. Format 7 (unreleased), so no version bump. Next target: tempo.
- **Signals and Play mode (v2 milestone 3):** a signal is a named trigger a game fires (Combat starts, Player died…). Signals belong to the project (`LoopsDocument.signals`: id, name, actions) and editing them isn't an undo step, like parameters. Each runs its actions in order: play a song from its start or go to a section of any song (now, next beat, next bar or when the section ends; a cut, or a fade of up to 60 s), set a parameter (optionally over up to 60 s, at a steady rate; otherwise the 0.25 s glide) or stop (optionally after a fade). `state/signals.ts` fires them through the same engine calls as the rest of the app (`jump`, `play_song`, `set_parameter`, `stop`). Stopped, playing a song starts it and going to a section only moves the playhead. An action whose song, section or parameter is gone is marked and skipped; saving and reading drop the ones that point at nothing. Play mode is a side panel opened from the arrangement's shelf, one at a time with Loops: the song, the section playing and the waiting jump ("Next: Theme at bar 5", from the transport report's `pendingJump`), signals as buttons edited in place, and parameters as sliders. The slider shows where a glide is heading, not where it is. Limits: 128 signals, 16 actions each.
- **Two decks and crossfades (v2 milestone 3):** the player has two decks (`deck.rs`), each a synth, sequencer, master filters and fade gain; their mix goes through the limiter. The front deck is the one the host sees and edits. `play_song` gives it a song to start at a `JumpWhen`: at that moment the song starts on the idle deck, which becomes the front, and the other fades out playing on (equal power), or with no fade lets its notes ring out over at most 3 s. Then it's reset and costs nothing. Fading between two sections of one song works the same way, with the song on both decks. If the idle deck is still fading when it's needed, it's silenced in 30 ms first; "now" is then that much late. Stop, seek or another request drops one that's waiting. A moment never falls past the end of the loop region, section or song that playback turns at, or it might never come. The metronome follows the front deck only, and a cued song doesn't count in.
  - **Song numbers:** each load of a song has a number from the host, only going up, so edits reach the right song. The same number updates it (playing or waiting), a higher one replaces the front deck's song, and a lower one is an edit to a song that has made way, and is ignored. Transport reports carry the number; `state/transport.ts` shows the new song when its number comes up, without stopping or sending it again (unless it was edited while it waited).
- **Stingers (v2 milestone 3):** a song played once over the music, on a third deck (`stinger.rs`). The signal action sets the song, `when` and the music's level under it (`duckTo`, 0–1, 50% to start with). The hit point (`Project.hitTick`, a beat among the first 32, or its start) and "Keep its own tempo" (`Project.keepsTempo`) belong to the stinger's song: they're edited from the action but undone in that song, move when its sections are duplicated or deleted, and the ruler shows a flag at the hit. The song's loop region and section ends are ignored.
  - **Timing:** `Sequencer::slack` finds the first `when` point with room for what comes before the hit, following playback round loops, through section ends and a waiting jump, and the stinger starts when no slack is left. It's worked out again every 64 frames, so edits and seeks meanwhile are fine. A song waiting to start isn't looked through: if it starts first, the hit is worked out in the new song. With "now", or with nothing playing, it starts at once. It follows the tempo of the music under it and keeps the last one if the music stops.
  - **Ducking:** the mix of both song decks goes down over 0.2 s as the stinger starts and back over 0.8 s once its last bar ends, while its notes ring out. The metronome isn't ducked.
  - One at a time: a new one silences the last in 30 ms, as it starts. Stop ends it; fading the music out, seeking or changing song doesn't, so a signal can fade the music out and play a stinger over it.
- **Song and loop playback, editor zoom:** the top bar's Play always plays the song; the loop editor's header has its own Play for just the open loop (the audition). Space stops whatever is playing or plays the song; ⇧Space plays the loop. Starting one stops the other (`state/playback.ts`). The three loop editors share a time zoom: each fits the loop when a clip opens or the loop's length changes, and ⌘-scroll or a pinch zooms about the pointer (`useTimeZoom.ts` for the drum steps and Chords, `RollEditor.tsx` for notes). ⌥-scroll changes row height, which the drum steps keep separately.

## 10. To do

Nothing yet.
