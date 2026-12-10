# 17t Looper

A macOS app for sketching MIDI loop ideas. See [DESIGN.md](DESIGN.md) for the full design and milestones.

## Development

Needs Rust (stable), Node 22+ and Xcode command-line tools.

```bash
npm install
npm run tauri dev
```

Tests:

```bash
npm test                                      # model, time-map and undo tests
cd src-tauri && cargo test                    # sequencer + SoundFont tests
cd src-tauri && cargo test -- --include-ignored  # also plays through the audio device
```

## Layout

- `src/model/`: project types, tempo/time-signature maths, the compiler to the engine format, edit actions, and the undo store.
- `src/state/`: the app's project store, transport/engine sync, and view state.
- `src/components/`: transport bar, timeline and clip editing (`Clips.tsx`), track headers, instrument picker and mixer.
- `src/engine/`: typed bridge to the Rust engine, plus a silent mock used when the UI runs in a plain browser (`npm run dev`, then open http://localhost:1420).
- `src-tauri/src/engine/`: audio engine. `model.rs` is the playback model and compiler, `sequencer.rs` the real-time sequencer, `mod.rs` the cpal stream and rustysynth.
- `src-tauri/resources/`: bundled GeneralUser GS SoundFont and its licence.
- `sampleTGs/`: sample TuxGuitar files for the import milestone.

## Status

Stages 1–4 are done: the audio engine, the project model with linked clips, undo/redo, tempo and time-signature changes, loop region, a smooth playhead, track management with a live mixer, and clip editing on the timeline.

Timeline editing:

| Action | How |
|---|---|
| New loop | Double-click an empty lane, or right-click → New loop here |
| Select | Click; Shift-click to add; drag on empty space for a box; ⌘A for all |
| Move / linked copy | Drag; hold Alt (⌥) while dragging to copy |
| Repeat / trim | Drag a clip's right edge past the loop end / drag its left edge |
| Split | ⌘T at the playhead |
| Duplicate (linked) | ⌘D |
| Make unique | ⌘U |
| Copy / cut / paste | ⌘C / ⌘X / ⌘V (pastes at the playhead on the selected track), or right-click → Paste here |
| Delete | ⌫ |

Clips on a track never overlap: anything a placed clip lands on is trimmed, split or removed.

Track limits: each instrument track needs its own MIDI channel, so there can be up to 15. Drum tracks all share channel 10 and aren't limited. When several drum tracks are used, the loudest sets the channel volume and the others are balanced by scaling note velocity; their pan is averaged.
