import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransportEvent } from "../engine/types";

// A fake engine, and animation frames run by hand: the tests drive time.
let report: (e: TransportEvent) => void = () => {};
/** The number of the last song loaded, and everything sent. */
let loaded = 0;
let sent: unknown[][] = [];
vi.mock("../engine/api", () => ({
  engine: {
    status: async () => ({ state: "ready" }),
    presets: async () => [],
    onTransport: (cb: (e: TransportEvent) => void) => {
      report = cb;
    },
    play: async () => {},
    stop: async (fade?: number) => void (fade && sent.push(["fade out", fade])),
    seek: async () => {},
    setPlaybackModel: (_m: unknown, song: number) => void ((loaded = song), sent.push(["load", song])),
    setMixer: (_m: unknown, song: number) => void sent.push(["mixer", song]),
    playStinger: async (_m: unknown, ...rest: unknown[]) => void sent.push(["stinger", ...rest]),
    playSong: async (_m: unknown, song: number, ...rest: unknown[]) => void sent.push(["play", song, ...rest]),
    auditionStart: async () => void sent.push(["audition"]),
    auditionStop: async () => void sent.push(["audition stop"]),
    auditionUpdate: () => {},
    setMetronome: async () => {},
  },
}));

let frames: (() => void)[] = [];
const runFrame = () => {
  const due = frames;
  frames = [];
  due.forEach((f) => f());
};
vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
vi.stubGlobal("cancelAnimationFrame", () => {});
let now = 0;
vi.spyOn(performance, "now").mockImplementation(() => now);

const { fadeOut, initTransport, play, playSong, playStinger, previewSong, stop, useTransport } = await import("./transport");
const { useMetronome } = await import("./metronome");
const { useProject } = await import("./project");
const { useSongs } = await import("./songs");

const event = (tick: number, countIn: number): TransportEvent =>
  ({ tick, countIn, playing: true, peak: 0, auditioning: false, auditionTick: 0, song: loaded, pendingSong: null, bpm: 120 });

describe("Stop", () => {
  it("stops a loop playing on its own, leaving the cursor", async () => {
    useTransport.setState({ playing: false, auditionClipId: "c1", cursorTick: 960 });
    await stop();
    expect(useTransport.getState()).toMatchObject({ auditionClipId: null, cursorTick: 960 });
    await stop();
    expect(useTransport.getState().cursorTick).toBe(0);
  });
});

describe("previewing a song from the song picker", () => {
  beforeEach(() => {
    sent = [];
    useTransport.setState({ status: { state: "ready" } as never, playing: false, auditionClipId: null, previewSongId: null, cursorTick: 480 });
  });

  it("plays it through the audition player, leaving the editor and cursor where they are", async () => {
    const before = useSongs.getState().activeId;
    await previewSong("other", useProject.getState().project);
    expect(sent).toEqual([["audition"]]);
    expect(useTransport.getState()).toMatchObject({ previewSongId: "other", playing: false, cursorTick: 480 });
    expect(useSongs.getState().activeId).toBe(before);
    await stop();
    expect(sent.at(-1)).toEqual(["audition stop"]);
    expect(useTransport.getState()).toMatchObject({ previewSongId: null, cursorTick: 480 });
  });

  it("ends when the song plays", async () => {
    await previewSong("other", useProject.getState().project);
    await play();
    expect(useTransport.getState()).toMatchObject({ previewSongId: null, playing: true });
    await stop();
  });
});

describe("the playhead during a count-in", () => {
  beforeEach(async () => {
    initTransport();
    await new Promise((r) => setTimeout(r, 0)); // the status poll: ready
    runFrame();
    await stop();
    useTransport.setState({ cursorTick: 0, displayTick: 0, countIn: 0 });
    now = 1000;
  });

  it("stays at the cursor until the engine says the song has started", async () => {
    useMetronome.setState({ countInBars: 1 });
    await play();
    now += 500;
    report(event(0, 4));
    expect(useTransport.getState().countIn).toBe(4);
    now += 100;
    runFrame();
    expect(useTransport.getState().displayTick).toBe(0);

    report(event(0, 1));
    now += 100;
    runFrame();
    expect(useTransport.getState().displayTick).toBe(0);

    // The count-in is over: the playhead moves on from the engine's tick.
    report(event(20, 0));
    expect(useTransport.getState().countIn).toBe(0);
    now += 50;
    runFrame();
    expect(useTransport.getState().displayTick).toBeGreaterThan(20);
  });

  it("isn't released by a report from before Play reached the engine", async () => {
    useMetronome.setState({ countInBars: 2 });
    await play();
    now += 10;
    report(event(0, 0)); // stale: sent just before Play
    now += 50;
    runFrame();
    expect(useTransport.getState().displayTick).toBe(0);
  });

  it("moves at once with no count-in, and Stop clears the count", async () => {
    useMetronome.setState({ countInBars: 0 });
    await play();
    now += 50;
    runFrame();
    expect(useTransport.getState().displayTick).toBeGreaterThan(0);

    useTransport.setState({ countIn: 3 });
    await stop();
    expect(useTransport.getState().countIn).toBe(0);
  });
});

describe("crossing over to another song", () => {
  const first = useSongs.getState().entries[0];
  const boss = { ...first, id: "boss", name: "Boss", project: { ...structuredClone(first.project), name: "Boss" } };
  const state = () => useTransport.getState();
  const tempo = (bpm: number) => useProject.getState().edit("Tempo", (d) => void (d.tempoMap[0].bpm = bpm));

  beforeEach(async () => {
    initTransport();
    await stop();
    useMetronome.setState({ countInBars: 0 });
    useSongs.setState({ entries: [first, boss], activeId: first.id });
    useProject.getState().load(first.project);
    runFrame();
    sent = [];
    now += 1000;
  });

  it("shows the song when it starts, not before, and doesn't send it again", async () => {
    await play();
    now += 1000;
    const from = loaded;
    await playSong("boss", boss.project, 960, "bar", 2);
    expect(sent).toEqual([["play", from + 1, 960, "bar", 2]]);
    report({ ...event(100, 0), song: from, pendingSong: from + 1, pendingJump: [3840, 960] });
    expect(state().pendingSongId).toBe("boss");
    expect(useSongs.getState().activeId).toBe(first.id);

    report({ ...event(1000, 0), song: from + 1 });
    expect(useSongs.getState().activeId).toBe("boss");
    expect(useProject.getState().project.name).toBe("Boss");
    expect(state()).toMatchObject({ playing: true, cursorTick: 960, displayTick: 1000, pendingSongId: null });
    runFrame();
    expect(sent).toHaveLength(1);

    // Edits from here on are the new song's.
    tempo(90);
    runFrame();
    expect(sent.at(-1)).toEqual(["load", from + 1]);
  });

  it("starts at once when stopped", async () => {
    const from = loaded;
    await playSong("boss", boss.project, 0, "bar");
    expect(state().playing).toBe(true);
    expect(useSongs.getState().activeId).toBe("boss");
    expect(sent).toEqual([["play", from + 1, 0, "bar", 0]]);
    // A late report of the song before doesn't move the playhead.
    report({ ...event(5000, 0), song: from });
    runFrame();
    expect(state().displayTick).toBeLessThan(5000);
  });

  it("puts the song on screen back if Stop came just as the next one started", async () => {
    await play();
    now += 1000;
    const from = loaded;
    await playSong("boss", boss.project, 0, "bar");
    await stop();
    report({ ...event(0, 0), playing: false, song: from + 1 });
    runFrame();
    expect(useSongs.getState().activeId).toBe(first.id);
    expect(sent.at(-1)).toEqual(["load", from + 2]);
  });

  it("sends changes made while it waited", async () => {
    await play();
    now += 1000;
    const from = loaded;
    await playSong("boss", boss.project, 0, "bar");
    useSongs.setState({ entries: [first, { ...boss, project: { ...boss.project, name: "Boss 2", tempoMap: [{ tick: 0, bpm: 70 }] } }] });
    report({ ...event(0, 0), song: from + 1 });
    runFrame();
    expect(sent.at(-1)).toEqual(["load", from + 1]);
  });

  it("plays on while it fades out, until the engine stops", async () => {
    await play();
    now += 1000;
    await fadeOut(2);
    expect(sent).toEqual([["fade out", 2]]);
    expect(state().playing).toBe(true);
    report({ ...event(0, 0), playing: false });
    expect(state().playing).toBe(false);
  });

  it("plays a stinger over the song, leaving the editor where it is", async () => {
    useTransport.setState({ cursorTick: 960 });
    await playStinger("boss", { ...boss.project, hitTick: 480 }, "bar", 0.3);
    expect(sent).toEqual([["stinger", 480, "bar", 0.3, false]]);
    report({ ...event(0, 0), playing: false, stinger: "waiting" });
    expect(state().stinger).toEqual({ songId: "boss", waiting: true });
    report({ ...event(0, 0), playing: false, stinger: "playing" });
    expect(state().stinger).toEqual({ songId: "boss", waiting: false });
    expect(useSongs.getState().activeId).toBe(first.id);
    // Stop ends it and leaves the cursor, as with a loop playing alone.
    await stop();
    expect(state()).toMatchObject({ stinger: null, cursorTick: 960 });
  });

  it("moves the playhead at the tempo a parameter drives", async () => {
    await play();
    now += 1000;
    const { ppq } = useProject.getState().project;
    report({ ...event(0, 0), bpm: 240 });
    now += 100;
    runFrame();
    expect(state().displayTick).toBeCloseTo(0.4 * ppq);
    await stop();
    expect(state().bpm).toBeNull();
  });
});
