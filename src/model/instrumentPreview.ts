// A short phrase that shows off an instrument or drum kit in the instrument
// card: a major scale up and down, or a two-bar beat with a tom fill.

import type { PlaybackModel, PlaybackNote } from "../engine/types";
import { DRUM_CHANNEL } from "./compile";

/** The channel melodic previews play on (the song's programs come back when the preview stops). */
export const PREVIEW_CHANNEL = 0;
const PREVIEW_BPM = 120;
const MAJOR = [0, 2, 4, 5, 7, 9, 11, 12];
const BASS_FAMILY = 4; // GM programs 32–39

// GM percussion keys.
const KICK = 36, SNARE = 38, CLOSED_HAT = 42, CRASH = 49;
const TOMS = [50, 48, 45, 43]; // high to low

export interface PreviewOptions {
  ppq: number;
  masterVolume: number;
}

/** C major, an octave up and back down (in the bass register for bass instruments), in eighth notes. */
export function scaleNotes(program: number, ppq: number): PlaybackNote[] {
  const root = Math.floor(program / 8) === BASS_FAMILY ? 36 : 60;
  const steps = [...MAJOR, ...MAJOR.slice(0, -1).reverse()];
  const eighth = ppq / 2;
  return steps.map((s, i) => ({ tick: i * eighth, duration: Math.round(eighth * 0.9), pitch: root + s, velocity: 96 }));
}

/** Two bars of 4/4 rock beat, the last beat a tom fill, landing on a crash. */
export function beatNotes(ppq: number): PlaybackNote[] {
  const out: PlaybackNote[] = [];
  const hit = (beat: number, pitch: number, velocity = 100) =>
    out.push({ tick: Math.round(beat * ppq), duration: Math.round(ppq / 4), pitch, velocity });
  for (let bar = 0; bar < 2; bar++) {
    const b = bar * 4;
    const fill = bar === 1;
    for (let e = 0; e < (fill ? 6 : 8); e++) hit(b + e / 2, CLOSED_HAT, e % 2 ? 70 : 90);
    hit(b, KICK, 110);
    hit(b + 1, SNARE);
    hit(b + 2, KICK, 105);
    hit(b + 2.5, KICK, 90);
    if (fill) TOMS.forEach((t, i) => hit(b + 3 + i / 4, t, 100));
    else hit(b + 3, SNARE);
  }
  hit(8, CRASH, 110);
  hit(8, KICK, 110);
  return out.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

/** A one-shot playback model (no loop) for previewing a melodic program or drum kit. */
export function instrumentPreviewModel(isDrum: boolean, program: number, { ppq, masterVolume }: PreviewOptions): PlaybackModel {
  const notes = isDrum ? beatNotes(ppq) : scaleNotes(program, ppq);
  const last = notes.reduce((end, n) => Math.max(end, n.tick + n.duration), 0);
  return {
    ppq,
    tempoMap: [{ tick: 0, bpm: PREVIEW_BPM }],
    meterMap: [{ tick: 0, num: 4, den: 4 }],
    loopRegion: null,
    // A preview is about the sound: no metronome over it, even when it's on.
    noClicks: true,
    // A beat past the last note, so a crash or release can ring.
    endTick: last + ppq,
    masterVolume,
    tracks: [
      {
        channel: isDrum ? DRUM_CHANNEL : PREVIEW_CHANNEL,
        program: Math.max(0, Math.min(127, Math.round(program))),
        volume: 0.8,
        pan: 0,
        mute: false,
        solo: false,
        reverb: 0.2,
        chorus: 0,
        notes,
      },
    ],
  };
}
