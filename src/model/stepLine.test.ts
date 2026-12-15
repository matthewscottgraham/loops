import { describe, expect, it } from "vitest";
import { cellsBetween } from "./stepLine";

const text = (cells: { row: number; step: number }[]) => cells.map((c) => `${c.row}:${c.step}`).join(" ");

describe("steps a drag passes over", () => {
  it("fills in along a row and down a column, either way", () => {
    expect(text(cellsBetween({ row: 1, step: 2 }, { row: 1, step: 5 }))).toBe("1:2 1:3 1:4 1:5");
    expect(text(cellsBetween({ row: 4, step: 3 }, { row: 1, step: 3 }))).toBe("4:3 3:3 2:3 1:3");
  });

  it("leaves no gap on a diagonal", () => {
    const line = cellsBetween({ row: 0, step: 0 }, { row: 2, step: 5 });
    expect(line[0]).toEqual({ row: 0, step: 0 });
    expect(line.at(-1)).toEqual({ row: 2, step: 5 });
    line.slice(1).forEach((c, i) => {
      expect(Math.abs(c.row - line[i].row)).toBeLessThanOrEqual(1);
      expect(Math.abs(c.step - line[i].step)).toBeLessThanOrEqual(1);
    });
  });

  it("is one cell when the pointer stays put", () => {
    expect(cellsBetween({ row: 1, step: 1 }, { row: 1, step: 1 })).toHaveLength(1);
  });
});
