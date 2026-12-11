import { describe, expect, it } from "vitest";
import { pack, unpack } from "./frame";

// The same frame is checked byte for byte by the Rust side (src-tauri/src/frame.rs).
const FIXTURE = new Uint8Array([0, 0, 0, 12, ...new TextEncoder().encode('{"name":"A"}'), 1, 2, 3]);

describe("binary file frames", () => {
  it("packs and unpacks the frame shared with Rust", () => {
    expect(pack({ name: "A" }, new Uint8Array([1, 2, 3]))).toEqual(FIXTURE);
    expect(unpack<{ name: string }>(FIXTURE.buffer)).toEqual({ name: "A", bytes: new Uint8Array([1, 2, 3]) });
  });

  it("round-trips non-ASCII names and large files", () => {
    const bytes = new Uint8Array(200_000).map((_, i) => i % 256);
    const back = unpack<{ path: string }>(pack({ path: "/Songs/Café ♫.loops" }, bytes));
    expect(back?.path).toBe("/Songs/Café ♫.loops");
    expect(back?.bytes).toEqual(bytes);
  });

  it("reads an empty frame as nothing, and refuses damaged ones", () => {
    expect(unpack(new ArrayBuffer(0))).toBeNull();
    expect(() => unpack(new Uint8Array([0, 0]))).toThrow();
    expect(() => unpack(new Uint8Array([0, 0, 0, 50, 123]))).toThrow();
  });
});
