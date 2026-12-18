import { beforeEach, describe, expect, it } from "vitest";
import { COLLAPSED_WIDTH, MAX_WIDTH, MIN_WIDTH, defaultWidth, headerWidth, setHeaderWidth, toggleTrackHeaders, useTrackHeaders } from "./trackHeaders";

describe("track header column", () => {
  beforeEach(() => useTrackHeaders.setState({ collapsed: null, width: null }));

  it("starts expanded at the default width on a large screen", () => {
    expect(headerWidth()).toBe(defaultWidth(false));
  });

  it("collapses to a strip and expands back to its width", () => {
    setHeaderWidth(300);
    toggleTrackHeaders();
    expect(headerWidth()).toBe(COLLAPSED_WIDTH);
    toggleTrackHeaders();
    expect(headerWidth()).toBe(300);
  });

  it("keeps the width within its limits, and null goes back to the default", () => {
    setHeaderWidth(20);
    expect(headerWidth()).toBe(MIN_WIDTH);
    setHeaderWidth(9999);
    expect(headerWidth()).toBe(MAX_WIDTH);
    setHeaderWidth(null);
    expect(headerWidth()).toBe(defaultWidth(false));
  });
});
