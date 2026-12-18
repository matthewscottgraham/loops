/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMAND_IDS } from "./commandIds";

const rust = (file: string) => readFileSync(new URL(`../src-tauri/src/${file}`, import.meta.url), "utf8");

describe("command ids", () => {
  it("cover every menu item and every command the Rust side sends", () => {
    const src = rust("lib.rs") + rust("files.rs");
    const menuIds = [...src.matchAll(/MenuItem::with_id\(app, "([^"]+)"/g)].map((m) => m[1]);
    const emitted = [...src.matchAll(/emit\((?:app, )?"menu", "([^"]+)"\)/g)].map((m) => m[1]);
    expect(menuIds.length).toBeGreaterThan(15);
    expect(emitted).toEqual(expect.arrayContaining(["close-requested", "open-pending"]));
    const known = new Set<string>(COMMAND_IDS);
    expect([...menuIds, ...emitted].filter((id) => !known.has(id))).toEqual([]);
  });
});
