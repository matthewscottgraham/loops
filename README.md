# Loops

An app for sketching MIDI loop ideas, for macOS, iPhone and iPad. See [DESIGN.md](DESIGN.md) for the full design and milestones.

## Development

Needs Rust (stable), Node 22+ and Xcode command-line tools.

```bash
npm install
npm run tauri dev
```

Release build (a `.app` and a `.dmg` in `src-tauri/target/release/bundle/`):

```bash
npm run tauri build
```

The build isn't signed, so the first time you open it macOS will refuse; right-click the app and choose Open (or allow it under System Settings → Privacy & Security).

iPhone and iPad (needs Xcode, and an iOS simulator runtime matching Xcode's SDK version exactly, or the Tauri CLI won't build). Simulator:

```bash
npx tauri ios build --debug --target aarch64-sim
```

then install `src-tauri/gen/apple/build/arm64-sim/Loops.app` in the simulator. For a device, build with `--target aarch64 --export-method debugging` (a signing team is set in Xcode) and install with `xcrun devicectl device install app`. The iOS build bundles `dist/` rather than loading the dev server, so rebuild after UI changes. Export goes to the share sheet, and projects save in the app's Loops folder (On My iPhone in Files).

Tests:

```bash
npm test                                      # model, time-map and undo tests
cd src-tauri && cargo test                    # sequencer + SoundFont tests
cd src-tauri && cargo test -- --include-ignored  # also plays through the audio device
```

GitHub Actions runs the type-check, UI tests, clippy (no warnings allowed) and the engine tests on every push to main and on pull requests (`.github/workflows/ci.yml`). The tests that need an audio device don't run there.

## Layout

- `src/model/`: project types, tempo/time-signature maths, the compiler to the engine format, edit actions, and the undo store.
- `src/state/`: the app's project store, transport/engine sync, and view state.
- `src/files/`: MIDI reading/writing (`smf.ts`), MIDI import/export, TuxGuitar `.tg` reading, formats 0.9–1.1 (`tuxguitar.ts`) and import, the `.loops` project format and file dialogs.
- `src/components/`: transport bar, timeline and clip editing (`Clips.tsx`), piano roll (`PianoRoll.tsx`), track headers (volume, pan, mute, solo) and instrument picker.
- `src/engine/`: typed bridge to the Rust engine, plus a silent mock used when the UI runs in a plain browser (`npm run dev`, then open http://localhost:1420).
- `src-tauri/src/files.rs`, `settings.rs`: file dialogs and file I/O, Finder opens, and remembered settings (the chosen SoundFont).
- `src-tauri/src/engine/`: audio engine. `model.rs` is the playback model and compiler, `sequencer.rs` the real-time sequencer, `mod.rs` the cpal stream and rustysynth, `render.rs` offline rendering to WAV for audio export.
- `src-tauri/resources/`: bundled GeneralUser GS SoundFont and its licence.
- `sampleTGs/`: sample TuxGuitar files for the import milestone.

## Status

All eight stages are done: the audio engine, the project model with linked clips, undo/redo, tempo and time-signature changes, loop region, a smooth playhead, track management with live volume, pan, mute and solo, clip editing on the timeline, a piano roll with audition, and files: `.loops` projects, MIDI import/export, extract-loop, and TuxGuitar import, plus polish: a choice of SoundFont, a shortcuts sheet, an app icon, and opening files from Finder.

Since then: per-track reverb and chorus, exporting one loop or the loop region as MIDI, audio export (WAV), a metronome with count-in, Open Recent and crash recovery, song sections, a Loops panel, tap tempo, swing, humanize and strum, moving notes by scale steps, other tracks shown in the piano roll, and a drum step grid.

Press ⌘/ (or ?) in the app for the full list of keyboard shortcuts.

Timeline editing:

| Action | How |
|---|---|
| Add a track | + Instrument or + Drums under the tracks: choose the instrument (or kit) first; the track is named after it |
| Move the playhead | Click or drag in the bar numbers (⌘ ignores the beat grid) |
| Metronome | The metronome button beside Loop, or K. The ▾ beside it sets a count-in (off, 1 or 2 bars, clicked even with the metronome off) and the click's volume; the count-in shows in place of the position |
| New loop | + New loop in an empty lane, double-click an empty lane, or right-click → New loop here; the loop opens in the editor |
| Select | Click; Shift-click to add; drag on empty space for a box; ⌘A for all |
| Move / linked copy | Drag; hold Alt (⌥) while dragging to copy |
| Repeat / trim | Drag a clip's right edge past the loop end / drag its left edge |
| Split | ⌘T at the playhead |
| Duplicate (linked) | ⌘D |
| Make unique | ⌘U |
| Transpose a clip | ↑ / ↓ a semitone, ⇧↑ / ⇧↓ an octave, or the Transpose row at the top of the clip's menu. Only that copy plays higher or lower: the loop and its other linked copies stay as they are. A badge such as "+5" shows on the clip. Not on drum tracks |
| Mute a clip | M, or Mute clip in the clip's menu. A muted clip (hatched, its name struck through) is left out of playback and export; its linked copies still play |
| Copy / cut / paste | ⌘C / ⌘X / ⌘V (pastes at the playhead on the selected track), or right-click → Paste here |
| Delete | ⌫ |
| Sections | Double-click the Sections lane to mark one (Intro, Verse…). Click a section for: loop it, select its clips, rename, duplicate (inserts a linked copy of its bars and moves the rest of the song later), remove the marker, or delete it with its bars |
| Loops panel | The Loops button above the track headers. Lists every loop: drag one onto a track to place a linked copy; click to select its clips; double-click to edit; right-click to rename or delete |
| Effects | FX on a track header: reverb and chorus sends (drum tracks share one channel, so the highest setting wins) |
| Automation | A on a track header (or A with the track selected) shows lanes under it: Volume, Pan, Reverb, Chorus and Vibrato. Pick a lane's parameter in its header, or Add … lane from its ⋯ menu. Click to add a point (it follows Snap), drag one to move it (⇧ for the value alone, finely), double-click or ⌫ to delete; right-click a point to hold its value until the next point instead of ramping. Header controls a lane drives are greyed out. Volume scales the track's own volume. Drum tracks get Volume only (it scales each hit, as they share a channel). Open lanes are saved with the project. There's no filter lane: the synth doesn't support one |
| Tempo | Type it, tap it (Tap), or halve / double it (½, 2×); all change the tempo in effect at the cursor |

Clips on a track never overlap: anything a placed clip lands on is trimmed, split or removed.

Piano roll (double-click a clip, or select it and press E):

| Action | How |
|---|---|
| Tools | The shelf on the left: Select and Draw (B) are modes; Chord, Quantize and Key & scale open a card beside it (Esc closes it) |
| Add note | Double-click empty space, or choose Draw (B) and click; drag to set the length |
| Select | Click; Shift-click to add; drag on empty space for a box; ⌘A for all |
| Move / copy | Drag (⌘ while dragging ignores the grid); hold ⌥ to copy |
| Resize | Drag either end of a note |
| Delete | ⌫, double-click a note, or right-click (right-drag erases a run) |
| Transpose / nudge | ↑ ↓ (⇧ for an octave), ← → by one grid step |
| Quantize | Q (starts), ⇧Q (starts and lengths), or the Quantize card; all notes when none are selected. The card's Swing slider pushes every second grid step late (50% straight, about 67% a triplet shuffle) |
| Groove | The Groove card: Humanize nudges timing and velocity by up to the amounts set; Strum spreads chords up or down |
| Scale steps | ⌥↑ ⌥↓ move selected notes by a step of the key's scale (needs a key) |
| Other tracks | Shown faintly behind the notes for reference (the Other tracks checkbox); drum loops show other drum tracks |
| Drum steps | Drum loops open in a step grid (Steps / Notes switch): click or drag to set steps, ⇧-click for accent / soft, + Add a sound… for more rows. Steps follow the Grid setting |
| Velocity | Drag in the velocity lane (affects only selected notes, if any) |
| Copy / paste | ⌘C / ⌘V; pastes at the dashed marker (click the ruler or grid to move it) |
| Loop length | Length − / + or click to type bars; or drag the marker in the ruler |
| Key and scale | The Key & scale card: highlights the scale; "Snap new and moved notes to the scale" keeps them in key |
| Chords and arpeggios | The Chord card: pick a root and chord type (or one of the key's chords, I–VII, with an optional 7th), octave and inversion, and how long it lasts. Arpeggio adds a pattern (up, down, up and down…), a rate and a range in octaves. ▶ previews it; Add places it at the dashed marker, which then moves on (back to the start at the end of the loop), so you can add a progression chord by chord |
| Audition | Loops just this clip from its start at its tempo; Space stops it |
| Zoom | ⌘-scroll (time), ⌥-scroll (row height), or the zoom buttons in the corner (out, fit the loop, in) |

Editing a linked loop changes every clip that plays it; "Make unique" in the editor's toolbar splits it off.
Notes past the loop's end are kept but don't play, so shortening and re-lengthening a loop is safe.

Files (File menu):

| Command | Shortcut | Notes |
|---|---|---|
| New / Open… / Save / Save As… | ⌘N / ⌘O / ⌘S / ⇧⌘S | Projects are `.loops` files (JSON); older `.17t` projects still open. Closing or quitting with unsaved changes asks first |
| Open Recent | | The last 10 projects opened or saved |
| Crash recovery | | While there are unsaved changes, a copy is kept in the app's data folder (a couple of seconds after each edit). If Loops quits unexpectedly, it offers the copy next time |
| Import MIDI… | ⌘I | Opens as a new project: one track and one long clip per source track (split by channel). Drums on channel 10 become drum tracks. Volume, pan, reverb, chorus and modulation that change during the song become automation lanes; ones that stay put set the track's sliders |
| Import TuxGuitar… | ⇧⌘I | `.tg` files in TuxGuitar File Formats 0.9, 1.0 and 1.1. Notes, ties, tempo, time signatures, instruments, volume, pan, mute/solo. Effects (bends, slides…) are left out, and repeats appear once as written |
| Export MIDI… | ⇧⌘E | Type-1 file at 960 PPQ with tempo, time signatures and key. Matches what you hear: muted tracks are left out and solo is respected |
| Export Selected Loop as MIDI… | | One pass of the loop in the editor (or the selected clip), on its instrument, at the tempo where the clip starts, ending exactly at the loop's end. Also on a clip's right-click menu |
| Export Loop Region as MIDI… | | Just the bars in the loop region, starting at 0, with the tempo and time signature in force there |
| Export Audio… | ⌥⌘E | The song as a WAV file (44.1 kHz, 16-bit stereo), rendered with the loaded SoundFont: what you hear, once through, with the reverb tail. It plays at the level the app does: both go through the same master limiter, which keeps peaks under −1 dBFS. Up to 15 minutes |
| Export Selected Loop as Audio… | | One pass of the loop as a WAV file that joins up when repeated (notes ringing past the end overlap the start, as when the app loops it). Also on a clip's right-click menu |
| Export Loop Region as Audio… | | Just the bars in the loop region, with the reverb tail |
| Extract loop | ⌘E | Mark bars with the loop strip, select clips (or a track), then ⌘E: that stretch becomes a loop of its own. Drag its edge to repeat it |

Opening from Finder: `.loops` (and older `.17t`) projects open in the app when double-clicked. MIDI and `.tg` files can be opened with it (Open With, or drop them on the Dock icon) and are imported.

SoundFont: Loops → Choose SoundFont… loads any `.sf2` file and is remembered next time; Use Built-in SoundFont goes back to GeneralUser GS. The switch happens while playing. The status at the top right shows which one is loaded. Instruments are chosen by General MIDI program number, so a SoundFont without a GM layout will play different sounds.

Track limits: each instrument track needs its own MIDI channel, so there can be up to 15. Drum tracks all share channel 10 and aren't limited. When several drum tracks are used, the loudest sets the channel volume and the others are balanced by scaling note velocity; their pan is averaged.
