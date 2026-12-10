// TuxGuitar ".tg" files in the legacy binary formats 0.9, 1.0 and 1.1.
// The layout follows TuxGuitar's own readers for these versions
// (TuxGuitar-compat, io.tg.v09 / v10 / v11 TGSongReaderImpl).
// Only what's needed for notes is kept; effects are read past and dropped.
//
// What changes between versions:
//   0.9  notes are a flat list of "components" per measure; colours are shorts.
//   1.0  beats hold lists of notes; solo/mute live in a channel header byte.
//   1.1  beats hold two voices (each with its own duration) and a stroke;
//        solo/mute move into the track header.

export const TG_VERSION_0_9 = "TuxGuitar File Format - 0.9";
export const TG_VERSION_1_0 = "TuxGuitar File Format - 1.0";
export const TG_VERSION_1_1 = "TuxGuitar File Format - 1.1";
type Format = "0.9" | "1.0" | "1.1";
const FORMATS: Record<string, Format> = { [TG_VERSION_0_9]: "0.9", [TG_VERSION_1_0]: "1.0", [TG_VERSION_1_1]: "1.1" };

/** TuxGuitar's ticks per quarter note (TGDuration.QUARTER_TIME). */
export const TG_QUARTER = 960;
/** TGVelocities.DEFAULT (forte): each measure starts at this velocity. */
const DEFAULT_VELOCITY = 95;
/** TGTrack.MIN_OFFSET: the stored offset byte is relative to this. */
const MIN_OFFSET = -24;

// Header bits (TGStream). Unmarked ones are the same in every version handled.
const TRACK_LYRICS_10 = 0x01; // 0.9, 1.0
const CHANNEL_SOLO = 0x01; // 0.9, 1.0
const CHANNEL_MUTE = 0x02; // 0.9, 1.0
const TRACK_SOLO_11 = 0x01;
const TRACK_MUTE_11 = 0x02;
const TRACK_LYRICS_11 = 0x04;
const MH_TIME_SIGNATURE = 0x01;
const MH_TEMPO = 0x02;
const MH_REPEAT_OPEN = 0x04;
const MH_REPEAT_CLOSE = 0x08;
const MH_REPEAT_ALTERNATIVE = 0x10;
const MH_MARKER = 0x20;
const MH_TRIPLET_FEEL = 0x40;
const MH_MARKER_09 = 0x10;
const MH_TRIPLET_FEEL_09 = 0x20;
const MEASURE_CLEF = 0x01;
const MEASURE_KEY_SIGNATURE = 0x02;
const BEAT_HAS_NEXT = 0x01;
const BEAT_NEXT_DURATION = 0x02; // 1.0
const BEAT_HAS_NOTES = 0x04; // 1.0
const BEAT_HAS_CHORD = 0x08; // 1.0
const BEAT_HAS_TEXT = 0x10; // 1.0
const BEAT_HAS_STROKE_11 = 0x02;
const BEAT_HAS_CHORD_11 = 0x04;
const BEAT_HAS_TEXT_11 = 0x08;
const BEAT_HAS_VOICE_11 = 0x10; // shifted left 2 bits per voice
const BEAT_HAS_VOICE_CHANGES_11 = 0x20; // likewise
const VOICES_11 = 2;
const VOICE_HAS_NOTES = 0x01;
const VOICE_NEXT_DURATION = 0x02;
// 0.9 "components": one note (or rest) each.
const COMPONENT_NOTE = 0x01;
const COMPONENT_TIED = 0x04;
const COMPONENT_EFFECT = 0x08;
const COMPONENT_NEXT_BEAT = 0x10;
const COMPONENT_NEXT_DURATION = 0x20;
const COMPONENT_VELOCITY = 0x40;
const NOTE_HAS_NEXT = 0x01;
const NOTE_TIED = 0x02;
const NOTE_EFFECT = 0x04;
const NOTE_VELOCITY = 0x08;
const DURATION_DOTTED = 0x01;
const DURATION_DOUBLE_DOTTED = 0x02;
const DURATION_TUPLET = 0x04;
const EFFECT_BEND = 0x01;
const EFFECT_TREMOLO_BAR = 0x02;
const EFFECT_HARMONIC = 0x04;
const EFFECT_GRACE = 0x08;
const EFFECT_TRILL = 0x10;
const EFFECT_TREMOLO_PICKING = 0x20;
const HARMONIC_NATURAL = 1;
const HARMONIC_ARTIFICIAL = 2;
const HARMONIC_TAPPED = 3;

export interface TgMeasureHeader {
  /** Start in TuxGuitar ticks from the start of the song. */
  start: number;
  length: number;
  num: number;
  den: number;
  tempo: number;
  repeatOpen: boolean;
  repeatClose: number;
  repeatAlternative: number;
}

export interface TgNote {
  /** Fret (or MIDI key on percussion tracks). */
  value: number;
  /** 1 = the first (highest) string. */
  string: number;
  tied: boolean;
  velocity: number;
}

/** A run of notes starting together. In 1.1 files each voice of a beat is its own TgBeat. */
export interface TgBeat {
  start: number;
  duration: number;
  notes: TgNote[];
}

export interface TgMeasure {
  beats: TgBeat[];
  keySignature: number;
}

export interface TgTrack {
  name: string;
  /** MIDI channel 0-15; 9 is percussion. */
  channel: number;
  program: number;
  volume: number;
  balance: number;
  /** Effect sends, 0-127. */
  chorus: number;
  reverb: number;
  solo: boolean;
  mute: boolean;
  measures: TgMeasure[];
  /** String tunings (MIDI notes), string 1 first. */
  strings: number[];
  /** Transposition in semitones. */
  offset: number;
  color: [number, number, number];
}

export interface TgSong {
  name: string;
  artist: string;
  album: string;
  author: string;
  headers: TgMeasureHeader[];
  tracks: TgTrack[];
  /** Bytes after the song data (0 for a well-formed file). */
  trailingBytes: number;
}

export class TgError extends Error {}

class Reader {
  pos = 0;
  constructor(private d: Uint8Array) {}
  private need(n: number) {
    if (this.pos + n > this.d.length) throw new TgError("The file ends unexpectedly (it may be damaged).");
  }
  /** Unsigned byte (Java `read()`): headers and lengths. */
  u8() {
    this.need(1);
    return this.d[this.pos++];
  }
  /** Signed byte (Java `(byte) read()`): most values. */
  i8() {
    return (this.u8() << 24) >> 24;
  }
  i16() {
    this.need(2);
    const v = (this.d[this.pos] << 8) | this.d[this.pos + 1];
    this.pos += 2;
    return (v << 16) >> 16;
  }
  i32() {
    this.need(4);
    const v = (this.d[this.pos] << 24) | (this.d[this.pos + 1] << 16) | (this.d[this.pos + 2] << 8) | this.d[this.pos + 3];
    this.pos += 4;
    return v;
  }
  /** Big-endian header of `n` bytes. */
  header(n: number) {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + this.u8();
    return v;
  }
  /** `length` UTF-16 code units, big-endian (Java `readChar`). */
  chars(length: number) {
    if (length < 0) throw new TgError("Bad text length in file.");
    this.need(length * 2);
    let s = "";
    for (let i = 0; i < length; i++) s += String.fromCharCode((this.d[this.pos + 2 * i] << 8) | this.d[this.pos + 2 * i + 1]);
    this.pos += length * 2;
    return s;
  }
  byteString() {
    return this.chars(this.u8());
  }
  intString() {
    return this.chars(this.i32());
  }
}

/** The version line at the start of a .tg file, or null if there isn't one. */
export function tgVersion(data: Uint8Array): string | null {
  try {
    const s = new Reader(data).byteString();
    return s.startsWith("TuxGuitar File Format") ? s : null;
  } catch {
    return null;
  }
}

interface Duration {
  value: number;
  dotted: boolean;
  doubleDotted: boolean;
  enters: number;
  times: number;
}

const QUARTER: Duration = { value: 4, dotted: false, doubleDotted: false, enters: 1, times: 1 };

function durationTicks(d: Duration): number {
  let t = (TG_QUARTER * 4) / Math.max(1, d.value);
  if (d.dotted) t *= 1.5;
  else if (d.doubleDotted) t *= 1.75;
  if (d.enters > 0 && d.times > 0) t = (t * d.times) / d.enters;
  return Math.round(t);
}

export function readTg(data: Uint8Array): TgSong {
  const version = tgVersion(data);
  if (!version) throw new TgError("This isn't a TuxGuitar file.");
  const fmt = FORMATS[version];
  if (!fmt) {
    throw new TgError(`This file uses “${version}”. TuxGuitar File Formats 0.9, 1.0 and 1.1 can be read so far.`);
  }
  const r = new Reader(data);
  r.byteString();

  const song: TgSong = { name: r.byteString(), artist: r.byteString(), album: r.byteString(), author: r.byteString(), headers: [], tracks: [], trailingBytes: 0 };

  const headerCount = r.i16();
  let start = 0;
  let last: TgMeasureHeader | null = null;
  for (let i = 0; i < headerCount; i++) {
    const h = readMeasureHeader(r, fmt, start, last);
    song.headers.push(h);
    start += h.length;
    last = h;
  }

  const trackCount = r.i8();
  for (let i = 0; i < trackCount; i++) song.tracks.push(readTrack(r, fmt, song.headers));
  song.trailingBytes = data.length - r.pos;
  return song;
}

function readDuration(r: Reader): Duration {
  const header = r.u8();
  const d: Duration = {
    dotted: (header & DURATION_DOTTED) !== 0,
    doubleDotted: (header & DURATION_DOUBLE_DOTTED) !== 0,
    value: r.i8(),
    enters: 1,
    times: 1,
  };
  if (header & DURATION_TUPLET) {
    d.enters = r.i8();
    d.times = r.i8();
  }
  return d;
}

function readMeasureHeader(r: Reader, fmt: Format, start: number, last: TgMeasureHeader | null): TgMeasureHeader {
  const header = r.u8();
  const v09 = fmt === "0.9";
  let num = last?.num ?? 4;
  let den = last?.den ?? 4;
  if (header & MH_TIME_SIGNATURE) {
    num = r.i8();
    den = readDuration(r).value;
  }
  const tempo = header & MH_TEMPO ? r.i16() : (last?.tempo ?? 120);
  const repeatClose = header & MH_REPEAT_CLOSE ? r.i16() : 0;
  const repeatAlternative = !v09 && header & MH_REPEAT_ALTERNATIVE ? r.i8() : 0;
  if (header & (v09 ? MH_MARKER_09 : MH_MARKER)) {
    r.byteString(); // title
    readColor(r, fmt);
  }
  if (header & (v09 ? MH_TRIPLET_FEEL_09 : MH_TRIPLET_FEEL)) r.i8();
  const length = Math.round(num * ((TG_QUARTER * 4) / Math.max(1, den)));
  return { start, length, num, den, tempo, repeatOpen: (header & MH_REPEAT_OPEN) !== 0, repeatClose, repeatAlternative };
}

function readTrack(r: Reader, fmt: Format, headers: TgMeasureHeader[]): TgTrack {
  const header = r.u8();
  const name = r.byteString();

  // Before 1.1, solo and mute sit in a header byte in front of the channel.
  const channelHeader = fmt === "1.1" ? 0 : r.u8();
  const solo = fmt === "1.1" ? (header & TRACK_SOLO_11) !== 0 : (channelHeader & CHANNEL_SOLO) !== 0;
  const mute = fmt === "1.1" ? (header & TRACK_MUTE_11) !== 0 : (channelHeader & CHANNEL_MUTE) !== 0;
  const channel = r.u8();
  r.u8(); // effect channel
  const program = r.i8();
  const volume = r.i8();
  const balance = r.i8();
  const chorus = r.i8();
  const reverb = r.i8();
  r.i8(), r.i8(); // phaser, tremolo

  const measures: TgMeasure[] = [];
  let lastKey = 0;
  for (const h of headers) {
    const m = fmt === "0.9" ? readMeasure09(r, h, lastKey) : fmt === "1.1" ? readMeasure11(r, h, lastKey) : readMeasure(r, h, lastKey);
    lastKey = m.keySignature;
    measures.push(m);
  }

  const stringCount = r.i8();
  const strings: number[] = [];
  for (let i = 0; i < stringCount; i++) strings.push(r.i8());
  const offset = MIN_OFFSET + r.i8();
  const color = readColor(r, fmt);
  if (header & (fmt === "1.1" ? TRACK_LYRICS_11 : TRACK_LYRICS_10)) {
    r.i16(); // first measure
    if (fmt === "0.9") r.byteString();
    else r.intString();
  }
  return {
    name,
    channel,
    program,
    volume,
    balance,
    chorus,
    reverb,
    solo,
    mute,
    measures,
    strings,
    offset,
    color,
  };
}

function readMeasure(r: Reader, h: TgMeasureHeader, lastKey: number): TgMeasure {
  const header = r.u8();
  // Beat state carries across beats within a measure and resets per measure.
  const state = { start: h.start, duration: QUARTER, velocity: DEFAULT_VELOCITY };
  const beats: TgBeat[] = [];
  let beatHeader = BEAT_HAS_NEXT;
  while (beatHeader & BEAT_HAS_NEXT) {
    beatHeader = r.u8();
    if (beatHeader & BEAT_NEXT_DURATION) state.duration = readDuration(r);
    const notes = beatHeader & BEAT_HAS_NOTES ? readNotes(r, state) : [];
    if (beatHeader & BEAT_HAS_CHORD) skipChord(r);
    if (beatHeader & BEAT_HAS_TEXT) r.byteString();
    const duration = durationTicks(state.duration);
    beats.push({ start: state.start, duration, notes });
    state.start += duration;
  }
  if (header & MEASURE_CLEF) r.i8();
  const keySignature = header & MEASURE_KEY_SIGNATURE ? r.i8() : lastKey;
  return { beats, keySignature };
}

/** A 1.0/1.1 note list; `state.velocity` carries over between notes. */
function readNotes(r: Reader, state: { velocity: number }): TgNote[] {
  const notes: TgNote[] = [];
  let noteHeader = NOTE_HAS_NEXT;
  while (noteHeader & NOTE_HAS_NEXT) {
    noteHeader = r.u8();
    const value = r.i8();
    const string = r.i8();
    if (noteHeader & NOTE_VELOCITY) state.velocity = r.i8();
    if (noteHeader & NOTE_EFFECT) skipNoteEffect(r, "1.0");
    notes.push({ value, string, tied: (noteHeader & NOTE_TIED) !== 0, velocity: state.velocity });
  }
  return notes;
}

function skipChord(r: Reader) {
  const strings = r.i8();
  r.byteString(); // name
  r.i8(); // first fret
  for (let i = 0; i < strings; i++) r.i8();
}

/** 1.1: each beat has up to two voices, each keeping its own duration and velocity. */
function readMeasure11(r: Reader, h: TgMeasureHeader, lastKey: number): TgMeasure {
  const header = r.u8();
  const voices = Array.from({ length: VOICES_11 }, () => ({ start: h.start, duration: QUARTER, velocity: DEFAULT_VELOCITY, flags: 0 }));
  let current = h.start;
  const beats: TgBeat[] = [];
  let beatHeader = BEAT_HAS_NEXT;
  while (beatHeader & BEAT_HAS_NEXT) {
    beatHeader = r.u8();
    // A beat starts at the earliest point a voice has reached past the last beat (TGBeatData.getCurrentStart).
    const ahead = voices.map((v) => v.start).filter((s) => s > current);
    if (ahead.length) current = Math.min(...ahead);
    for (let i = 0; i < VOICES_11; i++) {
      const shift = i * 2;
      if (!(beatHeader & (BEAT_HAS_VOICE_11 << shift))) continue;
      const v = voices[i];
      if (beatHeader & (BEAT_HAS_VOICE_CHANGES_11 << shift)) v.flags = r.u8();
      if (v.flags & VOICE_NEXT_DURATION) v.duration = readDuration(r);
      const notes = v.flags & VOICE_HAS_NOTES ? readNotes(r, v) : [];
      const duration = durationTicks(v.duration);
      beats.push({ start: current, duration, notes });
      v.start += duration;
    }
    if (beatHeader & BEAT_HAS_STROKE_11) r.i8(), r.i8(); // direction, value
    if (beatHeader & BEAT_HAS_CHORD_11) skipChord(r);
    if (beatHeader & BEAT_HAS_TEXT_11) r.byteString();
  }
  if (header & MEASURE_CLEF) r.i8();
  const keySignature = header & MEASURE_KEY_SIGNATURE ? r.i8() : lastKey;
  return { beats, keySignature };
}

/** 0.9: a counted list of components, each one note (or a rest); a new beat starts when flagged. */
function readMeasure09(r: Reader, h: TgMeasureHeader, lastKey: number): TgMeasure {
  const header = r.u8();
  let velocity = DEFAULT_VELOCITY;
  const beats: TgBeat[] = [];
  let beat: TgBeat | null = null;
  let duration = QUARTER;
  const count = r.i16();
  for (let i = 0; i < count; i++) {
    const c = r.u8();
    if (!beat || c & COMPONENT_NEXT_BEAT) {
      // A new beat takes the previous beat's duration unless it gives one.
      const start: number = beat ? beat.start + beat.duration : h.start;
      beat = { start, duration: durationTicks(duration), notes: [] };
      beats.push(beat);
    }
    if (c & COMPONENT_NEXT_DURATION) {
      duration = readDuration(r);
      beat.duration = durationTicks(duration);
    }
    if (c & COMPONENT_NOTE) {
      const value = r.u8();
      const string = r.u8();
      if (c & COMPONENT_VELOCITY) velocity = r.u8();
      if (c & COMPONENT_EFFECT) skipNoteEffect(r, "0.9");
      beat.notes.push({ value, string, tied: (c & COMPONENT_TIED) !== 0, velocity });
    }
  }
  if (header & MEASURE_CLEF) r.i8();
  const keySignature = header & MEASURE_KEY_SIGNATURE ? r.i8() : lastKey;
  return { beats, keySignature };
}

/** Track and marker colours: three shorts in 0.9, three bytes later. */
function readColor(r: Reader, fmt: Format): [number, number, number] {
  return fmt === "0.9" ? [r.i16(), r.i16(), r.i16()] : [r.u8(), r.u8(), r.u8()];
}

function skipNoteEffect(r: Reader, fmt: "0.9" | "1.0") {
  const header = r.header(3);
  if (header & EFFECT_BEND) {
    const n = r.i8();
    for (let i = 0; i < n; i++) r.i8(), r.i8();
  }
  if (header & EFFECT_TREMOLO_BAR) {
    const n = r.i8();
    for (let i = 0; i < n; i++) r.i8(), r.i8();
  }
  if (header & EFFECT_HARMONIC) {
    const type = r.i8();
    // 0.9 has data only for artificial and tapped harmonics; later versions for all but natural.
    if (fmt === "0.9" ? type === HARMONIC_ARTIFICIAL || type === HARMONIC_TAPPED : type !== HARMONIC_NATURAL) r.i8();
  }
  if (header & EFFECT_GRACE) {
    r.u8();
    r.i8(), r.i8(), r.i8(), r.i8(); // fret, duration, dynamic, transition
  }
  if (header & EFFECT_TRILL) r.i8(), r.i8();
  if (header & EFFECT_TREMOLO_PICKING) r.i8();
}
