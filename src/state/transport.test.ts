import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransportEvent } from "../engine/types";

// A fake engine, and animation frames run by hand: the tests drive time.
let report: (e: TransportEvent) => void = () => {};
vi.mock("../engine/api", () => ({
  engine: {
    status: async () => ({ state: "ready" }),
    presets: async () => [],
    onTransport: (cb: (e: TransportEvent) => void) => {
      report = cb;
    },
    play: async () => {},
    stop: async () => {},
    seek: async () => {},
    setPlaybackModel: () => {},
    setMixer: () => {},
    auditionStart: async () => {},
    auditionStop: async () => {},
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

const { initTransport, play, stop, useTransport } = await import("./transport");
const { useMetronome } = await import("./metronome");

const event = (tick: number, countIn: number): TransportEvent =>
  ({ tick, countIn, playing: true, peak: 0, auditioning: false, auditionTick: 0 }) as TransportEvent;

describe("Stop", () => {
  it("stops a loop playing on its own, leaving the cursor", async () => {
    useTransport.setState({ playing: false, auditionClipId: "c1", cursorTick: 960 });
    await stop();
    expect(useTransport.getState()).toMatchObject({ auditionClipId: null, cursorTick: 960 });
    await stop();
    expect(useTransport.getState().cursorTick).toBe(0);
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
