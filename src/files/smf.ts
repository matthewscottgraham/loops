// Standard MIDI File (SMF) reading and writing at the event level.
// Times are absolute ticks in the file's own resolution.

import { t } from "../i18n";
export type MidiEvent =
  | { tick: number; type: "noteOn"; channel: number; pitch: number; velocity: number }
  | { tick: number; type: "noteOff"; channel: number; pitch: number; velocity: number }
  | { tick: number; type: "controller"; channel: number; controller: number; value: number }
  | { tick: number; type: "program"; channel: number; program: number }
  | { tick: number; type: "tempo"; microsPerQuarter: number }
  | { tick: number; type: "timeSignature"; num: number; den: number }
  | { tick: number; type: "keySignature"; sharps: number; minor: boolean }
  | { tick: number; type: "trackName"; text: string }
  | { tick: number; type: "endOfTrack" }
  | { tick: number; type: "other" };

export interface MidiFile {
  format: 0 | 1 | 2;
  /** Ticks per quarter note. */
  ppq: number;
  tracks: MidiEvent[][];
}

export class MidiError extends Error {}

class Reader {
  pos = 0;
  constructor(
    private d: Uint8Array,
    private end = d.length,
  ) {}
  get done() {
    return this.pos >= this.end;
  }
  byte() {
    if (this.pos >= this.end) throw new MidiError(t("The MIDI file is cut short."));
    return this.d[this.pos++];
  }
  peek() {
    return this.d[this.pos];
  }
  u16() {
    return (this.byte() << 8) | this.byte();
  }
  u32() {
    return ((this.byte() << 24) >>> 0) + (this.byte() << 16) + (this.byte() << 8) + this.byte();
  }
  vlq() {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.byte();
      v = (v << 7) | (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new MidiError(t("The MIDI file is damaged."));
  }
  bytes(n: number) {
    if (this.pos + n > this.end) throw new MidiError(t("The MIDI file is cut short."));
    const out = this.d.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  text(n: number) {
    return new TextDecoder("latin1").decode(this.bytes(n));
  }
}

export function readMidi(data: Uint8Array): MidiFile {
  const r = new Reader(data);
  // Some files have a RIFF wrapper (.rmi) or junk before the header.
  const start = findChunk(data, "MThd");
  if (start < 0) throw new MidiError(t("This isn't a MIDI file."));
  r.pos = start + 4;
  const headerLen = r.u32();
  const headerEnd = r.pos + headerLen;
  const format = r.u16();
  const ntracks = r.u16();
  const division = r.u16();
  r.pos = headerEnd;
  if (format > 2) throw new MidiError(t("MIDI format {format} isn't supported.", { format }));
  if (division & 0x8000) throw new MidiError(t("SMPTE-timed MIDI files aren't supported."));
  const ppq = division || 96;

  const tracks: MidiEvent[][] = [];
  while (tracks.length < ntracks && r.pos + 8 <= data.length) {
    const id = r.text(4);
    const len = r.u32();
    const end = Math.min(r.pos + len, data.length);
    if (id === "MTrk") tracks.push(readTrack(data, r.pos, end));
    r.pos = end;
  }
  return { format: format as 0 | 1 | 2, ppq, tracks };
}

function findChunk(data: Uint8Array, id: string) {
  const c = [...id].map((ch) => ch.charCodeAt(0));
  for (let i = 0; i + 4 <= Math.min(data.length, 4096); i++) {
    if (c.every((b, j) => data[i + j] === b)) return i;
  }
  return -1;
}

function readTrack(data: Uint8Array, start: number, end: number): MidiEvent[] {
  const r = new Reader(data, end);
  r.pos = start;
  const out: MidiEvent[] = [];
  let tick = 0;
  let running = 0;
  while (!r.done) {
    tick += r.vlq();
    let status = r.peek();
    if (status & 0x80) r.pos++;
    else if (running) status = running;
    else throw new MidiError(t("The MIDI file is damaged."));

    if (status === 0xff) {
      const type = r.byte();
      const len = r.vlq();
      const body = r.bytes(len);
      out.push(metaEvent(tick, type, body));
      if (type === 0x2f) break;
      continue;
    }
    if (status === 0xf0 || status === 0xf7) {
      r.bytes(r.vlq());
      out.push({ tick, type: "other" });
      continue;
    }
    if (status >= 0xf0) {
      // System common/real-time messages shouldn't appear in files; skip their data.
      r.bytes(status === 0xf2 ? 2 : status === 0xf3 || status === 0xf1 ? 1 : 0);
      continue;
    }
    running = status;
    const kind = status & 0xf0;
    const channel = status & 0x0f;
    const a = r.byte() & 0x7f;
    const b = kind === 0xc0 || kind === 0xd0 ? 0 : r.byte() & 0x7f;
    switch (kind) {
      case 0x90:
        out.push(b > 0 ? { tick, type: "noteOn", channel, pitch: a, velocity: b } : { tick, type: "noteOff", channel, pitch: a, velocity: 64 });
        break;
      case 0x80:
        out.push({ tick, type: "noteOff", channel, pitch: a, velocity: b });
        break;
      case 0xb0:
        out.push({ tick, type: "controller", channel, controller: a, value: b });
        break;
      case 0xc0:
        out.push({ tick, type: "program", channel, program: a });
        break;
      default:
        out.push({ tick, type: "other" });
    }
  }
  return out;
}

function metaEvent(tick: number, type: number, body: Uint8Array): MidiEvent {
  switch (type) {
    case 0x51:
      if (body.length >= 3) return { tick, type: "tempo", microsPerQuarter: (body[0] << 16) | (body[1] << 8) | body[2] };
      break;
    case 0x58:
      if (body.length >= 2) return { tick, type: "timeSignature", num: body[0], den: 2 ** body[1] };
      break;
    case 0x59:
      if (body.length >= 2) return { tick, type: "keySignature", sharps: (body[0] << 24) >> 24, minor: body[1] === 1 };
      break;
    case 0x03:
      return { tick, type: "trackName", text: decodeText(body) };
    case 0x2f:
      return { tick, type: "endOfTrack" };
  }
  return { tick, type: "other" };
}

function decodeText(b: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b).trim();
  } catch {
    return new TextDecoder("latin1").decode(b).trim();
  }
}

// ── Writing ──────────────────────────────────────────────────────────────

class Writer {
  out: number[] = [];
  byte(...b: number[]) {
    this.out.push(...b);
  }
  u16(v: number) {
    this.byte((v >> 8) & 255, v & 255);
  }
  u32(v: number) {
    this.byte((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  vlq(v: number) {
    const bytes = [v & 0x7f];
    for (v >>>= 7; v > 0; v >>>= 7) bytes.unshift((v & 0x7f) | 0x80);
    this.byte(...bytes);
  }
  text(s: string) {
    this.byte(...[...s].map((c) => c.charCodeAt(0)));
  }
}

/** Order for events at the same tick: meta first, note-offs before note-ons. */
const ORDER: Record<MidiEvent["type"], number> = {
  trackName: 0,
  tempo: 1,
  timeSignature: 1,
  keySignature: 1,
  program: 2,
  controller: 3,
  noteOff: 4,
  noteOn: 5,
  other: 6,
  endOfTrack: 7,
};

export function writeMidi(file: MidiFile): Uint8Array {
  const w = new Writer();
  w.text("MThd");
  w.u32(6);
  w.u16(file.format);
  w.u16(file.tracks.length);
  w.u16(file.ppq);
  for (const events of file.tracks) {
    const body = new Writer();
    const sorted = events
      .filter((e) => e.type !== "endOfTrack" && e.type !== "other")
      .map((e, i) => ({ e, i }))
      .sort((a, b) => a.e.tick - b.e.tick || ORDER[a.e.type] - ORDER[b.e.type] || a.i - b.i)
      .map(({ e }) => e);
    const last = events.reduce((m, e) => Math.max(m, e.tick), 0);
    let prev = 0;
    for (const e of sorted) {
      body.vlq(Math.max(0, Math.round(e.tick) - prev));
      prev = Math.max(prev, Math.round(e.tick));
      writeEvent(body, e);
    }
    body.vlq(Math.max(0, Math.round(last) - prev));
    body.byte(0xff, 0x2f, 0x00);
    w.text("MTrk");
    w.u32(body.out.length);
    // No spread here: tracks can be larger than the engine's argument limit.
    for (const b of body.out) w.out.push(b);
  }
  return Uint8Array.from(w.out);
}

function writeEvent(w: Writer, e: MidiEvent) {
  const clamp7 = (v: number) => Math.max(0, Math.min(127, Math.round(v)));
  switch (e.type) {
    case "noteOn":
      return w.byte(0x90 | e.channel, clamp7(e.pitch), Math.max(1, clamp7(e.velocity)));
    case "noteOff":
      return w.byte(0x80 | e.channel, clamp7(e.pitch), clamp7(e.velocity));
    case "controller":
      return w.byte(0xb0 | e.channel, clamp7(e.controller), clamp7(e.value));
    case "program":
      return w.byte(0xc0 | e.channel, clamp7(e.program));
    case "tempo": {
      const t = Math.max(1, Math.min(0xffffff, Math.round(e.microsPerQuarter)));
      return w.byte(0xff, 0x51, 3, (t >> 16) & 255, (t >> 8) & 255, t & 255);
    }
    case "timeSignature":
      return w.byte(0xff, 0x58, 4, e.num, Math.round(Math.log2(e.den)), 24, 8);
    case "keySignature":
      return w.byte(0xff, 0x59, 2, e.sharps & 255, e.minor ? 1 : 0);
    case "trackName": {
      const bytes = new TextEncoder().encode(e.text);
      w.byte(0xff, 0x03);
      w.vlq(bytes.length);
      return w.byte(...bytes);
    }
  }
}
