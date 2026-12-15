import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const state = { playing: false, auditionClipId: null as string | null };
let shown = true;
vi.mock("./transport", () => ({
  useTransport: { getState: () => state },
  play: async () => void calls.push("play"),
  stop: async () => void calls.push("stop"),
  startAudition: async (id: string) => void calls.push(`loop ${id}`),
  stopAudition: async () => {
    if (state.auditionClipId) calls.push("stop loop");
  },
}));
vi.mock("./roll", () => ({ loopShown: () => shown, rollTarget: () => ({ clip: { id: "c1" } }) }));

const { toggleLoopPlayback, togglePlayback, toggleSong } = await import("./playback");

describe("what plays", () => {
  beforeEach(() => {
    calls.length = 0;
    shown = true;
    Object.assign(state, { playing: false, auditionClipId: null });
  });

  it("the song, even with a loop open in the editor", async () => {
    await toggleSong();
    await togglePlayback();
    expect(calls).toEqual(["play", "play"]);
  });

  it("the song takes over from the loop", async () => {
    state.auditionClipId = "c1";
    await toggleSong();
    expect(calls).toEqual(["stop loop", "play"]);
  });

  it("Space stops whichever is playing", async () => {
    state.auditionClipId = "c1";
    await togglePlayback();
    Object.assign(state, { playing: true, auditionClipId: null });
    await togglePlayback();
    expect(calls).toEqual(["stop loop", "stop"]);
  });

  it("the open loop, only while the editor shows it", async () => {
    await toggleLoopPlayback();
    shown = false;
    await toggleLoopPlayback();
    expect(calls).toEqual(["loop c1"]);
  });
});
